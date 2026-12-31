using System.Net.Http.Json;
using System.Text.Json;
using Mwl.Core.Auth;
using Mwl.Core.Models;

namespace Mwl.Core.Api;

public sealed class MwlApiClient : IDisposable
{
    private readonly AuthTokenManager _tokens;
    private readonly HttpClient _http;
    private string _baseUrl;

    public MwlApiClient(string baseUrl, AuthTokenManager tokens, HttpMessageHandler? innerHandler = null)
    {
        _baseUrl = AuthTokenManager.NormalizeBaseUrl(baseUrl);
        _tokens = tokens;
        var transport = innerHandler ?? new SocketsHttpHandler
        {
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        };
        var handler = new AuthDelegatingHandler(tokens, transport);
        _http = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromSeconds(90),
        };
    }

    public string BaseUrl
    {
        get => Volatile.Read(ref _baseUrl);
        set => Volatile.Write(ref _baseUrl, AuthTokenManager.NormalizeBaseUrl(value));
    }

    public HttpClient HttpClient => _http;

    public Uri BuildUri(string relativePath) => new(new Uri(Volatile.Read(ref _baseUrl)), relativePath.TrimStart('/'));

    public async Task<AuthTokensResponse> LoginAsync(
        string username,
        string password,
        string deviceName,
        CancellationToken ct = default)
    {
        var baseUrl = BaseUrl;
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/auth/login"),
            new { username, password, deviceName, platform = "desktop" },
            ct).ConfigureAwait(false);
        var tokens = await ReadJsonOrThrowAsync<AuthTokensResponse>(res, ct).ConfigureAwait(false);
        _tokens.SaveTokens(baseUrl, tokens);
        return tokens;
    }

    public async Task<AuthTokensResponse> RegisterWithInviteAsync(
        string inviteCode,
        string username,
        string password,
        string deviceName,
        string? email = null,
        CancellationToken ct = default)
    {
        var baseUrl = BaseUrl;
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/auth/register"),
            new { inviteCode, username, email, password, deviceName, platform = "desktop" },
            ct).ConfigureAwait(false);
        var tokens = await ReadJsonOrThrowAsync<AuthTokensResponse>(res, ct).ConfigureAwait(false);
        _tokens.SaveTokens(baseUrl, tokens);
        return tokens;
    }

    public async Task LogoutAsync(CancellationToken ct = default)
    {
        try
        {
            using var res = await _http.PostAsync(BuildUri("api/v1/auth/logout"), content: null, ct).ConfigureAwait(false);
        }
        finally
        {
            _tokens.Clear();
        }
    }

    public async Task<UserDto> GetMeAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/auth/me"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<UserDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<SessionDto>> GetSessionsAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/auth/sessions"), ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<ItemsResponse<SessionDto>>(res, ct).ConfigureAwait(false);
        return payload.Items;
    }

    public async Task RevokeSessionAsync(string sessionId, CancellationToken ct = default)
    {
        using var res = await _http.DeleteAsync(BuildUri($"api/v1/auth/sessions/{Uri.EscapeDataString(sessionId)}"), ct).ConfigureAwait(false);
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
    }

    public async Task<PagedResponse<TrackDto>> GetTracksAsync(
        int limit = 50,
        string? cursor = null,
        string sort = "title",
        string? artistId = null,
        string? albumId = null,
        bool likedOnly = false,
        CancellationToken ct = default)
    {
        var query = new List<string>
        {
            $"limit={Math.Clamp(limit, 1, 200)}",
            $"sort={Uri.EscapeDataString(sort)}",
            $"likedOnly={(likedOnly ? "true" : "false")}",
        };
        if (!string.IsNullOrEmpty(cursor)) query.Add($"cursor={Uri.EscapeDataString(cursor)}");
        if (!string.IsNullOrEmpty(artistId)) query.Add($"artistId={Uri.EscapeDataString(artistId)}");
        if (!string.IsNullOrEmpty(albumId)) query.Add($"albumId={Uri.EscapeDataString(albumId)}");

        using var res = await _http.GetAsync(BuildUri($"api/v1/tracks?{string.Join('&', query)}"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<PagedResponse<TrackDto>>(res, ct).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<TrackDto>> GetAllTracksAsync(
        string sort = "title",
        string? artistId = null,
        string? albumId = null,
        bool likedOnly = false,
        CancellationToken ct = default)
    {
        var all = new List<TrackDto>();
        string? cursor = null;
        do
        {
            var page = await GetTracksAsync(200, cursor, sort, artistId, albumId, likedOnly, ct).ConfigureAwait(false);
            all.AddRange(page.Items);
            cursor = string.IsNullOrEmpty(page.NextCursor) || page.Items.Count == 0 ? null : page.NextCursor;
        }
        while (cursor is not null);
        return all;
    }

    public async Task<PagedResponse<AlbumDto>> GetAlbumsAsync(
        int limit = 50,
        string? cursor = null,
        CancellationToken ct = default,
        string? sort = null,
        string? artistId = null)
    {
        var query = new List<string> { $"limit={Math.Clamp(limit, 1, 200)}" };
        if (!string.IsNullOrEmpty(cursor)) query.Add($"cursor={Uri.EscapeDataString(cursor)}");
        if (!string.IsNullOrEmpty(sort)) query.Add($"sort={Uri.EscapeDataString(sort)}");
        if (!string.IsNullOrEmpty(artistId)) query.Add($"artistId={Uri.EscapeDataString(artistId)}");
        using var res = await _http.GetAsync(BuildUri($"api/v1/albums?{string.Join('&', query)}"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<PagedResponse<AlbumDto>>(res, ct).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<AlbumDto>> GetAllAlbumsAsync(CancellationToken ct = default)
    {
        var all = new List<AlbumDto>();
        string? cursor = null;
        do
        {
            var page = await GetAlbumsAsync(200, cursor, ct).ConfigureAwait(false);
            all.AddRange(page.Items);
            cursor = string.IsNullOrEmpty(page.NextCursor) || page.Items.Count == 0 ? null : page.NextCursor;
        }
        while (cursor is not null);
        return all;
    }

    public async Task<AlbumDetailDto> GetAlbumAsync(string albumId, CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri($"api/v1/albums/{Uri.EscapeDataString(albumId)}"), ct).ConfigureAwait(false);
        var dto = await ReadJsonOrThrowAsync<AlbumDetailDto>(res, ct).ConfigureAwait(false);
        return dto with
        {
            Tracks = (dto.Tracks ?? []).Select(t => t.Normalize()).ToList(),
        };
    }

    public async Task<PagedResponse<ArtistDto>> GetArtistsAsync(int limit = 50, string? cursor = null, CancellationToken ct = default)
    {
        var path = cursor is null
            ? $"api/v1/artists?limit={Math.Clamp(limit, 1, 200)}"
            : $"api/v1/artists?limit={Math.Clamp(limit, 1, 200)}&cursor={Uri.EscapeDataString(cursor)}";
        using var res = await _http.GetAsync(BuildUri(path), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<PagedResponse<ArtistDto>>(res, ct).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<ArtistDto>> GetAllArtistsAsync(CancellationToken ct = default)
    {
        var all = new List<ArtistDto>();
        string? cursor = null;
        do
        {
            var page = await GetArtistsAsync(200, cursor, ct).ConfigureAwait(false);
            all.AddRange(page.Items);
            cursor = string.IsNullOrEmpty(page.NextCursor) || page.Items.Count == 0 ? null : page.NextCursor;
        }
        while (cursor is not null);
        return all;
    }

    public async Task<ArtistDetailDto> GetArtistAsync(string artistId, CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri($"api/v1/artists/{Uri.EscapeDataString(artistId)}"), ct).ConfigureAwait(false);
        var dto = await ReadJsonOrThrowAsync<ArtistDetailDto>(res, ct).ConfigureAwait(false);
        return dto with
        {
            Albums = dto.Albums ?? [],
            Tracks = (dto.Tracks ?? []).Select(t => t.Normalize()).ToList(),
        };
    }

    public async Task<ArtistInfoDto> GetArtistInfoAsync(string artistId, CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri($"api/v1/artists/{Uri.EscapeDataString(artistId)}/info"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<ArtistInfoDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<SearchResponseDto> SearchAsync(
        string query,
        int limit = 20,
        CancellationToken ct = default,
        bool includeExternal = true,
        string? quality = null)
    {
        var queryParams = new List<string>
        {
            $"q={Uri.EscapeDataString(query)}",
            $"limit={Math.Clamp(limit, 1, 50)}",
            $"includeExternal={(includeExternal ? "true" : "false")}",
        };
        if (!string.IsNullOrWhiteSpace(quality))
        {
            var normalized = quality.Trim().ToLowerInvariant();
            if (normalized is "flac" or "any")
            {
                queryParams.Add($"quality={Uri.EscapeDataString(normalized)}");
            }
        }
        var url = BuildUri($"api/v1/search?{string.Join('&', queryParams)}");
        using var res = await _http.GetAsync(url, ct).ConfigureAwait(false);
        var dto = await ReadJsonOrThrowAsync<SearchResponseDto>(res, ct).ConfigureAwait(false);
        return dto with
        {
            Tracks = (dto.Tracks ?? []).Select(t => t.Normalize()).ToList(),
            Albums = dto.Albums ?? [],
            Artists = dto.Artists ?? [],
        };
    }

    public async Task<ResolveExternalResponseDto> ResolveExternalTrackAsync(
        ResolveExternalRequestDto request,
        CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/tracks/resolve-external"),
            request,
            ct).ConfigureAwait(false);
        var dto = await ReadJsonOrThrowAsync<ResolveExternalResponseDto>(res, ct).ConfigureAwait(false);
        return dto with
        {
            Track = dto.Track.Normalize(),
        };
    }

    public async Task<SyncResponseDto> SyncAsync(string? sinceIso = null, CancellationToken ct = default)
    {
        var path = sinceIso is null
            ? "api/v1/sync"
            : $"api/v1/sync?since={Uri.EscapeDataString(sinceIso)}";
        using var res = await _http.GetAsync(BuildUri(path), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<SyncResponseDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<LyricsResponseDto> GetLyricsAsync(string trackId, CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri($"api/v1/tracks/{Uri.EscapeDataString(trackId)}/lyrics"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<LyricsResponseDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<string> TranslateAsync(string text, string targetLang = "ru", CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/translate"),
            new { text, targetLang },
            ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<TranslateResponseDto>(res, ct).ConfigureAwait(false);
        return payload.TranslatedText;
    }

    public async Task<string> RomanizeAsync(string text, CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/romanize"),
            new { text },
            ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<RomanizeResponseDto>(res, ct).ConfigureAwait(false);
        return payload.RomanizedText;
    }

    public async Task<byte[]?> GetTrackCoverBytesAsync(string trackId, string size = "thumb", CancellationToken ct = default)
    {
        var safeSize = size == "full" ? "full" : "thumb";
        using var res = await _http.GetAsync(BuildUri($"api/v1/tracks/{Uri.EscapeDataString(trackId)}/cover?size={safeSize}"), ct).ConfigureAwait(false);
        if (res.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
        return await res.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
    }

    public async Task<byte[]?> GetAlbumCoverBytesAsync(string albumId, string size = "thumb", CancellationToken ct = default)
    {
        var safeSize = size == "full" ? "full" : "thumb";
        using var res = await _http.GetAsync(BuildUri($"api/v1/albums/{Uri.EscapeDataString(albumId)}/cover?size={safeSize}"), ct).ConfigureAwait(false);
        if (res.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
        return await res.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
    }

    public async Task<byte[]?> GetArtistCoverBytesAsync(string artistId, string size = "thumb", CancellationToken ct = default)
    {
        var safeSize = size == "full" ? "full" : "thumb";
        using var res = await _http.GetAsync(BuildUri($"api/v1/artists/{Uri.EscapeDataString(artistId)}/cover?size={safeSize}"), ct).ConfigureAwait(false);
        if (res.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
        return await res.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
    }

    public async Task SetLikeAsync(string trackId, bool liked, CancellationToken ct = default)
    {
        var uri = BuildUri($"api/v1/me/likes/{Uri.EscapeDataString(trackId)}");
        using var res = liked
            ? await _http.PutAsync(uri, content: null, ct).ConfigureAwait(false)
            : await _http.DeleteAsync(uri, ct).ConfigureAwait(false);
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<PlaylistDto>> GetPlaylistsAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/me/playlists"), ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<ItemsResponse<PlaylistDto>>(res, ct).ConfigureAwait(false);
        return payload.Items;
    }

    public async Task<PlaylistDto> CreatePlaylistAsync(string name, string description = "", CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/me/playlists"),
            new { name, description },
            ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<PlaylistDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<PlaylistDetailDto> GetPlaylistAsync(string playlistId, CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri($"api/v1/me/playlists/{Uri.EscapeDataString(playlistId)}"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<PlaylistDetailDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<PlaylistDto> UpdatePlaylistAsync(
        string playlistId,
        string? name = null,
        string? description = null,
        CancellationToken ct = default)
    {
        var payload = new Dictionary<string, string>();
        if (name is not null) payload["name"] = name;
        if (description is not null) payload["description"] = description;
        using var res = await _http.PatchAsJsonAsync(
            BuildUri($"api/v1/me/playlists/{Uri.EscapeDataString(playlistId)}"),
            payload,
            ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<PlaylistDto>(res, ct).ConfigureAwait(false);
    }

    public async Task DeletePlaylistAsync(string playlistId, CancellationToken ct = default)
    {
        using var res = await _http.DeleteAsync(BuildUri($"api/v1/me/playlists/{Uri.EscapeDataString(playlistId)}"), ct).ConfigureAwait(false);
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
    }

    public async Task<PlaylistTracksUpdatedDto> ReplacePlaylistTracksAsync(
        string playlistId,
        IReadOnlyList<string> trackIds,
        CancellationToken ct = default)
    {
        using var res = await _http.PutAsJsonAsync(
            BuildUri($"api/v1/me/playlists/{Uri.EscapeDataString(playlistId)}/tracks"),
            new { trackIds },
            ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<PlaylistTracksUpdatedDto>(res, ct).ConfigureAwait(false);
    }

    public async Task RecordPlayAsync(
        string trackId,
        double listenedSec,
        CancellationToken ct = default,
        DateTimeOffset? playedAt = null)
    {
        if (!double.IsFinite(listenedSec) || listenedSec <= 0) return;
        object body = playedAt.HasValue
            ? new { trackId, listenedSec, playedAt = playedAt.Value.ToUniversalTime().ToString("O") }
            : new { trackId, listenedSec };
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/me/plays"),
            body,
            ct).ConfigureAwait(false);
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
    }

    public async Task ReportPlayEventAsync(
        string trackId,
        double? listenedSec = null,
        double? durationPlayedSec = null,
        bool? completed = null,
        bool? skipped = null,
        string? sourceContext = null,
        DateTimeOffset? playedAt = null,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(trackId)) return;

        var safeListened = listenedSec.HasValue && double.IsFinite(listenedSec.Value) && listenedSec.Value > 0
            ? listenedSec
            : null;
        var safeDurationPlayed = durationPlayedSec.HasValue && double.IsFinite(durationPlayedSec.Value) && durationPlayedSec.Value > 0
            ? durationPlayedSec
            : null;

        if (safeListened is null && safeDurationPlayed is null && completed != true && skipped != true)
        {
            return;
        }

        if (playedAt.HasValue && playedAt.Value.ToUniversalTime() > DateTimeOffset.UtcNow.AddMinutes(5))
        {
            playedAt = DateTimeOffset.UtcNow;
        }

        var payload = new Dictionary<string, object> { ["trackId"] = trackId };
        if (safeListened.HasValue) payload["listenedSec"] = safeListened.Value;
        if (safeDurationPlayed.HasValue) payload["durationPlayedSec"] = safeDurationPlayed.Value;
        if (completed.HasValue) payload["completed"] = completed.Value;
        if (skipped.HasValue) payload["skipped"] = skipped.Value;
        if (!string.IsNullOrWhiteSpace(sourceContext)) payload["sourceContext"] = sourceContext;
        if (playedAt.HasValue) payload["playedAt"] = playedAt.Value.ToUniversalTime().ToString("O");

        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/user/play-events"),
            payload,
            ct).ConfigureAwait(false);
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
    }

    public async Task<HomeRecommendationsDto> GetHomeRecommendationsAsync(
        bool includeExternal = true,
        CancellationToken ct = default)
    {
        var path = $"api/v1/recommendations/home?includeExternal={(includeExternal ? "true" : "false")}";
        using var res = await _http.GetAsync(BuildUri(path), ct).ConfigureAwait(false);
        var dto = await ReadJsonOrThrowAsync<HomeRecommendationsDto>(res, ct).ConfigureAwait(false);
        return dto with
        {
            QuickPicks = (dto.QuickPicks ?? []).Select(t => t.Normalize()).ToList(),
            RecentlyPlayed = (dto.RecentlyPlayed ?? []).Select(t => t.Normalize()).ToList(),
            RecommendedTracks = (dto.RecommendedTracks ?? []).Select(t => t.Normalize()).ToList(),
            MadeForYou = (dto.MadeForYou ?? []).Select(m => m with
            {
                Tracks = (m.Tracks ?? []).Select(t => t.Normalize()).ToList(),
            }).ToList(),
            BecauseYouListenedTo = dto.BecauseYouListenedTo is null
                ? null
                : dto.BecauseYouListenedTo with
                {
                    SeedTrack = dto.BecauseYouListenedTo.SeedTrack?.Normalize(),
                    Tracks = (dto.BecauseYouListenedTo.Tracks ?? []).Select(t => t.Normalize()).ToList(),
                },
            TopArtists = dto.TopArtists ?? [],
            DiscoverOnline = dto.DiscoverOnline ?? [],
        };
    }

    public async Task<RadioResponseDto> GetRadioAsync(
        string? trackId = null,
        string? artistId = null,
        int limit = 25,
        bool includeExternal = true,
        CancellationToken ct = default)
    {
        var query = new List<string>
        {
            $"limit={Math.Clamp(limit, 1, 100)}",
            $"includeExternal={(includeExternal ? "true" : "false")}",
        };
        if (!string.IsNullOrWhiteSpace(trackId)) query.Add($"trackId={Uri.EscapeDataString(trackId)}");
        if (!string.IsNullOrWhiteSpace(artistId)) query.Add($"artistId={Uri.EscapeDataString(artistId)}");

        using var res = await _http.GetAsync(BuildUri($"api/v1/recommendations/radio?{string.Join('&', query)}"), ct).ConfigureAwait(false);
        var dto = await ReadJsonOrThrowAsync<RadioResponseDto>(res, ct).ConfigureAwait(false);
        return dto with
        {
            Tracks = (dto.Tracks ?? []).Select(t => t.Normalize()).ToList(),
        };
    }

    public async Task<SimilarArtistsResponseDto> GetSimilarArtistsAsync(string artistId, CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(
            BuildUri($"api/v1/recommendations/similar-artists/{Uri.EscapeDataString(artistId)}"),
            ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<SimilarArtistsResponseDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<DiscoverCapabilitiesDto> GetDiscoverCapabilitiesAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/discover/capabilities"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<DiscoverCapabilitiesDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<DiscoverSearchResponseDto> SearchDiscoverAsync(
        string query,
        string type = "all",
        int limit = 20,
        CancellationToken ct = default)
    {
        var safeType = string.IsNullOrWhiteSpace(type) ? "all" : type.Trim().ToLowerInvariant();
        var path = $"api/v1/discover/search?q={Uri.EscapeDataString(query)}&type={Uri.EscapeDataString(safeType)}&limit={Math.Clamp(limit, 1, 50)}";
        using var res = await _http.GetAsync(BuildUri(path), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<DiscoverSearchResponseDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<DiscoverTrendingResponseDto> GetDiscoverTrendingAsync(int limit = 20, CancellationToken ct = default)
    {
        var path = $"api/v1/discover/trending?limit={Math.Clamp(limit, 1, 50)}";
        using var res = await _http.GetAsync(BuildUri(path), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<DiscoverTrendingResponseDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<DiscoverRelatedResponseDto> GetDiscoverRelatedAsync(
        string? artist = null,
        string? track = null,
        int limit = 20,
        CancellationToken ct = default)
    {
        var query = new List<string> { $"limit={Math.Clamp(limit, 1, 50)}" };
        if (!string.IsNullOrWhiteSpace(artist)) query.Add($"artist={Uri.EscapeDataString(artist)}");
        if (!string.IsNullOrWhiteSpace(track)) query.Add($"track={Uri.EscapeDataString(track)}");

        using var res = await _http.GetAsync(BuildUri($"api/v1/discover/related?{string.Join('&', query)}"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<DiscoverRelatedResponseDto>(res, ct).ConfigureAwait(false);
    }

    public Uri BuildDiscoverStreamUrl(string provider, string externalId) =>
        BuildUri($"api/v1/discover/stream/{Uri.EscapeDataString(provider)}/{Uri.EscapeDataString(externalId)}");

    public Uri BuildDiscoverCoverUrl(string externalUrl) =>
        BuildUri($"api/v1/discover/cover?url={Uri.EscapeDataString(externalUrl)}");

    public Task<ImportJobDto> ImportExternalTrackAsync(
        ExternalTrackDto track,
        bool allowPreviewFallback = false,
        CancellationToken ct = default) =>
        ImportExternalTrackAsync(
            new ImportTrackRequestDto(
                track.Provider,
                track.ExternalId,
                track.Title,
                !string.IsNullOrWhiteSpace(track.ArtistName) ? track.ArtistName : (track.Artist ?? string.Empty),
                !string.IsNullOrWhiteSpace(track.AlbumTitle) ? track.AlbumTitle : track.Album,
                track.CoverUrl,
                allowPreviewFallback),
            ct);

    public async Task<ImportJobDto> ImportExternalTrackAsync(
        string provider,
        string externalId,
        string title,
        string artist,
        string? album = null,
        string? coverUrl = null,
        bool allowPreviewFallback = false,
        CancellationToken ct = default) =>
        await ImportExternalTrackAsync(
            new ImportTrackRequestDto(provider, externalId, title, artist, album, coverUrl, allowPreviewFallback),
            ct).ConfigureAwait(false);

    public async Task<ImportJobDto> ImportExternalTrackAsync(
        ImportTrackRequestDto request,
        CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync(BuildUri("api/v1/discover/import"), request, ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<ImportJobResponseDto>(res, ct).ConfigureAwait(false);
        return payload.Job;
    }

    public async Task<IReadOnlyList<ImportJobDto>> GetImportJobsAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/discover/jobs"), ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<ImportJobsResponseDto>(res, ct).ConfigureAwait(false);
        return payload.Jobs;
    }

    public async Task DeleteImportJobAsync(string jobId, CancellationToken ct = default)
    {
        using var res = await _http.DeleteAsync(BuildUri($"api/v1/discover/jobs/{Uri.EscapeDataString(jobId)}"), ct).ConfigureAwait(false);
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
    }

    public async Task<StatsResponseDto> GetStatsAsync(string range = "30d", CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri($"api/v1/me/stats?range={Uri.EscapeDataString(range)}"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<StatsResponseDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<InviteDto>> GetInvitesAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/admin/invites"), ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<ItemsResponse<InviteDto>>(res, ct).ConfigureAwait(false);
        return payload.Items;
    }

    public async Task<CreatedInviteDto> CreateInviteAsync(string? emailHint = null, int ttlHours = 72, CancellationToken ct = default)
    {
        object body = string.IsNullOrWhiteSpace(emailHint)
            ? new { ttlHours = Math.Clamp(ttlHours, 1, 720) }
            : new { emailHint = emailHint.Trim(), ttlHours = Math.Clamp(ttlHours, 1, 720) };
        using var res = await _http.PostAsJsonAsync(BuildUri("api/v1/admin/invites"), body, ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<CreatedInviteDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<UserDto>> GetAdminUsersAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/admin/users"), ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<ItemsResponse<UserDto>>(res, ct).ConfigureAwait(false);
        return payload.Items;
    }

    public async Task<UserDto> SetUserActiveAsync(string userId, bool isActive, CancellationToken ct = default)
    {
        using var res = await _http.PatchAsJsonAsync(
            BuildUri($"api/v1/admin/users/{Uri.EscapeDataString(userId)}"),
            new { isActive },
            ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<UserDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<LibraryRootDto>> GetLibraryRootsAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/admin/roots"), ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<ItemsResponse<LibraryRootDto>>(res, ct).ConfigureAwait(false);
        return payload.Items;
    }

    public async Task<LibraryRootDto> CreateLibraryRootAsync(string label, string path, CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/admin/roots"),
            new { label, path },
            ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<LibraryRootDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<IReadOnlyList<ScanJobDto>> GetScanJobsAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/admin/scan"), ct).ConfigureAwait(false);
        var payload = await ReadJsonOrThrowAsync<ItemsResponse<ScanJobDto>>(res, ct).ConfigureAwait(false);
        return payload.Items;
    }

    public async Task<ScanJobDto> StartScanAsync(string? rootId = null, bool forceRescan = false, CancellationToken ct = default)
    {
        object body = string.IsNullOrEmpty(rootId)
            ? new { forceRescan }
            : new { rootId, forceRescan };
        using var res = await _http.PostAsJsonAsync(BuildUri("api/v1/admin/scan"), body, ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<ScanJobDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<ScanJobDto> GetScanJobAsync(string jobId, CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri($"api/v1/admin/scan/{Uri.EscapeDataString(jobId)}"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<ScanJobDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<ScanJobDto> CancelScanAsync(string jobId, CancellationToken ct = default)
    {
        using var res = await _http.PostAsync(BuildUri($"api/v1/admin/scan/{Uri.EscapeDataString(jobId)}/cancel"), content: null, ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<ScanJobDto>(res, ct).ConfigureAwait(false);
    }

    public async Task DeleteInviteAsync(string inviteId, CancellationToken ct = default)
    {
        using var res = await _http.DeleteAsync(BuildUri($"api/v1/admin/invites/{Uri.EscapeDataString(inviteId)}"), ct).ConfigureAwait(false);
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
    }

    public async Task<AdminOverviewDto> GetAdminOverviewAsync(CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri("api/v1/admin/overview"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<AdminOverviewDto>(res, ct).ConfigureAwait(false);
    }

    public Uri GetStreamUri(string trackId) => BuildUri($"api/v1/tracks/{Uri.EscapeDataString(trackId)}/stream");

    public Uri ResolveTrackStreamUri(TrackDto track)
    {
        if (!string.IsNullOrWhiteSpace(track.StreamUrl))
        {
            var trimmed = track.StreamUrl.Trim();
            if (Uri.TryCreate(trimmed, UriKind.Absolute, out var abs))
            {
                var baseUri = new Uri(BaseUrl);
                var sameOrigin = string.Equals(abs.Scheme, baseUri.Scheme, StringComparison.OrdinalIgnoreCase)
                    && string.Equals(abs.Host, baseUri.Host, StringComparison.OrdinalIgnoreCase)
                    && abs.Port == baseUri.Port;
                if (sameOrigin)
                {
                    return abs;
                }
            }
            else
            {
                return BuildUri(trimmed);
            }
        }

        if (track.IsExternal && !string.IsNullOrWhiteSpace(track.Provider) && !string.IsNullOrWhiteSpace(track.ExternalId))
        {
            return BuildDiscoverStreamUrl(track.Provider, track.ExternalId);
        }

        return GetStreamUri(track.Id);
    }

    private static async Task<T> ReadJsonOrThrowAsync<T>(HttpResponseMessage res, CancellationToken ct)
    {
        await EnsureSuccessOrThrowAsync(res, ct).ConfigureAwait(false);
        var value = await res.Content.ReadFromJsonAsync<T>(cancellationToken: ct).ConfigureAwait(false);
        if (value is null)
        {
            throw new MwlApiException((int)res.StatusCode, "EMPTY_RESPONSE", "Server returned an empty response body.");
        }
        return value;
    }

    private static async Task EnsureSuccessOrThrowAsync(HttpResponseMessage res, CancellationToken ct)
    {
        if (res.IsSuccessStatusCode) return;

        string code = "HTTP_ERROR";
        string message = $"Request failed with status {(int)res.StatusCode}";
        try
        {
            var body = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            if (!string.IsNullOrWhiteSpace(body))
            {
                var env = JsonSerializer.Deserialize<ApiErrorEnvelope>(body);
                if (env?.Error is not null)
                {
                    code = env.Error.Code;
                    message = env.Error.Message;
                }
            }
        }
        catch
        {
            // Keep default HTTP status message when response body is not JSON.
        }

        throw new MwlApiException((int)res.StatusCode, code, message);
    }

    public void Dispose() => _http.Dispose();
}
