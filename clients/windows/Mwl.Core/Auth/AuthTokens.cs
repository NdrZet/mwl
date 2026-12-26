using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Mwl.Core.Models;

namespace Mwl.Core.Auth;

public sealed record StoredSession(
    string ServerUrl,
    string AccessToken,
    string RefreshToken,
    DateTimeOffset AccessExpiresAt,
    string Username,
    string Role);

public interface ITokenStore
{
    StoredSession? Load();
    void Save(StoredSession session);
    void Clear();
}

public sealed class InMemoryTokenStore : ITokenStore
{
    private StoredSession? _session;
    private readonly Lock _gate = new();

    public StoredSession? Load()
    {
        lock (_gate) return _session;
    }

    public void Save(StoredSession session)
    {
        lock (_gate) _session = session;
    }

    public void Clear()
    {
        lock (_gate) _session = null;
    }
}

public sealed class AuthTokenManager : IDisposable
{
    private static readonly TimeSpan RefreshSkew = TimeSpan.FromSeconds(30);
    private readonly ITokenStore _store;
    private readonly HttpClient _refreshClient;
    private readonly SemaphoreSlim _refreshLock = new(1, 1);
    private readonly Lock _lifecycleLock = new();
    private int _activeRefreshUsers;
    private bool _disposed;

    public event EventHandler? SessionExpired;

    public AuthTokenManager(ITokenStore store, HttpMessageHandler? backchannelHandler = null)
    {
        _store = store;
        _refreshClient = backchannelHandler is null
            ? new HttpClient { Timeout = TimeSpan.FromSeconds(15) }
            : new HttpClient(backchannelHandler, disposeHandler: false) { Timeout = TimeSpan.FromSeconds(15) };
    }

    public StoredSession? CurrentSession => _store.Load();

    public string? BaseUrl => _store.Load()?.ServerUrl;

    private long _sessionVersion;

    public void SaveTokens(string serverUrl, AuthTokensResponse response)
    {
        var normalizedUrl = NormalizeBaseUrl(serverUrl);
        var expiresAt = DateTimeOffset.UtcNow.AddSeconds(Math.Max(60, response.ExpiresIn));
        Interlocked.Increment(ref _sessionVersion);
        _store.Save(new StoredSession(
            normalizedUrl,
            response.AccessToken,
            response.RefreshToken,
            expiresAt,
            response.User.Username,
            response.User.Role));
    }

    public void Clear()
    {
        Interlocked.Increment(ref _sessionVersion);
        _store.Clear();
    }

    public async Task<string?> GetValidAccessTokenAsync(bool forceRefresh = false, CancellationToken ct = default)
    {
        lock (_lifecycleLock)
        {
            if (_disposed) return null;
        }

        var current = _store.Load();
        if (current is null) return null;

        if (!forceRefresh && current.AccessExpiresAt - RefreshSkew > DateTimeOffset.UtcNow)
        {
            return current.AccessToken;
        }

        if (!TryEnterRefresh()) return null;
        var lockAcquired = false;
        try
        {
            await _refreshLock.WaitAsync(ct).ConfigureAwait(false);
            lockAcquired = true;

            // Another caller may have already refreshed while waiting on the semaphore.
            var latest = _store.Load();
            if (latest is null) return null;

            if (!forceRefresh && latest.AccessExpiresAt - RefreshSkew > DateTimeOffset.UtcNow)
            {
                return latest.AccessToken;
            }
            if (forceRefresh && latest.AccessToken != current.AccessToken && latest.AccessExpiresAt - RefreshSkew > DateTimeOffset.UtcNow)
            {
                return latest.AccessToken;
            }

            var versionBeforeRefresh = Interlocked.Read(ref _sessionVersion);
            var endpoint = new Uri(new Uri(latest.ServerUrl), "api/v1/auth/refresh");
            // Never cancel the refresh exchange with caller ct so a rotated refresh token is not lost mid-flight.
            using var res = await _refreshClient.PostAsJsonAsync(
                endpoint,
                new { refreshToken = latest.RefreshToken },
                CancellationToken.None).ConfigureAwait(false);

            if (res.StatusCode == HttpStatusCode.Unauthorized)
            {
                if (Interlocked.Read(ref _sessionVersion) == versionBeforeRefresh)
                {
                    Clear();
                    SessionExpired?.Invoke(this, EventArgs.Empty);
                }
                return null;
            }

            if (!res.IsSuccessStatusCode)
            {
                return null;
            }

            var payload = await res.Content.ReadFromJsonAsync<AuthTokensResponse>(cancellationToken: CancellationToken.None).ConfigureAwait(false);
            if (payload is null) return null;

            // Avoid resurrecting a session if the user logged out or switched accounts mid-refresh.
            if (Interlocked.Read(ref _sessionVersion) != versionBeforeRefresh
                || _store.Load()?.RefreshToken != latest.RefreshToken)
            {
                return null;
            }

            SaveTokens(latest.ServerUrl, payload);
            return payload.AccessToken;
        }
        finally
        {
            if (lockAcquired)
            {
                _refreshLock.Release();
            }
            ExitRefresh();
        }
    }

    private bool TryEnterRefresh()
    {
        lock (_lifecycleLock)
        {
            if (_disposed) return false;
            _activeRefreshUsers++;
            return true;
        }
    }

    private void ExitRefresh()
    {
        var shouldDispose = false;
        lock (_lifecycleLock)
        {
            _activeRefreshUsers--;
            if (_disposed && _activeRefreshUsers == 0)
            {
                shouldDispose = true;
            }
        }
        if (shouldDispose)
        {
            _refreshClient.Dispose();
            _refreshLock.Dispose();
        }
    }

    public static string NormalizeBaseUrl(string url)
    {
        var trimmed = url.Trim().TrimEnd('/');
        return trimmed + "/";
    }

    public void Dispose()
    {
        var shouldDispose = false;
        lock (_lifecycleLock)
        {
            if (_disposed) return;
            _disposed = true;
            shouldDispose = _activeRefreshUsers == 0;
        }
        if (shouldDispose)
        {
            _refreshClient.Dispose();
            _refreshLock.Dispose();
        }
    }
}

public sealed class AuthDelegatingHandler : DelegatingHandler
{
    private const long MaxRetryBufferBytes = 1024L * 1024L;
    private readonly AuthTokenManager _tokens;

    public AuthDelegatingHandler(AuthTokenManager tokens, HttpMessageHandler innerHandler)
        : base(innerHandler)
    {
        _tokens = tokens;
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        var path = request.RequestUri?.AbsolutePath ?? string.Empty;
        var isPublicAuth = path.EndsWith("/api/v1/auth/login", StringComparison.OrdinalIgnoreCase)
            || path.EndsWith("/api/v1/auth/register", StringComparison.OrdinalIgnoreCase)
            || path.EndsWith("/api/v1/auth/refresh", StringComparison.OrdinalIgnoreCase)
            || string.Equals(path, "/health", StringComparison.OrdinalIgnoreCase)
            || path.StartsWith("/health/", StringComparison.OrdinalIgnoreCase);

        if (isPublicAuth)
        {
            return await base.SendAsync(request, ct).ConfigureAwait(false);
        }

        var token = await _tokens.GetValidAccessTokenAsync(forceRefresh: false, ct).ConfigureAwait(false);
        if (!string.IsNullOrEmpty(token))
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        var canRetryBody = request.Content is null || CanBufferForRetry(request.Content);
        if (request.Content is not null && canRetryBody)
        {
            await request.Content.LoadIntoBufferAsync(MaxRetryBufferBytes, ct).ConfigureAwait(false);
        }

        var response = await base.SendAsync(request, ct).ConfigureAwait(false);
        if (response.StatusCode != HttpStatusCode.Unauthorized || string.IsNullOrEmpty(token) || !canRetryBody)
        {
            return response;
        }

        var refreshed = await _tokens.GetValidAccessTokenAsync(forceRefresh: true, ct).ConfigureAwait(false);
        if (string.IsNullOrEmpty(refreshed))
        {
            return response;
        }

        response.Dispose();
        using var retry = await CloneRequestAsync(request, refreshed).ConfigureAwait(false);
        return await base.SendAsync(retry, ct).ConfigureAwait(false);
    }

    private static bool CanBufferForRetry(HttpContent content)
    {
        if (content is StreamContent or MultipartContent) return false;
        var length = content.Headers.ContentLength;
        return length is null || length <= MaxRetryBufferBytes;
    }

    private static async Task<HttpRequestMessage> CloneRequestAsync(HttpRequestMessage original, string bearerToken)
    {
        var clone = new HttpRequestMessage(original.Method, original.RequestUri)
        {
            Version = original.Version,
        };
        foreach (var header in original.Headers)
        {
            if (header.Key.Equals("Authorization", StringComparison.OrdinalIgnoreCase)) continue;
            clone.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }
        clone.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearerToken);

        if (original.Content is not null)
        {
            var bytes = await original.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
            var contentClone = new ByteArrayContent(bytes);
            foreach (var h in original.Content.Headers)
            {
                contentClone.Headers.TryAddWithoutValidation(h.Key, h.Value);
            }
            clone.Content = contentClone;
        }
        return clone;
    }
}
