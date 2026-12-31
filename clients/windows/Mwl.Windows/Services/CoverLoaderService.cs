using System.Collections.Concurrent;
using Microsoft.UI.Xaml.Media.Imaging;
using Mwl.Core.Api;
using Mwl.Core.Cache;

namespace Mwl.Windows.Services;

/// <summary>
/// Deduplicates and disk-caches album/track WebP covers and external artist images.
/// Uses a separate unauthenticated HttpClient for external URLs so MWL bearer tokens are never leaked.
/// </summary>
public sealed class CoverLoaderService : IDisposable
{
    private readonly MwlApiClient _api;
    private readonly OfflineCacheStore _cache;
    private readonly HttpClient _externalHttp;
    private readonly SemaphoreSlim _fetchLimiter = new(6, 6);
    private readonly ConcurrentDictionary<string, Task<string?>> _inFlight = new();
    private long _maxCoverCacheBytes = OfflineCacheStore.DefaultMaxCoverCacheBytes;

    public long MaxCoverCacheBytes
    {
        get => Interlocked.Read(ref _maxCoverCacheBytes);
        set => Interlocked.Exchange(ref _maxCoverCacheBytes, Math.Max(50L * 1024 * 1024, value));
    }

    public CoverLoaderService(MwlApiClient api, OfflineCacheStore cache)
    {
        _api = api;
        _cache = cache;
        _externalHttp = new HttpClient(new SocketsHttpHandler
        {
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            AllowAutoRedirect = true,
            MaxAutomaticRedirections = 5,
        })
        {
            Timeout = TimeSpan.FromSeconds(15),
        };
    }

    public Task<string?> GetCachedOrFetchTrackCoverPathAsync(
        string trackId,
        string? coverHash,
        string size = "thumb",
        CancellationToken ct = default)
    {
        if (string.IsNullOrEmpty(coverHash)) return Task.FromResult<string?>(null);
        return GetOrFetchPathAsync(
            coverHash,
            size,
            token => _api.GetTrackCoverBytesAsync(trackId, size, token),
            ct);
    }

    public Task<string?> GetCachedOrFetchAlbumCoverPathAsync(
        string albumId,
        string? coverHash,
        string size = "thumb",
        CancellationToken ct = default)
    {
        if (string.IsNullOrEmpty(coverHash)) return Task.FromResult<string?>(null);
        return GetOrFetchPathAsync(
            coverHash,
            size,
            token => _api.GetAlbumCoverBytesAsync(albumId, size, token),
            ct);
    }

    public Task<string?> GetCachedOrFetchArtistCoverPathAsync(
        string artistId,
        string? coverHash,
        string size = "thumb",
        CancellationToken ct = default)
    {
        if (string.IsNullOrEmpty(coverHash)) return Task.FromResult<string?>(null);
        return GetOrFetchPathAsync(
            coverHash,
            size,
            token => _api.GetArtistCoverBytesAsync(artistId, size, token),
            ct);
    }

    public Task<string?> GetCachedOrFetchArtistImagePathAsync(
        string artistId,
        string kind,
        string? imageUrl,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(artistId) || string.IsNullOrWhiteSpace(imageUrl))
        {
            return Task.FromResult<string?>(null);
        }

        Uri? uri;
        var useAuthClient = false;
        if (imageUrl.StartsWith("/", StringComparison.Ordinal))
        {
            if (!Uri.TryCreate(new Uri(_api.BaseUrl.TrimEnd('/') + "/"), imageUrl.TrimStart('/'), out uri))
            {
                return Task.FromResult<string?>(null);
            }
            useAuthClient = true;
        }
        else if (!Uri.TryCreate(imageUrl, UriKind.Absolute, out uri)
            || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            return Task.FromResult<string?>(null);
        }

        var urlStr = uri.ToString();
        var cached = _cache.GetCachedArtistImagePath(artistId, kind, urlStr);
        if (cached is not null) return Task.FromResult<string?>(cached);

        var key = $"artist:{artistId}:{kind}:{urlStr}";
        var task = _inFlight.GetOrAdd(key, _ => FetchAndPersistArtistImageAsync(key, artistId, kind, uri, useAuthClient));
        return ct.CanBeCanceled ? task.WaitAsync(ct) : task;
    }

    public static BitmapImage? CreateBitmapFromFile(string localPath, int decodePixelWidth = 0)
    {
        try
        {
            var bmp = new BitmapImage();
            if (decodePixelWidth > 0)
            {
                bmp.DecodePixelType = DecodePixelType.Logical;
                bmp.DecodePixelWidth = decodePixelWidth;
            }
            bmp.UriSource = new Uri(localPath);
            return bmp;
        }
        catch
        {
            return null;
        }
    }

    private Task<string?> GetOrFetchPathAsync(
        string coverHash,
        string size,
        Func<CancellationToken, Task<byte[]?>> fetcher,
        CancellationToken ct)
    {
        var safeSize = size == "full" ? "full" : "thumb";
        var cached = _cache.GetCachedCoverPath(coverHash, safeSize);
        if (cached is not null) return Task.FromResult<string?>(cached);

        var key = $"{coverHash}:{safeSize}";
        var task = _inFlight.GetOrAdd(key, _ => FetchAndPersistAsync(key, coverHash, safeSize, fetcher));
        return ct.CanBeCanceled ? task.WaitAsync(ct) : task;
    }

    private async Task<string?> FetchAndPersistAsync(
        string key,
        string coverHash,
        string safeSize,
        Func<CancellationToken, Task<byte[]?>> fetcher)
    {
        await _fetchLimiter.WaitAsync().ConfigureAwait(false);
        try
        {
            var existing = _cache.GetCachedCoverPath(coverHash, safeSize);
            if (existing is not null) return existing;

            var bytes = await fetcher(CancellationToken.None).ConfigureAwait(false);
            if (bytes is null || bytes.Length == 0) return null;
            return await _cache.SaveCoverBytesAsync(coverHash, safeSize, bytes, MaxCoverCacheBytes).ConfigureAwait(false);
        }
        catch
        {
            return null;
        }
        finally
        {
            _fetchLimiter.Release();
            _inFlight.TryRemove(key, out _);
        }
    }

    public Task<string?> GetCachedOrFetchExternalCoverPathAsync(
        string cacheKey,
        string? coverUrl,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(coverUrl)) return Task.FromResult<string?>(null);

        Uri? uri = null;
        bool isServerRelative = false;
        if (coverUrl.StartsWith("/", StringComparison.Ordinal))
        {
            if (Uri.TryCreate(new Uri(_api.BaseUrl.TrimEnd('/') + "/"), coverUrl.TrimStart('/'), out uri))
            {
                isServerRelative = true;
            }
        }
        else if (Uri.TryCreate(coverUrl, UriKind.Absolute, out uri)
            && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
        {
            // External absolute URL — never send MWL auth headers.
            isServerRelative = false;
        }
        else
        {
            return Task.FromResult<string?>(null);
        }

        if (uri is null) return Task.FromResult<string?>(null);
        var urlStr = uri.ToString();
        var cached = _cache.GetCachedArtistImagePath(cacheKey, "ext", urlStr);
        if (cached is not null) return Task.FromResult<string?>(cached);

        var key = $"ext:{cacheKey}:{urlStr}";
        var task = _inFlight.GetOrAdd(key, _ => FetchAndPersistArtistImageAsync(key, cacheKey, "ext", uri, useAuthClient: isServerRelative));
        return ct.CanBeCanceled ? task.WaitAsync(ct) : task;
    }

    private async Task<string?> FetchAndPersistArtistImageAsync(
        string key,
        string artistId,
        string kind,
        Uri uri,
        bool useAuthClient = false)
    {
        await _fetchLimiter.WaitAsync().ConfigureAwait(false);
        try
        {
            var existing = _cache.GetCachedArtistImagePath(artistId, kind, uri.ToString());
            if (existing is not null) return existing;

            var client = useAuthClient ? _api.HttpClient : _externalHttp;
            using var res = await client.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode) return null;

            var mediaType = res.Content.Headers.ContentType?.MediaType?.ToLowerInvariant() ?? string.Empty;
            var ext = mediaType switch
            {
                "image/png" => ".png",
                "image/webp" => ".webp",
                "image/jpeg" or "image/jpg" => ".jpg",
                _ => string.Empty,
            };
            if (ext.Length == 0) return null;

            const int MaxImageBytes = 8 * 1024 * 1024;
            if (res.Content.Headers.ContentLength is > MaxImageBytes) return null;

            await using var stream = await res.Content.ReadAsStreamAsync().ConfigureAwait(false);
            using var ms = new MemoryStream();
            var buffer = new byte[32768];
            while (true)
            {
                var read = await stream.ReadAsync(buffer).ConfigureAwait(false);
                if (read <= 0) break;
                if (ms.Length + read > MaxImageBytes) return null;
                ms.Write(buffer, 0, read);
            }
            if (ms.Length == 0) return null;

            return await _cache.SaveArtistImageBytesAsync(artistId, kind, uri.ToString(), ms.ToArray(), ext, MaxCoverCacheBytes).ConfigureAwait(false);
        }
        catch
        {
            return null;
        }
        finally
        {
            _fetchLimiter.Release();
            _inFlight.TryRemove(key, out _);
        }
    }

    public void Dispose()
    {
        _externalHttp.Dispose();
        _fetchLimiter.Dispose();
    }
}
