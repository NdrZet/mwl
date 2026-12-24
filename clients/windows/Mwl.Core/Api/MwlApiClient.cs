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
        var handler = new AuthDelegatingHandler(tokens, innerHandler ?? new SocketsHttpHandler());
        _http = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromSeconds(30),
        };
    }

    public string BaseUrl
    {
        get => _baseUrl;
        set => _baseUrl = AuthTokenManager.NormalizeBaseUrl(value);
    }

    public HttpClient HttpClient => _http;

    public Uri BuildUri(string relativePath) => new(new Uri(_baseUrl), relativePath.TrimStart('/'));

    public async Task<AuthTokensResponse> LoginAsync(
        string username,
        string password,
        string deviceName,
        CancellationToken ct = default)
    {
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/auth/login"),
            new { username, password, deviceName, platform = "desktop" },
            ct).ConfigureAwait(false);
        var tokens = await ReadJsonOrThrowAsync<AuthTokensResponse>(res, ct).ConfigureAwait(false);
        _tokens.SaveTokens(_baseUrl, tokens);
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
        using var res = await _http.PostAsJsonAsync(
            BuildUri("api/v1/auth/register"),
            new { inviteCode, username, email, password, deviceName, platform = "desktop" },
            ct).ConfigureAwait(false);
        var tokens = await ReadJsonOrThrowAsync<AuthTokensResponse>(res, ct).ConfigureAwait(false);
        _tokens.SaveTokens(_baseUrl, tokens);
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
        return await ReadJsonOrThrowAsync<AlbumDetailDto>(res, ct).ConfigureAwait(false);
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
        return await ReadJsonOrThrowAsync<ArtistDetailDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<ArtistInfoDto> GetArtistInfoAsync(string artistId, CancellationToken ct = default)
    {
        using var res = await _http.GetAsync(BuildUri($"api/v1/artists/{Uri.EscapeDataString(artistId)}/info"), ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<ArtistInfoDto>(res, ct).ConfigureAwait(false);
    }

    public async Task<SearchResponseDto> SearchAsync(string query, int limit = 20, CancellationToken ct = default)
    {
        var url = BuildUri($"api/v1/search?q={Uri.EscapeDataString(query)}&limit={Math.Clamp(limit, 1, 50)}");
        using var res = await _http.GetAsync(url, ct).ConfigureAwait(false);
        return await ReadJsonOrThrowAsync<SearchResponseDto>(res, ct).ConfigureAwait(false);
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

    public Uri GetStreamUri(string trackId) => BuildUri($"api/v1/tracks/{Uri.EscapeDataString(trackId)}/stream");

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
