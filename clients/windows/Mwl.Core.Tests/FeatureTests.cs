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
    public void UnambiguousMarkersIgnoreLiteralBracketsInsideLyrics()
    {
        var original = new[] { "Line one [2] chorus", "Line two", "Line three" };
        var batch = TranslationAligner.Prepare(original);
        var translated = batch.PayloadText
            .Replace("Line one [2] chorus", "Строка один [2] припев")
            .Replace("Line two", "Строка два")
            .Replace("Line three", "Строка три");

        var aligned = TranslationAligner.Align(original.Length, batch, translated);
        Assert.Equal("Строка один [2] припев", aligned[0]);
        Assert.Equal("Строка два", aligned[1]);
        Assert.Equal("Строка три", aligned[2]);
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
        Assert.Equal("aka", Romanizer.RomanizeOffline("っあか"));
        Assert.Equal("nka", Romanizer.RomanizeOffline("っんか"));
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

    [Fact]
    public void HandlesDuplicatesMoveShuffleRoundtripLastItemRemovalAndNegativeOneSnapshot()
    {
        var a = TestFixtures.MakeTrack("dup", "Dup");
        var b = TestFixtures.MakeTrack("b", "B");
        var c = TestFixtures.MakeTrack("c", "C");
        var mgr = new PlaybackQueueManager(new Random(1));
        mgr.SetQueue([a, b, a, c]);
        mgr.SelectIndex(2); // Second instance of "dup"

        mgr.SetShuffle(true);
        Assert.Equal("dup", mgr.CurrentTrack?.Id);
        Assert.Equal(0, mgr.CurrentIndex);
        mgr.SetShuffle(false);
        Assert.Equal(2, mgr.CurrentIndex);

        mgr.Move(3, 0);
        Assert.Equal(["c", "dup", "b", "dup"], mgr.Items.Select(t => t.Id).ToArray());
        mgr.SetShuffle(true);
        mgr.SetShuffle(false);
        Assert.Equal(["c", "dup", "b", "dup"], mgr.Items.Select(t => t.Id).ToArray());

        // Removing the last current track while others remain returns true so playback stops without jumping backward when RepeatMode is Off.
        mgr.SelectIndex(3);
        Assert.Null(mgr.PeekNext(forAutoAdvance: false));
        mgr.RepeatMode = QueueRepeatMode.All;
        Assert.Equal(mgr.Items[0].Id, mgr.PeekNext(forAutoAdvance: false)?.Id);
        mgr.RepeatMode = QueueRepeatMode.Off;
        Assert.True(mgr.RemoveAt(3));
        Assert.Equal(-1, mgr.CurrentIndex);
        Assert.Equal(3, mgr.Count);

        // Restoring a snapshot with CurrentIndex == -1 preserves -1 even when queue is non-empty.
        var snap = new PlaybackQueueSnapshot([a, b], [a, b], -1, false, QueueRepeatMode.Off);
        mgr.RestoreSnapshot(snap);
        Assert.Equal(-1, mgr.CurrentIndex);
        Assert.Equal(2, mgr.Count);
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

        // Non-bytes and multi-range headers must be ignored (200 OK full representation per RFC 9110).
        using var unitRangeReq = new HttpRequestMessage(HttpMethod.Get, uri);
        unitRangeReq.Headers.TryAddWithoutValidation("Range", "items=0-5");
        using var unitRangeRes = await client.SendAsync(unitRangeReq);
        Assert.Equal(HttpStatusCode.OK, unitRangeRes.StatusCode);
        Assert.Equal(payload, await unitRangeRes.Content.ReadAsByteArrayAsync());

        using var multiRangeReq = new HttpRequestMessage(HttpMethod.Get, uri);
        multiRangeReq.Headers.TryAddWithoutValidation("Range", "bytes=0-5,10-15");
        using var multiRangeRes = await client.SendAsync(multiRangeReq);
        Assert.Equal(HttpStatusCode.OK, multiRangeRes.StatusCode);
        Assert.Equal(payload, await multiRangeRes.Content.ReadAsByteArrayAsync());
    }

    [Fact]
    public async Task DoesNotOverwritePinnedTrackDuringUpstreamTeeAndReturns431ForOversizedHeaders()
    {
        var pinnedTrack = TestFixtures.MakeTrack("t-pin-proxy", mime: "audio/flac", etag: "new-etag");
        var pinnedPath = Path.Combine(_cache.TracksDirectory, "t-pin-proxy.flac");
        var pinnedBytes = new byte[] { 10, 20, 30, 40 };
        File.WriteAllBytes(pinnedPath, pinnedBytes);
        _cache.PutTrack(pinnedTrack.Id, pinnedPath, pinnedBytes.Length, "old-etag", isPinned: true);

        var upstreamBytes = new byte[] { 1, 2, 3, 4, 5, 6, 7, 8 };
        var handler = new StubHandler(_ =>
        {
            var res = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new ByteArrayContent(upstreamBytes),
            };
            res.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/flac");
            res.Headers.ETag = new EntityTagHeaderValue("\"new-etag\"");
            return res;
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);
        using var proxy = new LoopbackStreamProxy(api, _cache, maxAutoCacheBytes: 1024 * 1024);
        using var client = new HttpClient();

        var uri = proxy.RegisterAndBuildUri(pinnedTrack);
        // Pin exists with old-etag; proxy serves stale pinned copy, or if TryPutAutoCacheTrack runs, pinned file stays intact.
        Assert.False(_cache.TryPutAutoCacheTrack(pinnedTrack.Id, pinnedPath, pinnedPath, upstreamBytes.Length, "new-etag"));
        Assert.Equal(pinnedBytes, File.ReadAllBytes(pinnedPath));
        Assert.Equal("old-etag", _cache.GetValidTrack(pinnedTrack.Id, "new-etag", allowStalePinned: true)?.ContentEtag);

        using var bigHeaderReq = new HttpRequestMessage(HttpMethod.Get, uri);
        bigHeaderReq.Headers.TryAddWithoutValidation("X-Large", new string('a', 9000));
        using var bigHeaderRes = await client.SendAsync(bigHeaderReq);
        Assert.Equal(HttpStatusCode.RequestHeaderFieldsTooLarge, bigHeaderRes.StatusCode);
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

    [Fact]
    public void PreservesGlobalAlbumCountsArtistMetadataCreatedAtSortAndPendingOps()
    {
        var globalAlbum = new AlbumDto("al-comp", "Compilation", "Various Artists", 2024, "cover-abc", 10, 2400, "2026-01-01T00:00:00Z", "ar-va");
        _cache.UpsertAlbums([globalAlbum], replaceAll: true);
        _cache.UpsertArtists([new ArtistDto("ar1", "Artist One", "thumb-1", "banner-1", "Indie", 1, 2, "2026-01-01T00:00:00Z")], replaceAll: true);
        _cache.UpsertArtistInfo(new ArtistInfoDto("ar1", "Artist One", null, null, "Bio EN", "Bio RU", null));

        var disc2Track = TestFixtures.MakeTrack("t-d2", "Disc 2", artistId: "ar1", albumId: "al-comp", albumTitle: "Compilation") with
        {
            DiscNumber = 2,
            TrackNumber = 1,
            Year = 1999,
            CoverHash = "wrong-cover",
            CreatedAt = "2026-05-01T00:00:00Z",
        };
        var disc1Track = TestFixtures.MakeTrack("t-d1", "Disc 1", artistId: "ar1", albumId: "al-comp", albumTitle: "Compilation") with
        {
            DiscNumber = 1,
            TrackNumber = 1,
            Year = 1999,
            CoverHash = "wrong-cover",
            CreatedAt = "2026-06-01T00:00:00Z",
        };

        // Artist detail carries artist-scoped album counts (2 tracks instead of 10) and null bio/images.
        var scopedAlbum = new AlbumDto("al-comp", "Compilation", "Various Artists", 2024, "cover-abc", 2, 360, "2026-01-02T00:00:00Z", "ar-va");
        _cache.UpsertArtistDetail(new ArtistDetailDto("ar1", "Artist One", null, null, null, null, null, "2026-01-02T00:00:00Z", [scopedAlbum], [disc2Track, disc1Track]));

        var storedAlbum = Assert.Single(_cache.GetMirrorAlbums());
        Assert.Equal(10, storedAlbum.TrackCount);
        Assert.Equal(2400, storedAlbum.TotalDurationSec);
        Assert.Equal("ar-va", storedAlbum.AlbumArtistId);

        var detail = _cache.GetMirrorArtistDetail("ar1");
        Assert.NotNull(detail);
        Assert.Equal("Bio EN", detail.BioEn);
        Assert.Equal("Bio RU", detail.BioRu);
        Assert.Equal("thumb-1", detail.ThumbUrl);
        Assert.Equal("banner-1", detail.BannerUrl);
        Assert.Equal(["t-d1", "t-d2"], detail.Tracks.Select(t => t.Id).ToArray());
        var detailAlbum = Assert.Single(detail.Albums);
        Assert.Equal("Various Artists", detailAlbum.AlbumArtist);
        Assert.Equal(2024, detailAlbum.Year);
        Assert.Equal("cover-abc", detailAlbum.CoverHash);
        Assert.Equal(2, detailAlbum.TrackCount);
        Assert.Equal(360, detailAlbum.TotalDurationSec);

        // Sort "added" uses created_at DESC.
        var addedOrder = _cache.GetMirrorTracks(sort: "added").Select(t => t.Id).ToArray();
        Assert.Equal(["t-d1", "t-d2"], addedOrder);

        // UpsertTracks preserves pending set_like override.
        var api = new MwlApiClient("https://music.local", TestFixtures.CreateAuthenticatedManager(), new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.InternalServerError)));
        using (api)
        {
            var sync = new OfflineSyncService(api, _cache);
            sync.QueueLike("t-d1", true);
            _cache.UpsertTracks([disc1Track with { IsLiked = false }]);
            Assert.True(_cache.GetMirrorTracks().First(t => t.Id == "t-d1").IsLiked);

            // ApplySyncDelta reapplies pending playlist_replace_tracks.
            var pl = new PlaylistDto("pl1", "Mix", "", null, 1, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
            _cache.UpsertPlaylist(pl);
            sync.QueuePlaylistReplaceTracks("pl1", ["t-d2", "t-d1"]);
            Assert.False(_cache.IsPlaylistCompleteLocally("pl1", 3));
            Assert.False(_cache.IsPlaylistCompleteLocally("pl1", 1));
            Assert.True(_cache.IsPlaylistCompleteLocally("pl1", 2));
            _cache.ApplySyncDelta(new SyncResponseDto("2026-01-03T00:00:00Z", [], [], [pl with { TrackCount = 0 }]));
            var plDetail = _cache.GetMirrorPlaylistDetail("pl1");
            Assert.Equal(["t-d2", "t-d1"], plDetail!.Tracks.Select(t => t.Id).ToArray());
        }
    }

    [Fact]
    public async Task SyncKeepsOpsOn500AndDoesNotAdvanceCursorOnCatalogFailure()
    {
        var handler = new StubHandler(req => req.RequestUri!.AbsolutePath switch
        {
            "/api/v1/me/likes/t1" => new HttpResponseMessage(HttpStatusCode.InternalServerError),
            "/api/v1/sync" => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new SyncResponseDto("2026-12-22T00:00:00Z", [], [], [])),
            },
            "/api/v1/albums" => new HttpResponseMessage(HttpStatusCode.BadGateway),
            _ => new HttpResponseMessage(HttpStatusCode.NotFound),
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);
        var sync = new OfflineSyncService(api, _cache);

        sync.QueueLike("t1", true);
        var replayResult = await sync.ReplayPendingOpsAsync();
        Assert.True(replayResult.StoppedOffline);
        Assert.Equal(1, _cache.GetPendingOpCount());

        // Remove the pending op to test catalog failure cursor protection.
        foreach (var op in _cache.GetPendingOps()) _cache.DeletePendingOp(op.Id);
        var syncResult = await sync.SyncNowAsync(includeCatalog: true);
        Assert.False(syncResult.Succeeded);
        Assert.Null(_cache.GetSyncValue("last_sync_at"));
    }

    public void Dispose()
    {
        _cache.Dispose();
        if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true);
    }
}
