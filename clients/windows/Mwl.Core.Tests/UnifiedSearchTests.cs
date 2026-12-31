using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Mwl.Core.Api;
using Mwl.Core.Cache;
using Mwl.Core.Media;
using Mwl.Core.Models;
using Xunit;

namespace Mwl.Core.Tests;

public class UnifiedSearchAndLosslessTests : IDisposable
{
    private readonly string _tempDir;
    private readonly OfflineCacheStore _cache;

    public UnifiedSearchAndLosslessTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), $"mwl-unified-test-{Guid.NewGuid():N}");
        _cache = new OfflineCacheStore(_tempDir);
    }

    [Fact]
    public async Task SearchAsyncSendsUnifiedQueryParamsAndNormalizesExternalItems()
    {
        string? seenQuery = null;
        var handler = new StubHandler(req =>
        {
            seenQuery = req.RequestUri!.PathAndQuery;
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("""
                    {
                      "tracks": [
                        {
                          "id": "t-local",
                          "title": "Local FLAC",
                          "artistId": "ar1",
                          "artistName": "Artist One",
                          "albumId": "al1",
                          "albumTitle": "Album One",
                          "durationSec": 210,
                          "mimeType": "audio/flac",
                          "sampleRate": 44100,
                          "bitrateKbps": 920,
                          "fileSize": 25000000,
                          "contentEtag": "etag-local",
                          "isAvailable": true,
                          "isLiked": true,
                          "updatedAt": "2026-12-30T00:00:00Z",
                          "isLossless": true,
                          "qualityLabel": "FLAC"
                        },
                        {
                          "id": "ext:deezer:123",
                          "title": "Extended Track",
                          "artistId": "",
                          "artistName": "Artist Two",
                          "albumId": "",
                          "albumTitle": "Album Two",
                          "durationSec": 180,
                          "mimeType": "audio/flac",
                          "fileSize": 0,
                          "contentEtag": "",
                          "isAvailable": true,
                          "isLiked": false,
                          "createdAt": "",
                          "updatedAt": "",
                          "isExternal": true,
                          "provider": "deezer",
                          "externalId": "123",
                          "isPreview": false,
                          "streamUrl": "/api/v1/discover/stream/deezer/123",
                          "coverUrl": "/api/v1/discover/cover?url=https%3A%2F%2Fimg.example%2F1.jpg",
                          "isLossless": true
                        }
                      ],
                      "albums": [
                        {
                          "id": "ext:deezer:al9",
                          "title": "Album Two",
                          "albumArtist": "Artist Two",
                          "year": 2025,
                          "coverHash": null,
                          "trackCount": 10,
                          "totalDurationSec": 0,
                          "updatedAt": "",
                          "isExternal": true,
                          "provider": "deezer",
                          "externalId": "al9",
                          "coverUrl": "/api/v1/discover/cover?url=https%3A%2F%2Fimg.example%2Fal.jpg"
                        }
                      ],
                      "artists": [
                        {
                          "id": "ext:deezer:ar7",
                          "name": "Artist Two",
                          "thumbUrl": "/api/v1/discover/cover?url=https%3A%2F%2Fimg.example%2Far.jpg",
                          "bannerUrl": null,
                          "genre": "Rock",
                          "albumCount": 0,
                          "trackCount": 0,
                          "updatedAt": "",
                          "isExternal": true,
                          "provider": "deezer",
                          "externalId": "ar7"
                        }
                      ],
                      "meta": {
                        "quality": "flac",
                        "includeExternal": true,
                        "externalIncluded": true,
                        "losslessExternalAvailable": true
                      }
                    }
                    """, Encoding.UTF8, "application/json"),
            };
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);

        var res = await api.SearchAsync("Artist", limit: 25, includeExternal: true, quality: "flac");

        Assert.NotNull(seenQuery);
        Assert.Contains("q=Artist", seenQuery);
        Assert.Contains("limit=25", seenQuery);
        Assert.Contains("includeExternal=true", seenQuery);
        Assert.Contains("quality=flac", seenQuery);

        Assert.NotNull(res.Meta);
        Assert.Equal("flac", res.Meta.Quality);
        Assert.True(res.Meta.IncludeExternal);
        Assert.True(res.Meta.ExternalIncluded);
        Assert.True(res.Meta.LosslessExternalAvailable);

        Assert.Equal(2, res.Tracks.Count);
        Assert.True(res.Tracks[0].IsLossless);
        Assert.True(res.Tracks[1].IsExternal);
        Assert.True(res.Tracks[1].IsLossless);
        Assert.Equal("ext:deezer:123", res.Tracks[1].Id);
        Assert.Equal("FLAC", AudioQualityFormatter.FormatCompactBadge(res.Tracks[1]));

        var album = Assert.Single(res.Albums);
        Assert.True(album.IsExternal);
        Assert.Equal("ext:deezer:al9", album.Id);
        Assert.NotNull(album.CoverUrl);

        var artist = Assert.Single(res.Artists);
        Assert.True(artist.IsExternal);
        Assert.Equal("ext:deezer:ar7", artist.Id);
    }

    [Fact]
    public async Task SearchAsyncSupportsLocalOnlyAndBackwardCompatibleResponseWithoutMeta()
    {
        string? seenQuery = null;
        var handler = new StubHandler(req =>
        {
            seenQuery = req.RequestUri!.PathAndQuery;
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("""{"tracks":[],"albums":[],"artists":[]}""", Encoding.UTF8, "application/json"),
            };
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);

        var res = await api.SearchAsync("Кино", limit: 15, includeExternal: false);
        Assert.Contains("includeExternal=false", seenQuery);
        Assert.DoesNotContain("quality=", seenQuery);
        Assert.Null(res.Meta);
        Assert.Empty(res.Tracks);
    }

    [Fact]
    public async Task ResolveExternalTrackPostsExpectedPayloadAndNormalizesResponse()
    {
        string? sentBody = null;
        var handler = new AsyncStubHandler(async (req, ct) =>
        {
            Assert.Equal(HttpMethod.Post, req.Method);
            Assert.Equal("/api/v1/tracks/resolve-external", req.RequestUri!.AbsolutePath);
            sentBody = await req.Content!.ReadAsStringAsync(ct);

            return new HttpResponseMessage(HttpStatusCode.Created)
            {
                Content = JsonContent.Create(new
                {
                    track = new
                    {
                        id = "local-99",
                        title = "Saved Song",
                        artistId = "ar-9",
                        artistName = "Artist",
                        albumId = "al-9",
                        albumTitle = "Album",
                        durationSec = 200,
                        mimeType = "audio/flac",
                        fileSize = 30000000,
                        contentEtag = "etag-99",
                        isAvailable = true,
                        isLiked = true,
                        updatedAt = "2026-12-30T00:00:00Z",
                        isLossless = true,
                    },
                    persisted = true,
                    existed = false,
                    quality = "flac",
                }),
            };
        });

        using var tokens = TestFixtures.CreateAuthenticatedManager();
        using var api = new MwlApiClient("https://music.local", tokens, handler);

        var res = await api.ResolveExternalTrackAsync(new ResolveExternalRequestDto(
            Provider: "deezer",
            ExternalId: "42",
            Title: "Saved Song",
            Artist: "Artist",
            Album: "Album",
            Like: true,
            PlaylistId: "pl-1"));

        Assert.NotNull(sentBody);
        using (var doc = JsonDocument.Parse(sentBody))
        {
            Assert.Equal("deezer", doc.RootElement.GetProperty("provider").GetString());
            Assert.Equal("42", doc.RootElement.GetProperty("externalId").GetString());
            Assert.True(doc.RootElement.GetProperty("like").GetBoolean());
            Assert.Equal("pl-1", doc.RootElement.GetProperty("playlistId").GetString());
        }

        Assert.True(res.Persisted);
        Assert.False(res.Existed);
        Assert.Equal("flac", res.Quality);
        Assert.Equal("local-99", res.Track.Id);
        Assert.True(res.Track.IsLossless);
        Assert.False(res.Track.IsExternal);
    }

    [Fact]
    public void AudioQualityFormatterDistinguishesFlacLosslessAndLossy()
    {
        var flac = TestFixtures.MakeTrack("t1", mime: "audio/flac; codecs=flac");
        var xFlac = TestFixtures.MakeTrack("t2", mime: "audio/x-flac");
        var wav = TestFixtures.MakeTrack("t3", mime: "audio/wav", bitrate: 1411, sampleRate: 44100);
        var mp3 = TestFixtures.MakeTrack("t4", mime: "audio/mpeg", bitrate: 320, sampleRate: 44100);
        var extLossyNoMeta = new ExternalTrackDto("1", "deezer", "Pop Song").ToTrackDto();
        var extFlac = new ExternalTrackDto("2", "deezer", "HiFi Song", IsLossless: true, QualityLabel: "FLAC").ToTrackDto();

        Assert.True(AudioQualityFormatter.IsFlacTrack(flac));
        Assert.True(AudioQualityFormatter.IsFlacTrack(xFlac));
        Assert.False(AudioQualityFormatter.IsFlacTrack(wav));
        Assert.True(AudioQualityFormatter.IsLosslessTrack(wav));
        Assert.False(AudioQualityFormatter.IsFlacTrack(mp3));
        Assert.False(AudioQualityFormatter.IsLosslessTrack(mp3));

        Assert.Equal(string.Empty, AudioQualityFormatter.FormatCompactBadge(extLossyNoMeta));
        Assert.Equal("FLAC", AudioQualityFormatter.FormatCompactBadge(extFlac));
        Assert.True(AudioQualityFormatter.IsFlacTrack(extFlac));
    }

    [Fact]
    public void SearchMirrorFiltersStrictlyToFlacWhenFlacOnlyEnabled()
    {
        var flac = TestFixtures.MakeTrack("t-flac", title: "Midnight Rain", mime: "audio/flac");
        var wav = TestFixtures.MakeTrack("t-wav", title: "Midnight Echo", mime: "audio/wav");
        var mp3 = TestFixtures.MakeTrack("t-mp3", title: "Midnight Drive", mime: "audio/mpeg", bitrate: 320);
        _cache.UpsertTracks([flac, wav, mp3]);

        var all = _cache.SearchMirror("Midnight", flacOnly: false);
        Assert.Equal(3, all.Tracks.Count);
        Assert.Equal("any", all.Meta?.Quality);

        var onlyFlac = _cache.SearchMirror("Midnight", flacOnly: true);
        var matched = Assert.Single(onlyFlac.Tracks);
        Assert.Equal("t-flac", matched.Id);
        Assert.Equal("flac", onlyFlac.Meta?.Quality);
        Assert.False(onlyFlac.Meta?.LosslessExternalAvailable);
    }

    [Fact]
    public void DiscoverCapabilitiesDeserializesLosslessAndLegacyPayloads()
    {
        var modern = JsonSerializer.Deserialize<DiscoverCapabilitiesDto>("""
            {
              "enabled": true,
              "providers": ["deezer", "itunes"],
              "canFullStream": true,
              "canPreviewStream": true,
              "canImport": true,
              "importerAvailable": true,
              "importRootConfigured": true,
              "autoPersistStreams": true,
              "flacOnlySearch": false,
              "losslessProviders": ["slskd"],
              "losslessExternalAvailable": true
            }
            """);
        Assert.NotNull(modern);
        Assert.True(modern.AutoPersistStreams);
        Assert.True(modern.LosslessExternalAvailable);
        Assert.Equal(["slskd"], modern.LosslessProviders);

        var legacy = JsonSerializer.Deserialize<DiscoverCapabilitiesDto>("""
            {
              "enabled": true,
              "providers": ["deezer"],
              "canFullStream": false,
              "canPreviewStream": true,
              "canImport": false,
              "importerAvailable": false,
              "importRootConfigured": false
            }
            """);
        Assert.NotNull(legacy);
        Assert.False(legacy.AutoPersistStreams);
        Assert.False(legacy.LosslessExternalAvailable);
        Assert.Null(legacy.LosslessProviders);
    }

    public void Dispose()
    {
        _cache.Dispose();
        if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true);
    }
}
