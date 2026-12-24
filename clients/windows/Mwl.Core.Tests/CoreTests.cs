using System.Net;
using System.Net.Http.Json;
using System.Text;
using Mwl.Core.Api;
using Mwl.Core.Auth;
using Mwl.Core.Cache;
using Mwl.Core.Lyrics;
using Mwl.Core.Models;
using Xunit;

namespace Mwl.Core.Tests;

internal sealed class StubHandler : HttpMessageHandler
{
    private readonly Func<HttpRequestMessage, HttpResponseMessage> _handler;
    public int CallCount { get; private set; }

    public StubHandler(Func<HttpRequestMessage, HttpResponseMessage> handler) => _handler = handler;

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        CallCount++;
        return Task.FromResult(_handler(request));
    }
}

public class LrcParserTests
{
    [Fact]
    public void ParsesSyncedLyricsWithOffsetMetaTagsAndMultiTimestamps()
    {
        const string raw = """
            [ar:Test Artist]
            [ti:Test Track]
            [offset:500]
            [0:02.5][01:05.250]Hello world
            [105:00.00]Long track line
            """;

        var parsed = LrcParser.Parse(raw);
        Assert.True(parsed.IsSynced);
        Assert.Equal(3, parsed.Lines.Count);
        Assert.Equal(TimeSpan.FromMilliseconds(2000), parsed.Lines[0].Time);
        Assert.Equal("Hello world", parsed.Lines[0].Text);
        Assert.Equal(TimeSpan.FromMilliseconds(64750), parsed.Lines[1].Time);
        Assert.Equal(TimeSpan.FromMilliseconds((105 * 60 * 1000) - 500), parsed.Lines[2].Time);

        Assert.Equal(-1, LrcParser.FindActiveIndex(parsed, TimeSpan.FromSeconds(1)));
        Assert.Equal(0, LrcParser.FindActiveIndex(parsed, TimeSpan.FromSeconds(2)));
        Assert.Equal(1, LrcParser.FindActiveIndex(parsed, TimeSpan.FromSeconds(70)));
    }

    [Fact]
    public void ParsesPlainLyricsAsUnsynced()
    {
        var parsed = LrcParser.Parse("Line one\nLine two");
        Assert.False(parsed.IsSynced);
        Assert.Equal(2, parsed.Lines.Count);
        Assert.Equal(-1, LrcParser.FindActiveIndex(parsed, TimeSpan.FromMinutes(1)));
    }

    [Fact]
    public void HandlesBomTrailingOffsetInvalidSecondsDuplicateTimestampsAndExtremeOffset()
    {
        const string raw = "\uFEFF[00:05.00]First\n[00:05.00]Second\n[00:65.00]Invalid seconds\n[offset:1000]\n";
        var parsed = LrcParser.Parse(raw);
        Assert.True(parsed.IsSynced);
        Assert.Equal(2, parsed.Lines.Count);
        Assert.Equal(TimeSpan.FromMilliseconds(4000), parsed.Lines[0].Time);
        Assert.Equal("First", parsed.Lines[0].Text);
        Assert.Equal(TimeSpan.FromMilliseconds(4000), parsed.Lines[1].Time);
        Assert.Equal("Second", parsed.Lines[1].Text);

        var extreme = LrcParser.Parse("[00:01.00]Line\n[offset:-2147483648]");
        Assert.True(extreme.IsSynced);
        Assert.Single(extreme.Lines);
        Assert.Equal(TimeSpan.FromMilliseconds(1000L + 2147483648L), extreme.Lines[0].Time);
    }
}

public class AuthAndApiTests
{
    private static AuthTokensResponse MakeTokens(string access, string refresh, int expiresIn = 900) =>
        new(new UserDto("u1", "alice", null, "member", true, "2026-01-01T00:00:00Z"), access, refresh, expiresIn);

    [Fact]
    public async Task SingleFlightRefreshRunsOnceForConcurrentRequests()
    {
        var refreshHandler = new StubHandler(_ =>
        {
            Thread.Sleep(50);
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(MakeTokens("new-access", "new-refresh")),
            };
        });

        var store = new InMemoryTokenStore();
        store.Save(new StoredSession(
            "https://music.local/",
            "expired-access",
            "old-refresh",
            DateTimeOffset.UtcNow.AddSeconds(-10),
            "alice",
            "member"));

        using var manager = new AuthTokenManager(store, refreshHandler);
        var results = await Task.WhenAll(
            manager.GetValidAccessTokenAsync(),
            manager.GetValidAccessTokenAsync(),
            manager.GetValidAccessTokenAsync());

        Assert.Equal(1, refreshHandler.CallCount);
        Assert.All(results, t => Assert.Equal("new-access", t));
    }

    [Fact]
    public async Task ApiClientRetriesOnceOn401AndParsesErrorEnvelope()
    {
        var refreshHandler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = JsonContent.Create(MakeTokens("refreshed-token", "r2")),
        });

        var apiAttempts = 0;
        var apiHandler = new StubHandler(req =>
        {
            apiAttempts++;
            if (req.RequestUri!.AbsolutePath == "/api/v1/me/likes")
            {
                if (req.Headers.Authorization?.Parameter == "stale-token")
                {
                    return new HttpResponseMessage(HttpStatusCode.Unauthorized);
                }
                return new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = JsonContent.Create(new { trackIds = new[] { "t1", "t2" } }),
                };
            }
            return new HttpResponseMessage(HttpStatusCode.NotFound)
            {
                Content = new StringContent("""{"error":{"code":"TRACK_NOT_FOUND","message":"Missing"}}""", Encoding.UTF8, "application/json"),
            };
        });

        var store = new InMemoryTokenStore();
        store.Save(new StoredSession("https://music.local/", "stale-token", "r1", DateTimeOffset.UtcNow.AddMinutes(10), "alice", "member"));

        using var manager = new AuthTokenManager(store, refreshHandler);
        using var client = new MwlApiClient("https://music.local", manager, apiHandler);

        var res = await client.HttpClient.GetFromJsonAsync<LikesResponseDto>(client.BuildUri("api/v1/me/likes"));
        Assert.Equal(2, res!.TrackIds.Count);
        Assert.Equal(2, apiAttempts);
        Assert.Equal(1, refreshHandler.CallCount);

        var ex = await Assert.ThrowsAsync<MwlApiException>(() => client.GetAlbumAsync("missing"));
        Assert.Equal(404, ex.StatusCode);
        Assert.Equal("TRACK_NOT_FOUND", ex.ErrorCode);
    }
}

public class OfflineCacheStoreTests : IDisposable
{
    private readonly string _tempDir;
    private readonly OfflineCacheStore _cache;

    public OfflineCacheStoreTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"mwl-cache-test-{Guid.NewGuid():N}");
        _cache = new OfflineCacheStore(_tempDir);
    }

    [Fact]
    public void EvictsOldestAutoCachedEntriesWithoutRemovingPinnedTracks()
    {
        var p1 = Path.Combine(_cache.TracksDirectory, "t1.mp3");
        var p2 = Path.Combine(_cache.TracksDirectory, "t2.mp3");
        var p3 = Path.Combine(_cache.TracksDirectory, "t3.mp3");
        File.WriteAllBytes(p1, new byte[100]);
        File.WriteAllBytes(p2, new byte[100]);
        File.WriteAllBytes(p3, new byte[100]);

        _cache.PutTrack("t1", p1, 100, "e1", isPinned: true);
        _cache.PutTrack("t2", p2, 100, "e2", isPinned: false);
        Thread.Sleep(20);
        _cache.PutTrack("t3", p3, 100, "e3", isPinned: false);

        var evicted = _cache.EvictAutoCache(maxAutoCacheBytes: 120);
        Assert.Equal(1, evicted);
        Assert.NotNull(_cache.GetValidTrack("t1", "e1")); // pinned kept
        Assert.Null(_cache.GetValidTrack("t2"));          // oldest unpinned removed
        Assert.NotNull(_cache.GetValidTrack("t3", "e3")); // newest unpinned kept
    }

    [Fact]
    public async Task ResumesPartialDownloadWithRangeHeader()
    {
        var fullData = Enumerable.Range(0, 100).Select(i => (byte)i).ToArray();
        var track = new TrackDto(
            "t-resume", "Song", "ar1", "Artist", "al1", "Album",
            1, 1, 2026, null, 10, 320, 44100, "audio/mpeg", fullData.Length, "etag-1",
            null, true, false, "2026-01-01T00:00:00Z");

        var etagHash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes("etag-1"))).ToLowerInvariant()[..12];
        var partPath = Path.Combine(_cache.TracksDirectory, $"t-resume.mp3.{etagHash}.part");
        File.WriteAllBytes(partPath, fullData[..40]);

        var handler = new StubHandler(req =>
        {
            Assert.Equal(40, req.Headers.Range?.Ranges.First().From);
            var res = new HttpResponseMessage(HttpStatusCode.PartialContent)
            {
                Content = new ByteArrayContent(fullData[40..]),
            };
            res.Content.Headers.ContentRange = new System.Net.Http.Headers.ContentRangeHeaderValue(40, 99, 100);
            return res;
        });

        using var http = new HttpClient(handler);
        var entry = await _cache.DownloadTrackAsync(
            http,
            new Uri("https://music.local/api/v1/tracks/t-resume/stream"),
            track,
            isPinned: false,
            maxAutoCacheBytes: 1024 * 1024);

        Assert.Equal(fullData, File.ReadAllBytes(entry.LocalFilePath));
        Assert.False(File.Exists(partPath));
    }

    public void Dispose()
    {
        _cache.Dispose();
        if (Directory.Exists(_tempDir))
        {
            Directory.Delete(_tempDir, recursive: true);
        }
    }
}
