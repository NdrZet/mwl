using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using Mwl.Core.Api;
using Mwl.Core.Auth;
using Mwl.Core.Cache;
using Mwl.Core.Lyrics;
using Mwl.Core.Media;
using Mwl.Core.Models;
using Mwl.Core.Playback;
using Mwl.Core.Streaming;
using Mwl.Core.Sync;
using Xunit;

namespace Mwl.Core.Tests;

internal static class TestFixtures
{
    public static TrackDto MakeTrack(
        string id,
        string title = "Song",
        string artistId = "ar1",
        string artistName = "Artist",
        string albumId = "al1",
        string albumTitle = "Album",
        string mime = "audio/flac",
        int? bitrate = 960,
        int? sampleRate = 44100,
        bool isLiked = false,
        string etag = "etag-1") =>
        new(id, title, artistId, artistName, albumId, albumTitle, 1, 1, 2026, "Rock",
            180, bitrate, sampleRate, mime, 1000, etag, null, true, isLiked, "2026-01-01T00:00:00Z");

    public static AuthTokenManager CreateAuthenticatedManager()
    {
        var store = new InMemoryTokenStore();
        store.Save(new StoredSession(
            "https://music.local/",
            "valid-token",
            "refresh-token",
            DateTimeOffset.UtcNow.AddHours(1),
            "alice",
            "member"));
        return new AuthTokenManager(store);
    }
}

public class AudioQualityFormatterTests
{
    [Fact]
    public void FormatsFullAndCompactBadgesFromTrackMetadata()
    {
        var flac = TestFixtures.MakeTrack("t1", mime: "audio/flac", bitrate: 960, sampleRate: 44100);
        Assert.Equal("FLAC · 44.1 kHz · 960 kbps", AudioQualityFormatter.FormatFullBadge(flac));
        Assert.Equal("FLAC", AudioQualityFormatter.FormatCompactBadge(flac));

        var hires = TestFixtures.MakeTrack("t2", mime: "audio/flac", bitrate: 2800, sampleRate: 96000);
        Assert.Equal("FLAC · 96 kHz · 2800 kbps", AudioQualityFormatter.FormatFullBadge(hires));
        Assert.Equal("FLAC 96", AudioQualityFormatter.FormatCompactBadge(hires));

        var mp3 = TestFixtures.MakeTrack("t3", mime: "audio/mpeg", bitrate: 320, sampleRate: 44100);
        Assert.Equal("MP3 · 44.1 kHz · 320 kbps", AudioQualityFormatter.FormatFullBadge(mp3));
        Assert.Equal("MP3 320", AudioQualityFormatter.FormatCompactBadge(mp3));
    }

    [Fact]
    public void FormatsHumanReadableSizes()
    {
        Assert.Equal("512 B", AudioQualityFormatter.FormatBytes(512));
        Assert.Equal("2 KB", AudioQualityFormatter.FormatBytes(2048));
        Assert.Equal("1.5 MB", AudioQualityFormatter.FormatBytes((long)(1.5 * 1024 * 1024)));
        Assert.Equal("2 GB", AudioQualityFormatter.FormatBytes(2L * 1024 * 1024 * 1024));
    }
}

public class TranslationAlignerTests
{
    [Fact]
    public void PreservesBlankLinesWhenTranslatorDropsThem()
    {
        var original = new[] { "First line", "", "Second line", "   ", "Third line" };
        var batch = TranslationAligner.Prepare(original);
        Assert.Equal(3, batch.OriginalIndices.Count);

        var aligned = TranslationAligner.Align(original.Length, batch, "[0] Первая строка\n[1] Вторая строка\n[2] Третья строка");
        Assert.Equal("Первая строка", aligned[0]);
        Assert.Null(aligned[1]);
        Assert.Equal("Вторая строка", aligned[2]);
        Assert.Null(aligned[3]);
        Assert.Equal("Третья строка", aligned[4]);
    }

    [Fact]
    public void FallsBackPositionallyWhenMarkersAreStripped()
    {
        var original = new[] { "One", "", "Two" };
        var batch = TranslationAligner.Prepare(original);

        var aligned = TranslationAligner.Align(original.Length, batch, "Один\nДва");
        Assert.Equal("Один", aligned[0]);
        Assert.Null(aligned[1]);
        Assert.Equal("Два", aligned[2]);
    }

    [Fact]
    public void SplitsFlattenedInlineMarkersWithSpacesFromRomanizer()
    {
        var original = new[] { "I wanna falling love", "予感 夢が続く", "約束しても" };
        var batch = TranslationAligner.Prepare(original);

        const string flattened = "[0 ] I wanna falling love [1 ] yokan yume ga tsudzuku [2 ] yakusoku shite mo";
        var aligned = TranslationAligner.Align(original.Length, batch, flattened);
        Assert.Equal("I wanna falling love", aligned[0]);
        Assert.Equal("yokan yume ga tsudzuku", aligned[1]);
        Assert.Equal("yakusoku shite mo", aligned[2]);
    }

    [Fact]
    public void RomanizerDetectsScriptsAndTransliteratesKanaAndCyrillicOffline()
    {
        Assert.False(Romanizer.NeedsRomanization("Show / Usseewa"));
        Assert.True(Romanizer.NeedsRomanization("うっせぇわ"));
        Assert.True(Romanizer.NeedsRomanization("踊"));
        Assert.True(Romanizer.NeedsRomanization("Привет"));

        Assert.Equal("usseewa", Romanizer.RomanizeOffline("うっせぇわ"));
        Assert.Equal("shoo", Romanizer.RomanizeOffline("ショー"));
        Assert.Equal("Privet mir", Romanizer.RomanizeOffline("Привет мир"));
    }
}

public class PlaybackQueueManagerTests
{
    [Fact]
    public void ShuffleKeepsCurrentTrackAndRestoresOriginalOrder()
    {
        var tracks = Enumerable.Range(1, 6).Select(i => TestFixtures.MakeTrack($"t{i}", $"Track {i}")).ToList();
        var mgr = new PlaybackQueueManager(new Random(42));
        mgr.SelectTrack(tracks[2], tracks);
        Assert.Equal("t3", mgr.CurrentTrack?.Id);

        mgr.SetShuffle(true);
        Assert.Equal("t3", mgr.CurrentTrack?.Id);
        Assert.Equal(0, mgr.CurrentIndex);
        Assert.Equal(tracks.Count, mgr.Count);

        mgr.SetShuffle(false);
        Assert.Equal("t3", mgr.CurrentTrack?.Id);
        Assert.Equal(2, mgr.CurrentIndex);
        Assert.Equal(tracks.Select(t => t.Id), mgr.Items.Select(t => t.Id));
    }

    [Fact]
    public void RepeatModesAndPlayNextEnqueueMoveRemoveWork()
    {
        var tracks = Enumerable.Range(1, 3).Select(i => TestFixtures.MakeTrack($"t{i}")).ToList();
        var mgr = new PlaybackQueueManager(new Random(7));
        mgr.SetQueue(tracks, "t1");

        var inserted = TestFixtures.MakeTrack("t-next");
        mgr.PlayNext(inserted);
        Assert.Equal(["t1", "t-next", "t2", "t3"], mgr.Items.Select(t => t.Id).ToArray());

        mgr.Enqueue(TestFixtures.MakeTrack("t-end"));
        Assert.Equal("t-end", mgr.Items[^1].Id);

        mgr.Move(4, 0);
        Assert.Equal("t-end", mgr.Items[0].Id);
        Assert.Equal("t1", mgr.CurrentTrack?.Id);
        Assert.Equal(1, mgr.CurrentIndex);

        mgr.RepeatMode = QueueRepeatMode.One;
        Assert.Equal("t1", mgr.MoveNext(forAutoAdvance: true)?.Id);

        mgr.RepeatMode = QueueRepeatMode.Off;
        mgr.SelectIndex(mgr.Count - 1);
        Assert.Null(mgr.MoveNext(forAutoAdvance: true));

        mgr.RepeatMode = QueueRepeatMode.All;
        Assert.Equal("t-end", mgr.MoveNext(forAutoAdvance: true)?.Id);

        var removedCurrent = mgr.RemoveAt(0);
        Assert.True(removedCurrent);
        Assert.Equal("t1", mgr.CurrentTrack?.Id);
    }
}

public class LoopbackStreamProxyTests : IDisposable
{
    private readonly string _tempDir;
    private readonly OfflineCacheStore _cache;

    public LoopbackStreamProxyTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"mwl-proxy-test-{Guid.NewGuid():N}");
        _cache = new OfflineCacheStore(_tempDir);
    }

    [Fact]
    public async Task ProxiesRangeAndBearerHeaderAndCachesFullGet()
    {
        var payload = Enumerable.Range(0, 512).Select(i => (byte)(i % 256)).ToArray();
        var track = TestFixtures.MakeTrack("t-stream", mime: "audio/flac", etag: "e-stream");
        string? seenAuth = null;

        var handler = new StubHandler(req =>
        {
            seenAuth = req.Headers.Authorization?.ToString();
            if (req.Headers.Range?.Ranges.FirstOrDefault() is { } range)
            {
                var from = (int)(range.From ?? 0);
                var to = (int)(range.To ?? (payload.Length - 1));
                var slice = payload[from..(to + 1)];
                var res = new HttpResponseMessage(HttpStatusCode.PartialContent)
                {
                    Content = new ByteArrayContent(slice),
                };
                res.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/flac");
                res.Content.Headers.ContentRange = new ContentRangeHeaderValue(from, to, payload.Length);
                return res;
            }

            var fullRes = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new ByteArrayContent(payload),
            };
            fullRes.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/flac");
            fullRes.Headers.ETag = new EntityTagHeaderValue("\"e-stream\"");
            return fullRes;
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);
        using var proxy = new LoopbackStreamProxy(api, _cache, maxAutoCacheBytes: 1024 * 1024);
        using var client = new HttpClient();

        var uri = proxy.RegisterAndBuildUri(track);

        // Wrong secret token must be rejected.
        using var bad = await client.GetAsync($"http://127.0.0.1:{proxy.Port}/stream/wrong/t-stream");
        Assert.Equal(HttpStatusCode.Forbidden, bad.StatusCode);

        // Partial Range request must forward Range + Bearer and NOT poison auto-cache.
        using var rangeReq = new HttpRequestMessage(HttpMethod.Get, uri);
        rangeReq.Headers.Range = new RangeHeaderValue(100, 199);
        using var rangeRes = await client.SendAsync(rangeReq);
        Assert.Equal(HttpStatusCode.PartialContent, rangeRes.StatusCode);
        Assert.Equal("Bearer valid-token", seenAuth);
        Assert.Equal(payload[100..200], await rangeRes.Content.ReadAsByteArrayAsync());
        Assert.Null(_cache.GetValidTrack(track.Id));

        // Full GET must relay all bytes AND persist into offline auto-cache.
        using var fullRes = await client.GetAsync(uri);
        Assert.Equal(HttpStatusCode.OK, fullRes.StatusCode);
        Assert.Equal(payload, await fullRes.Content.ReadAsByteArrayAsync());

        // Wait briefly for proxy post-flush commit.
        CachedTrackEntry? cached = null;
        for (var i = 0; i < 20 && cached is null; i++)
        {
            cached = _cache.GetValidTrack(track.Id, track.ContentEtag);
            if (cached is null) await Task.Delay(25);
        }
        Assert.NotNull(cached);
        Assert.Equal(payload, File.ReadAllBytes(cached.LocalFilePath));

        // Subsequent Range request must be served from local cache without hitting upstream again.
        var callsBefore = handler.CallCount;
        using var cachedRangeReq = new HttpRequestMessage(HttpMethod.Get, uri);
        cachedRangeReq.Headers.Range = new RangeHeaderValue(10, 19);
        using var cachedRangeRes = await client.SendAsync(cachedRangeReq);
        Assert.Equal(HttpStatusCode.PartialContent, cachedRangeRes.StatusCode);
        Assert.Equal(payload[10..20], await cachedRangeRes.Content.ReadAsByteArrayAsync());
        Assert.Equal(callsBefore, handler.CallCount);
    }

    public void Dispose()
    {
        _cache.Dispose();
        if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true);
    }
}

public class OfflineSyncAndExtendedCacheTests : IDisposable
{
    private readonly string _tempDir;
    private readonly OfflineCacheStore _cache;

    public OfflineSyncAndExtendedCacheTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"mwl-sync-test-{Guid.NewGuid():N}");
        _cache = new OfflineCacheStore(_tempDir);
    }

    [Fact]
    public async Task SyncReplaysPendingOpsAndPopulatesOfflineMirror()
    {
        var track = TestFixtures.MakeTrack("t1", "Offline Song", isLiked: false);
        var album = new AlbumDto("al1", "Album", "Artist", 2026, null, 1, 180, "2026-01-01T00:00:00Z");
        var artist = new ArtistDto("ar1", "Artist", null, null, "Rock", 1, 1, "2026-01-01T00:00:00Z");
        var calls = new List<string>();

        var handler = new StubHandler(req =>
        {
            calls.Add($"{req.Method.Method} {req.RequestUri!.AbsolutePath}");
            return req.RequestUri.AbsolutePath switch
            {
                "/api/v1/me/likes/t1" => new HttpResponseMessage(HttpStatusCode.NoContent),
                "/api/v1/me/plays" => new HttpResponseMessage(HttpStatusCode.Created)
                {
                    Content = JsonContent.Create(new { success = true }),
                },
                "/api/v1/sync" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new SyncResponseDto(
                        "2026-12-22T00:00:00Z",
                        [track],
                        ["t1"],
                        [])),
                },
                "/api/v1/albums" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new PagedResponse<AlbumDto>([album], null)),
                },
                "/api/v1/artists" => new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new PagedResponse<ArtistDto>([artist], null)),
                },
                _ => new HttpResponseMessage(HttpStatusCode.NotFound),
            };
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);
        var sync = new OfflineSyncService(api, _cache);

        sync.QueueLike("t1", true);
        sync.QueuePlay("t1", 42.5);
        Assert.Equal(2, _cache.GetPendingOpCount());

        var result = await sync.SyncNowAsync();
        Assert.True(result.Succeeded);
        Assert.Equal(2, result.ReplayedOps);
        Assert.Equal(0, result.RemainingOps);
        Assert.Equal("PUT /api/v1/me/likes/t1", calls[0]);
        Assert.Equal("POST /api/v1/me/plays", calls[1]);

        var mirrored = _cache.GetMirrorTracks(likedOnly: true);
        Assert.Single(mirrored);
        Assert.Equal("Offline Song", mirrored[0].Title);
        Assert.Single(_cache.GetMirrorAlbums());
        Assert.Single(_cache.GetMirrorArtists());
        Assert.Single(_cache.SearchMirror("Offline").Tracks);
    }

    [Fact]
    public async Task CoverLruEvictionAndTranslationCacheWork()
    {
        var h1 = new string('a', 64);
        var h2 = new string('b', 64);
        await _cache.SaveCoverBytesAsync(h1, "thumb", new byte[100], maxCoverCacheBytes: 150);
        await Task.Delay(20);
        await _cache.SaveCoverBytesAsync(h2, "thumb", new byte[100], maxCoverCacheBytes: 150);

        Assert.Null(_cache.GetCachedCoverPath(h1, "thumb"));
        Assert.NotNull(_cache.GetCachedCoverPath(h2, "thumb"));

        _cache.PutTranslation("Hello", "ru", "Привет");
        Assert.Equal("Привет", _cache.GetTranslation("Hello", "ru"));
        Assert.Null(_cache.GetTranslation("Hello", "de"));

        // Verify pinned offline file survives ETag mismatch instead of being deleted.
        var pinnedPath = Path.Combine(_cache.TracksDirectory, "t-pin.flac");
        File.WriteAllBytes(pinnedPath, [1, 2, 3]);
        _cache.PutTrack("t-pin", pinnedPath, 3, "old-etag", isPinned: true);
        Assert.Null(_cache.GetValidTrack("t-pin", "new-etag", allowStalePinned: false));
        Assert.True(File.Exists(pinnedPath));
        Assert.NotNull(_cache.GetValidTrack("t-pin", "new-etag", allowStalePinned: true));

        // Verify artist biographies survive replaceAll sync updates.
        _cache.UpsertArtistDetail(new ArtistDetailDto(
            "ar-bio", "Кино", "English bio", "Русская биография", null, null, "Rock", "2026-01-01T00:00:00Z", [], []));
        _cache.UpsertArtists([new ArtistDto("ar-bio", "Кино", null, null, null, 1, 1, "2026-01-02T00:00:00Z")], replaceAll: true);
        var restored = _cache.GetMirrorArtistDetail("ar-bio");
        Assert.Equal("Русская биография", restored?.BioRu);
        Assert.Equal("English bio", restored?.BioEn);
        Assert.Single(_cache.SearchMirror("кино").Artists);
    }

    public void Dispose()
    {
        _cache.Dispose();
        if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true);
    }
}
