using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Mwl.Core.Api;
using Mwl.Core.Auth;
using Mwl.Core.Cache;
using Mwl.Core.Lyrics;
using Mwl.Core.Models;
using Mwl.Core.Navigation;
using Mwl.Core.Playback;
using Mwl.Core.Streaming;
using Mwl.Core.Sync;
using Xunit;

namespace Mwl.Core.Tests;

internal sealed class AsyncStubHandler : HttpMessageHandler
{
    private readonly Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> _handler;
    public int CallCount { get; private set; }

    public AsyncStubHandler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> handler) =>
        _handler = handler;

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        CallCount++;
        return _handler(request, ct);
    }
}

internal sealed class NonSeekableStream : MemoryStream
{
    public NonSeekableStream(byte[] data) : base(data, writable: false) { }
    public override bool CanSeek => false;
    public override long Length => throw new NotSupportedException();
}

public class PlaybackQueuePhase2Tests
{
    [Fact]
    public void RemoveAtLastTrackWrapsWhenRepeatAllAndStopsWhenOff()
    {
        var tracks = Enumerable.Range(1, 3).Select(i => TestFixtures.MakeTrack($"t{i}")).ToList();
        var mgr = new PlaybackQueueManager(new Random(1));
        mgr.SetQueue(tracks, "t3");
        mgr.RepeatMode = QueueRepeatMode.All;

        Assert.True(mgr.RemoveAt(2));
        Assert.Equal(0, mgr.CurrentIndex);
        Assert.Equal("t1", mgr.CurrentTrack?.Id);

        mgr.SelectIndex(1);
        mgr.RepeatMode = QueueRepeatMode.Off;
        Assert.True(mgr.RemoveAt(1));
        Assert.Equal(-1, mgr.CurrentIndex);
        Assert.Null(mgr.CurrentTrack);
    }

    [Fact]
    public void ManualNextAndPreviousHonorRepeatModes()
    {
        var tracks = Enumerable.Range(1, 3).Select(i => TestFixtures.MakeTrack($"t{i}")).ToList();
        var mgr = new PlaybackQueueManager(new Random(1));
        mgr.SetQueue(tracks, "t3");

        mgr.RepeatMode = QueueRepeatMode.Off;
        Assert.Null(mgr.PeekNext(forAutoAdvance: false));
        Assert.Null(mgr.MoveNext(forAutoAdvance: false));
        Assert.Equal(2, mgr.CurrentIndex);

        mgr.RepeatMode = QueueRepeatMode.One;
        Assert.Equal("t3", mgr.PeekNext(forAutoAdvance: true)?.Id);
        Assert.Null(mgr.PeekNext(forAutoAdvance: false));
        Assert.Null(mgr.MoveNext(forAutoAdvance: false));

        mgr.SelectIndex(0);
        mgr.RepeatMode = QueueRepeatMode.Off;
        var restarted = mgr.MovePrevious(out var wasRestarted);
        Assert.True(wasRestarted);
        Assert.Equal(0, mgr.CurrentIndex);
        Assert.Equal("t1", restarted?.Id);

        mgr.RepeatMode = QueueRepeatMode.All;
        var wrapped = mgr.MovePrevious(out var wrappedRestarted);
        Assert.False(wrappedRestarted);
        Assert.Equal(2, mgr.CurrentIndex);
        Assert.Equal("t3", wrapped?.Id);
    }

    [Fact]
    public void SelectTrackAtAndOccurrenceHandleDuplicatesWithoutSilentAppend()
    {
        var a = TestFixtures.MakeTrack("dup", "Dup");
        var b = TestFixtures.MakeTrack("b", "B");
        var missing = TestFixtures.MakeTrack("missing", "Missing");
        var mgr = new PlaybackQueueManager(new Random(3));

        mgr.SelectTrackAt(a, targetIndex: 2, queue: [a, b, a]);
        Assert.Equal(2, mgr.CurrentIndex);

        mgr.SelectOccurrence("dup", 0);
        Assert.Equal(0, mgr.CurrentIndex);
        mgr.SelectOccurrence("dup", 1);
        Assert.Equal(2, mgr.CurrentIndex);
        Assert.Null(mgr.SelectOccurrence("dup", 2));

        Assert.Null(mgr.SelectTrackAt(missing, targetIndex: 0, queue: null, appendIfMissing: false));
        Assert.Equal(3, mgr.Count);
        Assert.Equal(2, mgr.CurrentIndex);

        Assert.Null(mgr.SelectTrackAt(missing, targetIndex: 0, queue: [a, b], appendIfMissing: false));
        Assert.Equal(2, mgr.Count);
    }

    [Fact]
    public void RestoreSnapshotTrimsRemovedOriginalEntriesAndPreservesDuplicates()
    {
        var a = TestFixtures.MakeTrack("a", "A");
        var b = TestFixtures.MakeTrack("b", "B");
        var c = TestFixtures.MakeTrack("c", "C");
        var mgr = new PlaybackQueueManager(new Random(5));

        // Simulate a shuffled queue where "c" was removed from Queue while OriginalOrder still lists it.
        var snap = new PlaybackQueueSnapshot([a, b, a], [a, c, b, a], 2, true, QueueRepeatMode.Off);
        mgr.RestoreSnapshot(snap);
        mgr.SetShuffle(false);

        Assert.Equal(["a", "b", "a"], mgr.Items.Select(t => t.Id).ToArray());
        Assert.Equal(2, mgr.CurrentIndex);
    }

    [Fact]
    public void AutoplayHelpersTriggerAndDeduplicateAgainstQueueHistoryAndLocalTrackId()
    {
        var t1 = TestFixtures.MakeTrack("t1");
        var t2 = TestFixtures.MakeTrack("t2");
        var t3 = TestFixtures.MakeTrack("t3");
        var mgr = new PlaybackQueueManager(new Random(1));
        mgr.SetQueue([t1, t2, t3], "t1");

        Assert.False(mgr.ShouldFetchAutoplay(remainingThreshold: 2));
        mgr.AutoplayEnabled = true;
        Assert.True(mgr.ShouldFetchAutoplay(remainingThreshold: 2));
        Assert.False(mgr.ShouldFetchAutoplay(remainingThreshold: 1));

        mgr.RepeatMode = QueueRepeatMode.All;
        Assert.False(mgr.ShouldFetchAutoplay(remainingThreshold: 10));
        mgr.RepeatMode = QueueRepeatMode.Off;

        var extDuplicateOfT1 = new ExternalTrackDto("123", "deezer", "Dup", LocalTrackId: "t1").ToTrackDto();
        var t4 = TestFixtures.MakeTrack("t4");
        var t5 = new ExternalTrackDto("555", "itunes", "Online Song").ToTrackDto();

        var appended = mgr.AppendAutoplayTracks([t1, extDuplicateOfT1, t4, t4, t5]);
        Assert.Equal(2, appended);
        Assert.Equal(["t1", "t2", "t3", "t4", "ext:itunes:555"], mgr.Items.Select(t => t.Id).ToArray());

        // Removing t4 keeps it in session history so autoplay does not immediately re-append it.
        mgr.RemoveAt(3);
        Assert.Equal(0, mgr.AppendAutoplayTracks([t4, t5]));
    }
}

public class NavigationHistoryAndSleepTimerTests
{
    [Fact]
    public void NavigationHistorySupportsBackForwardTruncationAndCap()
    {
        var history = new NavigationHistory<string>(maxEntries: 3);
        Assert.False(history.CanGoBack);
        Assert.False(history.CanGoForward);
        Assert.False(history.HasCurrent);

        history.Push("home");
        history.Push("home"); // consecutive duplicate ignored
        Assert.Equal(1, history.Count);

        history.Push("search");
        history.Push("album:1");
        Assert.Equal("album:1", history.Current);
        Assert.True(history.CanGoBack);
        Assert.False(history.CanGoForward);

        Assert.Equal("search", history.GoBack());
        Assert.True(history.CanGoForward);
        history.Push("artist:2"); // drops forward entry "album:1"
        Assert.False(history.CanGoForward);
        Assert.Equal(["home", "search", "artist:2"], history.Entries);

        history.Push("settings"); // evicts oldest "home"
        Assert.Equal(["search", "artist:2", "settings"], history.Entries);
        Assert.Equal("settings", history.Current);

        history.Clear();
        Assert.Equal(0, history.Count);
        Assert.False(history.TryGoBack(out _));
        Assert.False(history.TryGoForward(out _));
    }

    [Fact]
    public void SleepTimerControllerHandlesDurationEndOfTrackCancelAndValidation()
    {
        var timer = new SleepTimerController();
        var start = new DateTimeOffset(2026, 12, 26, 12, 0, 0, TimeSpan.Zero);

        Assert.Equal(SleepTimerMode.Off, timer.Mode);
        Assert.False(timer.IsActive);
        Assert.Null(timer.GetRemaining(start));
        Assert.Throws<ArgumentOutOfRangeException>(() => timer.StartDuration(TimeSpan.Zero, start));

        timer.StartDuration(TimeSpan.FromMinutes(10), start);
        Assert.Equal(SleepTimerMode.Duration, timer.Mode);
        Assert.True(timer.IsActive);
        Assert.Equal(TimeSpan.FromMinutes(4), timer.GetRemaining(start.AddMinutes(6)));
        Assert.False(timer.ShouldStopOnTick(start.AddMinutes(9)));
        Assert.False(timer.ShouldStopOnTrackEnd());
        Assert.True(timer.ShouldStopOnTick(start.AddMinutes(10)));
        Assert.Equal(SleepTimerMode.Off, timer.Mode);
        Assert.False(timer.ShouldStopOnTick(start.AddMinutes(11))); // fires once

        timer.StartEndOfTrack();
        Assert.Equal(SleepTimerMode.EndOfTrack, timer.Mode);
        Assert.Null(timer.GetRemaining(start));
        Assert.False(timer.ShouldStopOnTick(start.AddHours(1)));
        Assert.True(timer.ShouldStopOnTrackEnd());
        Assert.Equal(SleepTimerMode.Off, timer.Mode);
        Assert.False(timer.ShouldStopOnTrackEnd());

        timer.StartDuration(TimeSpan.FromMinutes(5), start);
        timer.Cancel();
        Assert.Equal(SleepTimerMode.Off, timer.Mode);
        Assert.False(timer.IsActive);
    }
}

public class LoopbackStreamProxyPhase2Tests : IDisposable
{
    private readonly string _tempDir;
    private readonly OfflineCacheStore _cache;

    public LoopbackStreamProxyPhase2Tests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"mwl-proxy-p2-{Guid.NewGuid():N}");
        _cache = new OfflineCacheStore(_tempDir);
    }

    [Fact]
    public void MinAutoCacheBytesIs100Mb()
    {
        Assert.Equal(100L * 1024 * 1024, LoopbackStreamProxy.MinAutoCacheBytes);
        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)));
        using var proxy = new LoopbackStreamProxy(api, _cache, maxAutoCacheBytes: 1024);
        Assert.Equal(LoopbackStreamProxy.MinAutoCacheBytes, proxy.MaxAutoCacheBytes);
    }

    [Fact]
    public async Task ServesHead416InfersMimePreservesWeakEtagAndSignalsStalePinned()
    {
        var payload = Enumerable.Range(0, 256).Select(i => (byte)i).ToArray();
        var weakEtag = "W/\"weak-v1\"";
        var track = TestFixtures.MakeTrack("t-weak", mime: "audio/flac", etag: weakEtag);

        var handler = new StubHandler(req =>
        {
            if (req.Method == HttpMethod.Head)
            {
                var headRes = new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new ByteArrayContent([]),
                };
                headRes.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/flac");
                headRes.Content.Headers.ContentLength = payload.Length;
                headRes.Headers.ETag = EntityTagHeaderValue.Parse(weakEtag);
                return headRes;
            }
            var res = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new ByteArrayContent(payload),
            };
            res.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/flac");
            res.Headers.ETag = EntityTagHeaderValue.Parse(weakEtag);
            return res;
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);
        using var proxy = new LoopbackStreamProxy(api, _cache, maxAutoCacheBytes: LoopbackStreamProxy.MinAutoCacheBytes);
        using var client = new HttpClient();

        var uri = proxy.RegisterAndBuildUri(track);

        // Full GET caches track with weak ETag intact.
        using var getRes = await client.GetAsync(uri);
        Assert.Equal(HttpStatusCode.OK, getRes.StatusCode);
        Assert.Equal(weakEtag, getRes.Headers.ETag?.ToString());
        Assert.Equal(payload, await getRes.Content.ReadAsByteArrayAsync());

        CachedTrackEntry? cached = null;
        for (var i = 0; i < 30 && cached is null; i++)
        {
            cached = _cache.GetValidTrack(track.Id, weakEtag);
            if (cached is null) await Task.Delay(25);
        }
        Assert.NotNull(cached);
        Assert.Equal(weakEtag, cached.ContentEtag);

        // Clearing registry forces MIME inference from local .flac extension.
        proxy.ClearTrackRegistry();
        using var headReq = new HttpRequestMessage(HttpMethod.Head, uri);
        using var headRes = await client.SendAsync(headReq);
        Assert.Equal(HttpStatusCode.OK, headRes.StatusCode);
        Assert.Equal("audio/flac", headRes.Content.Headers.ContentType?.MediaType);
        Assert.Equal(weakEtag, headRes.Headers.ETag?.ToString());
        Assert.Empty(await headRes.Content.ReadAsByteArrayAsync());

        // Out-of-bounds Range returns 416.
        using var badRangeReq = new HttpRequestMessage(HttpMethod.Get, uri);
        badRangeReq.Headers.Range = new RangeHeaderValue(999, 1200);
        using var badRangeRes = await client.SendAsync(badRangeReq);
        Assert.Equal(HttpStatusCode.RequestedRangeNotSatisfiable, badRangeRes.StatusCode);

        // Pin track with old weak ETag and register newer ETag -> stale signal fires asynchronously.
        _cache.SetPinned(track.Id, true);
        var signalTcs = new TaskCompletionSource<StalePinnedTrackEventArgs>(TaskCreationOptions.RunContinuationsAsynchronously);
        var signalCount = 0;
        proxy.StalePinnedTrackServed += (_, args) =>
        {
            Interlocked.Increment(ref signalCount);
            signalTcs.TrySetResult(args);
        };
        proxy.RegisterAndBuildUri(track with { ContentEtag = "W/\"weak-v2\"" });

        using var staleRes1 = await client.GetAsync(uri);
        using var staleRes2 = await client.GetAsync(uri);
        Assert.Equal(HttpStatusCode.OK, staleRes1.StatusCode);
        Assert.Equal(HttpStatusCode.OK, staleRes2.StatusCode);

        var signal = await signalTcs.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(weakEtag, signal.CachedEtag);
        Assert.Equal("W/\"weak-v2\"", signal.ExpectedEtag);
        await Task.Delay(50);
        Assert.Equal(1, signalCount); // throttled
    }

    [Fact]
    public async Task CachesChunked200AndFull206AndPrefixPartForCapped206()
    {
        var payload = Enumerable.Range(0, 512).Select(i => (byte)(i % 251)).ToArray();
        var chunkedTrack = TestFixtures.MakeTrack("t-chunked", mime: "audio/mpeg", etag: "e-chunk");
        var full206Track = TestFixtures.MakeTrack("t-full206", mime: "audio/mpeg", etag: "e-206");
        var cap206Track = TestFixtures.MakeTrack("t-cap206", mime: "audio/mpeg", etag: "e-cap");

        var handler = new StubHandler(req =>
        {
            var path = req.RequestUri!.AbsolutePath;
            if (path.Contains("t-chunked"))
            {
                var res = new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StreamContent(new NonSeekableStream(payload)),
                };
                res.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/mpeg");
                res.Headers.ETag = new EntityTagHeaderValue("\"e-chunk\"");
                return res;
            }
            if (path.Contains("t-full206"))
            {
                var res = new HttpResponseMessage(HttpStatusCode.PartialContent)
                {
                    Content = new ByteArrayContent(payload),
                };
                res.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/mpeg");
                res.Content.Headers.ContentRange = new ContentRangeHeaderValue(0, payload.Length - 1, payload.Length);
                res.Headers.ETag = new EntityTagHeaderValue("\"e-206\"");
                return res;
            }
            var capRes = new HttpResponseMessage(HttpStatusCode.PartialContent)
            {
                Content = new ByteArrayContent(payload[..128]),
            };
            capRes.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/mpeg");
            capRes.Content.Headers.ContentRange = new ContentRangeHeaderValue(0, 127, payload.Length);
            capRes.Headers.ETag = new EntityTagHeaderValue("\"e-cap\"");
            return capRes;
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);
        using var proxy = new LoopbackStreamProxy(api, _cache, maxAutoCacheBytes: LoopbackStreamProxy.MinAutoCacheBytes);
        using var client = new HttpClient();

        using (var r1 = await client.GetAsync(proxy.RegisterAndBuildUri(chunkedTrack)))
        {
            Assert.Equal(HttpStatusCode.OK, r1.StatusCode);
            Assert.Equal(payload, await r1.Content.ReadAsByteArrayAsync());
        }
        using (var r2 = await client.GetAsync(proxy.RegisterAndBuildUri(full206Track)))
        {
            Assert.Equal(HttpStatusCode.PartialContent, r2.StatusCode);
            Assert.Equal(payload, await r2.Content.ReadAsByteArrayAsync());
        }
        using (var r3 = await client.GetAsync(proxy.RegisterAndBuildUri(cap206Track)))
        {
            Assert.Equal(HttpStatusCode.PartialContent, r3.StatusCode);
            Assert.Equal(payload[..128], await r3.Content.ReadAsByteArrayAsync());
        }

        CachedTrackEntry? c1 = null, c2 = null;
        var expectedPart = _cache.GetResumablePartPath(cap206Track, "e-cap");
        for (var i = 0; i < 30 && (c1 is null || c2 is null || !File.Exists(expectedPart)); i++)
        {
            c1 = _cache.GetValidTrack(chunkedTrack.Id, "e-chunk");
            c2 = _cache.GetValidTrack(full206Track.Id, "e-206");
            if (c1 is null || c2 is null || !File.Exists(expectedPart)) await Task.Delay(25);
        }

        Assert.NotNull(c1);
        Assert.Equal(payload, File.ReadAllBytes(c1.LocalFilePath));
        Assert.NotNull(c2);
        Assert.Equal(payload, File.ReadAllBytes(c2.LocalFilePath));

        // Capped 206 starting at 0 must NOT register truncated audio in cached_tracks, only save prefix .part.
        Assert.Null(_cache.GetValidTrack(cap206Track.Id));
        Assert.True(File.Exists(expectedPart));
        Assert.Equal(payload[..128], File.ReadAllBytes(expectedPart));
    }

    [Fact]
    public async Task IdleSocketTimesOutCleanly()
    {
        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)));
        using var proxy = new LoopbackStreamProxy(api, _cache, LoopbackStreamProxy.MinAutoCacheBytes, requestIdleTimeout: TimeSpan.FromMilliseconds(200));

        using var tcp = new TcpClient();
        await tcp.ConnectAsync(IPAddress.Loopback, proxy.Port);
        using var stream = tcp.GetStream();
        stream.ReadTimeout = 2000;
        var buf = new byte[64];
        var read = await stream.ReadAsync(buf);
        Assert.Equal(0, read);
    }

    [Fact]
    public async Task ExternalTrackRoutesToDiscoverEndpointForwardsRangeAndSkipsCache()
    {
        var payload = Enumerable.Range(0, 128).Select(i => (byte)i).ToArray();
        var seenPaths = new List<string>();
        var seenRanges = new List<string?>();

        var handler = new StubHandler(req =>
        {
            seenPaths.Add(req.RequestUri!.AbsolutePath);
            seenRanges.Add(req.Headers.Range?.ToString());

            if (req.Headers.Range is { Ranges.Count: 1 } range)
            {
                var r = range.Ranges.First();
                var start = (int)(r.From ?? 0);
                var end = (int)(r.To ?? (payload.Length - 1));
                var slice = payload[start..(end + 1)];
                var res = new HttpResponseMessage(HttpStatusCode.PartialContent)
                {
                    Content = new ByteArrayContent(slice),
                };
                res.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/mp4");
                res.Content.Headers.ContentRange = new ContentRangeHeaderValue(start, end, payload.Length);
                return res;
            }

            var full = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new ByteArrayContent(payload),
            };
            full.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/mp4");
            return full;
        });

        var extTrack = new ExternalTrackDto(
            ExternalId: "777",
            Provider: "itunes",
            Title: "External Song",
            Artist: "Ext Artist",
            StreamUrl: "/api/v1/discover/stream/itunes/777").ToTrackDto();

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);
        using var proxy = new LoopbackStreamProxy(api, _cache, maxAutoCacheBytes: LoopbackStreamProxy.MinAutoCacheBytes);
        using var client = new HttpClient();

        var uri = proxy.RegisterAndBuildUri(extTrack);

        using (var fullRes = await client.GetAsync(uri))
        {
            Assert.Equal(HttpStatusCode.OK, fullRes.StatusCode);
            Assert.Equal(payload, await fullRes.Content.ReadAsByteArrayAsync());
        }

        // External tracks must never be persisted into OfflineCacheStore.
        Assert.Null(_cache.GetValidTrack(extTrack.Id));

        using (var rangeReq = new HttpRequestMessage(HttpMethod.Get, uri))
        {
            rangeReq.Headers.Range = new RangeHeaderValue(10, 19);
            using var rangeRes = await client.SendAsync(rangeReq);
            Assert.Equal(HttpStatusCode.PartialContent, rangeRes.StatusCode);
            Assert.Equal(payload[10..20], await rangeRes.Content.ReadAsByteArrayAsync());
        }

        Assert.Equal(2, seenPaths.Count);
        Assert.All(seenPaths, p => Assert.Equal("/api/v1/discover/stream/itunes/777", p));
        Assert.Null(seenRanges[0]);
        Assert.Equal("bytes=10-19", seenRanges[1]);
        Assert.Null(_cache.GetValidTrack(extTrack.Id));
    }

    public void Dispose()
    {
        _cache.Dispose();
        if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true);
    }
}

public class OfflineCachePhase2Tests : IDisposable
{
    private readonly string _tempDir;
    private readonly OfflineCacheStore _cache;

    public OfflineCachePhase2Tests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"mwl-cache-p2-{Guid.NewGuid():N}");
        _cache = new OfflineCacheStore(_tempDir);
    }

    [Fact]
    public async Task DownloadLocksArePrunedPartFilesTrackedAndWeakEtagSkipsIfRange()
    {
        var track = TestFixtures.MakeTrack("t-weak-dl", mime: "audio/x-flac", etag: "W/\"abc\"");
        var partPath = _cache.GetResumablePartPath(track, track.ContentEtag);
        File.WriteAllBytes(partPath, [1, 2, 3]);

        // Also leave a stale unrelated .part file.
        var stalePart = Path.Combine(_cache.TracksDirectory, "old.mp3.deadbeef.part");
        File.WriteAllBytes(stalePart, new byte[40]);
        File.SetLastWriteTimeUtc(stalePart, DateTime.UtcNow.AddDays(-2));

        var statsBefore = _cache.GetStorageStats();
        Assert.Equal(2, statsBefore.TempPartCount);
        Assert.Equal(43, statsBefore.TempPartBytes);

        var cleaned = _cache.CleanupStalePartFiles(TimeSpan.FromHours(12));
        Assert.Equal(1, cleaned);
        Assert.False(File.Exists(stalePart));
        Assert.True(File.Exists(partPath));

        string? seenIfRange = "unset";
        var handler = new StubHandler(req =>
        {
            seenIfRange = req.Headers.TryGetValues("If-Range", out var vals) ? string.Join(',', vals) : null;
            var res = new HttpResponseMessage(HttpStatusCode.PartialContent)
            {
                Content = new ByteArrayContent([4, 5]),
            };
            res.Content.Headers.ContentRange = new ContentRangeHeaderValue(3, 4, 5);
            return res;
        });
        using var http = new HttpClient(handler);
        await _cache.DownloadTrackAsync(http, new Uri("https://music.local/stream"), track, isPinned: false, 1024 * 1024);

        Assert.Null(seenIfRange);
        Assert.Equal(0, _cache.ActiveDownloadLockCount);
        Assert.Equal(0, _cache.GetStorageStats().TempPartCount);
    }

    [Fact]
    public async Task CoverEvictionHandlesColonsInArtistIdAndTouchUpdatesSize()
    {
        var artistId = "provider:artist:42";
        await _cache.SaveArtistImageBytesAsync(artistId, "thumb", "https://img/a.jpg", new byte[100], ".jpg", maxCoverCacheBytes: 1024);
        var path = _cache.GetCachedArtistImagePath(artistId, "thumb", "https://img/a.jpg");
        Assert.NotNull(path);

        // Grow file on disk and verify TouchCoverEntryLocked updates size_bytes so eviction sees actual size.
        File.WriteAllBytes(path, new byte[220]);
        Assert.NotNull(_cache.GetCachedArtistImagePath(artistId, "thumb", "https://img/a.jpg"));

        var evicted = _cache.EvictCoverCache(maxCoverCacheBytes: 150);
        Assert.Equal(1, evicted);
        Assert.Null(_cache.GetCachedArtistImagePath(artistId, "thumb", "https://img/a.jpg"));
    }

    [Fact]
    public void SanitizeFileNamePreventsCollisionsReservedNamesAndExpandsMimeMap()
    {
        var s1 = OfflineCacheStore.SanitizeFileName("a:b");
        var s2 = OfflineCacheStore.SanitizeFileName("a?b");
        var s3 = OfflineCacheStore.SanitizeFileName("a_b");
        Assert.NotEqual(s1, s2);
        Assert.NotEqual(s1, s3);
        Assert.Equal("a_b", s3);

        var con = OfflineCacheStore.SanitizeFileName("CON");
        var nul = OfflineCacheStore.SanitizeFileName("nul.mp3");
        Assert.StartsWith("_CON-", con, StringComparison.Ordinal);
        Assert.StartsWith("_nul.mp3-", nul, StringComparison.Ordinal);

        Assert.Equal(".flac", OfflineCacheStore.MimeToExtension("audio/x-flac"));
        Assert.Equal(".m4a", OfflineCacheStore.MimeToExtension("audio/x-m4a"));
        Assert.Equal(".m4a", OfflineCacheStore.MimeToExtension("audio/mp4; codecs=mp4a.40.2"));
        Assert.Equal(".wav", OfflineCacheStore.MimeToExtension("audio/x-wav"));
        Assert.Equal(".opus", OfflineCacheStore.MimeToExtension("audio/opus"));
        Assert.Equal(".aiff", OfflineCacheStore.MimeToExtension("audio/aiff"));
        Assert.Equal(".webm", OfflineCacheStore.MimeToExtension("audio/webm"));
        Assert.Equal(".m4p", OfflineCacheStore.MimeToExtension("audio/x-m4p"));
    }

    [Fact]
    public void PlaylistDetailReappliesPendingOpsFiltersUnavailableSortsUnicodeAndCoalescesPendingOps()
    {
        var tAlpha = TestFixtures.MakeTrack("t1", "абрикос");
        var tBeta = TestFixtures.MakeTrack("t2", "Банан");
        var tGamma = TestFixtures.MakeTrack("t3", "вишня");
        var tGone = TestFixtures.MakeTrack("t4", "Удалён") with { IsAvailable = false };
        _cache.UpsertTracks([tGamma, tBeta, tAlpha, tGone]);
        _cache.UpsertArtists([
            new ArtistDto("ar2", "Якорь", null, null, null, 1, 1, "2026-01-01T00:00:00Z"),
            new ArtistDto("ar1", "автор", null, null, null, 1, 1, "2026-01-01T00:00:00Z"),
        ], replaceAll: true);

        // Cyrillic sorting must place "абрикос" < "Банан" < "вишня" and "автор" < "Якорь".
        Assert.Equal(["абрикос", "Банан", "вишня"], _cache.GetMirrorTracks().Select(t => t.Title).ToArray());
        Assert.Equal(["автор", "Якорь"], _cache.GetMirrorArtists().Select(a => a.Name).ToArray());

        using var api = new MwlApiClient("https://music.local", TestFixtures.CreateAuthenticatedManager(), new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)));
        using var sync = new OfflineSyncService(api, _cache);

        var pl = new PlaylistDetailDto("pl1", "Server Name", "Desc", null, 2, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", [tAlpha, tGone]);
        _cache.UpsertPlaylistDetail(pl);
        Assert.Single(_cache.GetMirrorPlaylistDetail("pl1")!.Tracks); // unavailable track excluded

        sync.QueuePlaylistUpdate("pl1", "Local Name", null);
        sync.QueuePlaylistReplaceTracks("pl1", ["t3", "t2"]);
        _cache.UpsertPlaylistDetail(pl);
        var updated = _cache.GetMirrorPlaylistDetail("pl1");
        Assert.NotNull(updated);
        Assert.Equal("Local Name", updated.Name);
        Assert.Equal(["t3", "t2"], updated.Tracks.Select(t => t.Id).ToArray());

        // Coalesce only playlist_replace_tracks, keeping playlist_update.
        Assert.Equal(1, _cache.RemovePendingOpsForPlaylist("pl1", [OfflineSyncService.OpPlaylistReplaceTracks]));
        Assert.Equal(1, _cache.GetPendingOpCount());

        sync.QueueLike("t1", true);
        Assert.Equal(1, _cache.RemovePendingOpsForLike("t1"));

        sync.QueuePlaylistDelete("pl1");
        _cache.UpsertPlaylistDetail(pl);
        Assert.Null(_cache.GetMirrorPlaylistDetail("pl1"));

        Assert.Equal(2, _cache.RemovePendingOpsForPlaylist("pl1"));
        Assert.Equal(0, _cache.GetPendingOpCount());
    }

    [Fact]
    public void ClearLyricsAndTranslationCacheRemovesAllRowsAndReturnsCounts()
    {
        _cache.PutLyrics("t1", "[00:01.00]Hello", isSynced: true);
        _cache.PutLyrics("t2", "Plain lyrics", isSynced: false);
        _cache.PutTranslation("Hello", "ru", "Привет");
        _cache.PutTranslation("World", "en", "World");
        _cache.PutTranslation("Test", "es", "Prueba");
        _cache.UpsertTracks([TestFixtures.MakeTrack("t1", "Keep Me")]);

        Assert.NotNull(_cache.GetLyrics("t1"));
        Assert.Equal("Привет", _cache.GetTranslation("Hello", "ru"));

        var (lyricsRemoved, translationsRemoved) = _cache.ClearLyricsAndTranslationCache();
        Assert.Equal(2, lyricsRemoved);
        Assert.Equal(3, translationsRemoved);
        Assert.Null(_cache.GetLyrics("t1"));
        Assert.Null(_cache.GetLyrics("t2"));
        Assert.Null(_cache.GetTranslation("Hello", "ru"));
        Assert.Single(_cache.GetMirrorTracks());

        var emptyResult = _cache.ClearLyricsAndTranslationCache();
        Assert.Equal((0, 0), emptyResult);
    }

    public void Dispose()
    {
        _cache.Dispose();
        if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true);
    }
}

public class OfflineSyncPhase2Tests : IDisposable
{
    private readonly string _tempDir;
    private readonly OfflineCacheStore _cache;

    public OfflineSyncPhase2Tests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"mwl-sync-p2-{Guid.NewGuid():N}");
        _cache = new OfflineCacheStore(_tempDir);
    }

    [Fact]
    public async Task Reports4xxConflictAndContinuesCatalogDeltaOnTransient500()
    {
        var track = TestFixtures.MakeTrack("t1", "Fresh");
        var handler = new StubHandler(req => req.RequestUri!.AbsolutePath switch
        {
            "/api/v1/me/likes/missing" => new HttpResponseMessage(HttpStatusCode.NotFound)
            {
                Content = new StringContent("""{"error":{"code":"TRACK_NOT_FOUND","message":"Track deleted"}}""", Encoding.UTF8, "application/json"),
            },
            "/api/v1/me/likes/flaky" => new HttpResponseMessage(HttpStatusCode.ServiceUnavailable),
            "/api/v1/sync" => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new SyncResponseDto("2026-12-26T00:00:00Z", [track], [], [])),
            },
            "/api/v1/albums" => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new PagedResponse<AlbumDto>([], null)),
            },
            "/api/v1/artists" => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new PagedResponse<ArtistDto>([], null)),
            },
            _ => new HttpResponseMessage(HttpStatusCode.NotFound),
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);
        using var sync = new OfflineSyncService(api, _cache);

        SyncConflictEventArgs? raised = null;
        sync.OperationDropped += (_, args) => raised = args;

        sync.QueueLike("missing", true);
        sync.QueueLike("flaky", true);

        var result = await sync.SyncNowAsync(includeCatalog: true);
        Assert.True(result.Succeeded);
        Assert.False(result.IsOffline);
        Assert.Equal(1, result.RemainingOps); // flaky 503 retained
        Assert.Equal(1, result.SyncedTracks); // catalog delta still fetched
        Assert.NotNull(raised);
        Assert.Equal(404, raised.StatusCode);
        Assert.Equal("TRACK_NOT_FOUND", raised.ErrorCode);
        Assert.NotNull(result.DroppedConflicts);
        Assert.Single(result.DroppedConflicts);
        Assert.Single(_cache.GetMirrorTracks());
        Assert.Equal("2026-12-26T00:00:00Z", _cache.GetSyncValue("last_sync_at"));
    }

    [Fact]
    public void ApplySyncDeltaRollsBackCursorWhenCatalogWriteFails()
    {
        var delta = new SyncResponseDto("2026-12-26T01:00:00Z", [TestFixtures.MakeTrack("t-rb")], [], []);
        var invalidArtist = new ArtistDto(null!, "Bad", null, null, null, 0, 0, "2026-01-01T00:00:00Z");

        Assert.ThrowsAny<Exception>(() => _cache.ApplySyncDelta(delta, [], [invalidArtist]));
        Assert.Null(_cache.GetSyncValue("last_sync_at"));
        Assert.Empty(_cache.GetMirrorTracks());
    }

    [Fact]
    public void IsNetworkErrorHandlesSocketAndIoExceptionsSafely()
    {
        Assert.True(OfflineSyncService.IsNetworkError(new SocketException()));
        Assert.True(OfflineSyncService.IsNetworkError(new IOException("Connection reset")));
        Assert.False(OfflineSyncService.IsNetworkError(new FileNotFoundException("missing")));
        Assert.False(OfflineSyncService.IsNetworkError(new DirectoryNotFoundException("missing")));
        Assert.True(OfflineSyncService.IsNetworkError(new TaskCanceledException("timeout", new SocketException())));
    }

    public void Dispose()
    {
        _cache.Dispose();
        if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true);
    }
}

public class ApiAndAuthPhase2Tests
{
    [Fact]
    public async Task HealthPathSkipsAuthAndStreamContentSkipsBuffering()
    {
        var refreshHandler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK));
        string? seenHealthAuth = "unset";
        var apiHandler = new StubHandler(req =>
        {
            if (req.RequestUri!.AbsolutePath == "/health")
            {
                seenHealthAuth = req.Headers.Authorization?.ToString();
            }
            return new HttpResponseMessage(HttpStatusCode.OK);
        });

        var store = new InMemoryTokenStore();
        store.Save(new StoredSession("https://music.local/", "expired", "r1", DateTimeOffset.UtcNow.AddMinutes(-5), "alice", "admin"));
        using var manager = new AuthTokenManager(store, refreshHandler);
        using var api = new MwlApiClient("https://music.local", manager, apiHandler);

        using var healthRes = await api.HttpClient.GetAsync(api.BuildUri("health"));
        Assert.Equal(HttpStatusCode.OK, healthRes.StatusCode);
        Assert.Null(seenHealthAuth);
        Assert.Equal(0, refreshHandler.CallCount);

        // Also test StreamContent does not get buffered/retried on 401.
        store.Save(new StoredSession("https://music.local/", "valid", "r1", DateTimeOffset.UtcNow.AddMinutes(10), "alice", "admin"));
        var streamContentCalls = 0;
        var streamHandler = new StubHandler(_ =>
        {
            streamContentCalls++;
            return new HttpResponseMessage(HttpStatusCode.Unauthorized);
        });
        using var api2 = new MwlApiClient("https://music.local", manager, streamHandler);
        using var upload = new StreamContent(new MemoryStream([1, 2, 3, 4]));
        using var res = await api2.HttpClient.PostAsync(api2.BuildUri("api/v1/admin/upload-track"), upload);
        Assert.Equal(HttpStatusCode.Unauthorized, res.StatusCode);
        Assert.Equal(1, streamContentCalls);
    }

    [Fact]
    public async Task AuthTokenManagerDisposeDuringInFlightRefreshDoesNotThrow()
    {
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var refreshHandler = new AsyncStubHandler(async (_, _) =>
        {
            entered.SetResult();
            await release.Task;
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new AuthTokensResponse(
                    new UserDto("u1", "alice", null, "member", true, "2026-01-01T00:00:00Z"),
                    "a2", "r2", 900)),
            };
        });

        var store = new InMemoryTokenStore();
        store.Save(new StoredSession("https://music.local/", "expired", "r1", DateTimeOffset.UtcNow.AddMinutes(-5), "alice", "member"));
        var manager = new AuthTokenManager(store, refreshHandler);

        var refreshTask = manager.GetValidAccessTokenAsync();
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(2));
        manager.Dispose();
        release.SetResult();

        var token = await refreshTask.WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal("a2", token);
        Assert.Null(await manager.GetValidAccessTokenAsync());
    }

    [Fact]
    public async Task CoversDiscoverRecommendationsPlayEventsAndAdminEndpoints()
    {
        string? lastBody = null;
        var paths = new List<string>();
        var handler = new AsyncStubHandler(async (req, ct) =>
        {
            paths.Add($"{req.Method.Method} {req.RequestUri!.PathAndQuery}");
            if (req.Content is not null)
            {
                lastBody = await req.Content.ReadAsStringAsync(ct);
            }

            var path = req.RequestUri.AbsolutePath;
            return path switch
            {
                "/api/v1/recommendations/home" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""
                        {
                          "quickPicks": [{"id":"t1","title":"Local","artistId":"ar1","artistName":"A","albumId":"al1","albumTitle":"Al","durationSec":120,"mimeType":"audio/flac","fileSize":100,"contentEtag":"e1","isAvailable":true,"isLiked":false,"updatedAt":"2026-01-01T00:00:00Z"}],
                          "recentlyPlayed": [],
                          "madeForYou": [],
                          "recommendedTracks": [],
                          "becauseYouListenedTo": null,
                          "topArtists": [],
                          "discoverOnline": [{"externalId":"42","provider":"deezer","title":"Online","artist":"Bob","isPreview":true,"streamUrl":"/api/v1/discover/stream/deezer/42"}]
                        }
                        """, Encoding.UTF8, "application/json"),
                },
                "/api/v1/recommendations/radio" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""
                        {
                          "seed": {"type":"track","id":"t1","title":"Local"},
                          "tracks": [{"isExternal":true,"externalId":"99","provider":"itunes","title":"Preview Track","artist":"Carol","durationSec":30,"isPreview":true,"streamUrl":"/api/v1/discover/stream/itunes/99"}]
                        }
                        """, Encoding.UTF8, "application/json"),
                },
                "/api/v1/recommendations/similar-artists/ar1" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"local":[],"external":[{"externalId":"e1","provider":"deezer","name":"Sim"}]}""", Encoding.UTF8, "application/json"),
                },
                "/api/v1/user/play-events" => new HttpResponseMessage(HttpStatusCode.Created),
                "/api/v1/discover/capabilities" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"enabled":true,"providers":["deezer","itunes"],"canFullStream":false,"canPreviewStream":true,"canImport":true,"importerAvailable":false,"importRootConfigured":true}""", Encoding.UTF8, "application/json"),
                },
                "/api/v1/discover/search" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"tracks":[{"externalId":"7","provider":"deezer","title":"Found","artist":"Art"}],"artists":[],"albums":[]}""", Encoding.UTF8, "application/json"),
                },
                "/api/v1/discover/trending" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"tracks":[],"provider":"deezer"}""", Encoding.UTF8, "application/json"),
                },
                "/api/v1/discover/related" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"tracks":[],"artists":[]}""", Encoding.UTF8, "application/json"),
                },
                "/api/v1/discover/import" => new HttpResponseMessage(HttpStatusCode.Accepted)
                {
                    Content = new StringContent("""{"job":{"id":"j1","userId":"u1","provider":"deezer","externalId":"7","title":"Found","artist":"Art","album":null,"status":"queued","progress":0,"mode":"preview","error":null,"localTrackId":null,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","finishedAt":null}}""", Encoding.UTF8, "application/json"),
                },
                "/api/v1/discover/jobs" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"jobs":[]}""", Encoding.UTF8, "application/json"),
                },
                "/api/v1/discover/jobs/j1" => new HttpResponseMessage(HttpStatusCode.NoContent),
                "/api/v1/admin/overview" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"uptimeSec":10,"nodeVersion":"v22","memory":{"rssBytes":1,"heapUsedBytes":1,"heapTotalBytes":1},"storage":{"dbBytes":1,"walBytes":0,"cacheBytes":0,"coverCacheBytes":0,"totalAudioBytes":0},"totals":{"tracks":1,"availableTracks":1,"unavailableTracks":0,"albums":1,"artists":1,"playlists":0,"users":1,"activeSessions":1,"totalPlays":0,"likes":0},"formats":[],"scanner":{"activeJob":null,"recentJobs":[]},"recentAudit":[]}""", Encoding.UTF8, "application/json"),
                },
                "/api/v1/admin/scan/s1/cancel" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent("""{"id":"s1","rootId":null,"status":"cancelled","totalFiles":0,"processed":0,"added":0,"updated":0,"missing":0,"error":null,"startedAt":null,"finishedAt":null,"createdAt":"2026-01-01T00:00:00Z"}""", Encoding.UTF8, "application/json"),
                },
                "/api/v1/admin/invites/inv1" => new HttpResponseMessage(HttpStatusCode.NoContent),
                _ => new HttpResponseMessage(HttpStatusCode.NotFound),
            };
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);

        var home = await api.GetHomeRecommendationsAsync();
        Assert.Single(home.QuickPicks);
        Assert.Single(home.DiscoverOnline);
        Assert.Equal("ext:deezer:42", home.DiscoverOnline[0].ToTrackDto().Id);

        var radio = await api.GetRadioAsync(trackId: "t1", limit: 10);
        Assert.Single(radio.Tracks);
        Assert.True(radio.Tracks[0].IsExternal);
        Assert.Equal("ext:itunes:99", radio.Tracks[0].Id);
        Assert.Equal("Carol", radio.Tracks[0].ArtistName);
        Assert.Equal("audio/mp4", radio.Tracks[0].MimeType);

        Assert.Single((await api.GetSimilarArtistsAsync("ar1")).External);

        // Zero play without completed/skipped is ignored safely.
        await api.ReportPlayEventAsync("t1", listenedSec: 0);
        Assert.DoesNotContain(paths, p => p.Contains("play-events"));

        // Future timestamp (> 5m ahead) is clamped before posting.
        var future = DateTimeOffset.UtcNow.AddHours(2);
        await api.ReportPlayEventAsync("t1", listenedSec: 30, durationPlayedSec: 35, completed: true, skipped: false, sourceContext: "radio", playedAt: future);
        Assert.NotNull(lastBody);
        using (var doc = JsonDocument.Parse(lastBody))
        {
            var sentAt = DateTimeOffset.Parse(doc.RootElement.GetProperty("playedAt").GetString()!);
            Assert.True(sentAt <= DateTimeOffset.UtcNow.AddMinutes(1));
            Assert.Equal("radio", doc.RootElement.GetProperty("sourceContext").GetString());
        }

        Assert.True((await api.GetDiscoverCapabilitiesAsync()).Enabled);
        var found = await api.SearchDiscoverAsync("rock", "track", 5);
        Assert.Single(found.Tracks);
        Assert.Equal("deezer", (await api.GetDiscoverTrendingAsync(5)).Provider);
        Assert.Empty((await api.GetDiscoverRelatedAsync("A", "B", 5)).Tracks);
        Assert.Equal("https://music.local/api/v1/discover/stream/deezer/42", api.BuildDiscoverStreamUrl("deezer", "42").ToString());
        Assert.Equal("https://music.local/api/v1/discover/cover?url=https%3A%2F%2Fcdn.example%2Fa.jpg", api.BuildDiscoverCoverUrl("https://cdn.example/a.jpg").ToString());

        var job = await api.ImportExternalTrackAsync(found.Tracks[0], allowPreviewFallback: true);
        Assert.Equal("j1", job.Id);
        Assert.Empty(await api.GetImportJobsAsync());
        await api.DeleteImportJobAsync("j1");

        Assert.Equal(1, (await api.GetAdminOverviewAsync()).Totals.Tracks);
        Assert.Equal("cancelled", (await api.CancelScanAsync("s1")).Status);
        await api.DeleteInviteAsync("inv1");

        api.BaseUrl = "https://other.local";
        Assert.Equal("https://other.local/api/v1/tracks/x/stream", api.GetStreamUri("x").ToString());
    }

    [Fact]
    public void ResolveTrackStreamUriRoutesExternalSafelyAndRejectsCrossOriginStreamUrl()
    {
        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)));

        var localTrack = new TrackDto(
            Id: "local-1",
            Title: "Local",
            ArtistId: "ar1",
            ArtistName: "Artist",
            AlbumId: "al1",
            AlbumTitle: "Album",
            TrackNumber: 1,
            DiscNumber: 1,
            Year: 2025,
            Genre: null,
            DurationSec: 120,
            BitrateKbps: 320,
            SampleRate: 44100,
            MimeType: "audio/mpeg",
            FileSize: 1000,
            ContentEtag: "e1",
            CoverHash: null,
            IsAvailable: true,
            IsLiked: false,
            UpdatedAt: "2026-01-01T00:00:00Z");

        Assert.Equal(
            "https://music.local/api/v1/tracks/local-1/stream",
            api.ResolveTrackStreamUri(localTrack).ToString());

        var extWithRelativeStream = new ExternalTrackDto(
            ExternalId: "42",
            Provider: "deezer",
            Title: "Ext Relative",
            Artist: "Bob",
            StreamUrl: "/api/v1/discover/stream/deezer/42").ToTrackDto();

        Assert.Equal(
            "https://music.local/api/v1/discover/stream/deezer/42",
            api.ResolveTrackStreamUri(extWithRelativeStream).ToString());

        var extWithSameOriginAbsolute = extWithRelativeStream with
        {
            StreamUrl = "https://music.local/api/v1/discover/stream/deezer/42",
        };
        Assert.Equal(
            "https://music.local/api/v1/discover/stream/deezer/42",
            api.ResolveTrackStreamUri(extWithSameOriginAbsolute).ToString());

        var extWithCrossOriginStream = extWithRelativeStream with
        {
            StreamUrl = "https://evil.example/steal-token.mp3",
        };
        Assert.Equal(
            "https://music.local/api/v1/discover/stream/deezer/42",
            api.ResolveTrackStreamUri(extWithCrossOriginStream).ToString());
    }
}

public class LyricsPhase2Tests
{
    [Fact]
    public void LrcParserStripsEnhancedWordTimestampsAndExtendedMetadataTags()
    {
        const string raw = """
            [la:ja]
            [tl:en]
            [lang:ja]
            [tool:lrc-maker]
            [total:180]
            [00:10.00]<00:10.00>Hello <00:10.50>world <00:11.00>again
            """;

        var parsed = LrcParser.Parse(raw);
        Assert.True(parsed.IsSynced);
        Assert.Single(parsed.Lines);
        Assert.Equal("Hello world again", parsed.Lines[0].Text);
        Assert.Equal(TimeSpan.FromSeconds(10), parsed.Lines[0].Time);
    }

    [Fact]
    public void TranslationAlignerRejectsMidLineLiteralBracketsWhenMwlMarkersAreMissing()
    {
        var original = new[] { "Verse [0] intro", "Chorus [1] drop" };
        var batch = TranslationAligner.Prepare(original);

        // Translator stripped [[MWL:n]] tokens, leaving literal mid-line [0] and [1] brackets.
        var aligned = TranslationAligner.Align(original.Length, batch, "Куплет [0] интро\nПрипев [1] дроп");
        Assert.Equal("Куплет [0] интро", aligned[0]);
        Assert.Equal("Припев [1] дроп", aligned[1]);
    }

    [Fact]
    public async Task RomanizerEnforcesCooldownAfter429AndCanDisposeClient()
    {
        Romanizer.ResetRateLimitStateForTests();
        var handler = new StubHandler(_ =>
        {
            var res = new HttpResponseMessage(HttpStatusCode.TooManyRequests);
            res.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromSeconds(30));
            return res;
        });

        using var http = new HttpClient(handler);
        var ex1 = await Assert.ThrowsAsync<HttpRequestException>(() => Romanizer.RomanizeViaTranslateEndpointAsync("Привет", http));
        var ex2 = await Assert.ThrowsAsync<HttpRequestException>(() => Romanizer.RomanizeViaTranslateEndpointAsync("Мир", http));
        Assert.Equal(HttpStatusCode.TooManyRequests, ex1.StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, ex2.StatusCode);
        Assert.Equal(1, handler.CallCount); // second call blocked by cooldown without hitting HTTP

        Romanizer.ResetRateLimitStateForTests();
        Romanizer.DisposeHttpClient();
    }
}
