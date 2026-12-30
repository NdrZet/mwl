using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Mwl.Core.Api;
using Mwl.Core.Cache;
using Mwl.Core.Models;

namespace Mwl.Core.Streaming;

public sealed class StalePinnedTrackEventArgs : EventArgs
{
    public TrackDto Track { get; }
    public string CachedEtag { get; }
    public string ExpectedEtag { get; }

    public StalePinnedTrackEventArgs(TrackDto track, string cachedEtag, string expectedEtag)
    {
        Track = track;
        CachedEtag = cachedEtag;
        ExpectedEtag = expectedEtag;
    }
}

public sealed class LoopbackStreamProxy : IDisposable
{
    /// <summary>
    /// Technical lower bound for the auto-cache size limit enforced by the loopback proxy (100 MB).
    /// UI settings stores may enforce a higher user-facing floor.
    /// </summary>
    public const long MinAutoCacheBytes = 100L * 1024 * 1024;
    private static readonly TimeSpan StaleSignalCooldown = TimeSpan.FromSeconds(30);

    private readonly MwlApiClient _api;
    private readonly OfflineCacheStore _cache;
    private readonly string _secret;
    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();
    private readonly ConcurrentDictionary<string, TrackDto> _tracks = new();
    private readonly ConcurrentDictionary<string, DateTimeOffset> _lastStaleSignalUtc = new(StringComparer.Ordinal);
    private readonly Task _acceptLoop;
    private long _maxAutoCacheBytes;
    private long _requestIdleTimeoutTicks = TimeSpan.FromSeconds(15).Ticks;
    private bool _disposed;

    public event EventHandler<StalePinnedTrackEventArgs>? StalePinnedTrackServed;

    public int Port { get; }

    public long MaxAutoCacheBytes
    {
        get => Interlocked.Read(ref _maxAutoCacheBytes);
        set => Interlocked.Exchange(ref _maxAutoCacheBytes, Math.Max(MinAutoCacheBytes, value));
    }

    public TimeSpan RequestIdleTimeout
    {
        get => TimeSpan.FromTicks(Interlocked.Read(ref _requestIdleTimeoutTicks));
        set
        {
            var clamped = value <= TimeSpan.Zero ? TimeSpan.FromSeconds(15) : value;
            Interlocked.Exchange(ref _requestIdleTimeoutTicks, clamped.Ticks);
        }
    }

    public LoopbackStreamProxy(
        MwlApiClient api,
        OfflineCacheStore cache,
        long maxAutoCacheBytes,
        TimeSpan? requestIdleTimeout = null)
    {
        _api = api;
        _cache = cache;
        _maxAutoCacheBytes = Math.Max(MinAutoCacheBytes, maxAutoCacheBytes);
        if (requestIdleTimeout is { } timeout && timeout > TimeSpan.Zero)
        {
            _requestIdleTimeoutTicks = timeout.Ticks;
        }
        _secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();

        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        CleanupStaleProxyPartFiles(_cache.TracksDirectory);
        _acceptLoop = Task.Run(() => AcceptLoopAsync(_cts.Token));
    }

    public Uri RegisterAndBuildUri(TrackDto track)
    {
        _tracks[track.Id] = track;
        var encodedId = Uri.EscapeDataString(track.Id);
        return new Uri($"http://127.0.0.1:{Port}/stream/{_secret}/{encodedId}");
    }

    public void ClearTrackRegistry() => _tracks.Clear();

    private static void CleanupStaleProxyPartFiles(string tracksDir)
    {
        try
        {
            if (!Directory.Exists(tracksDir)) return;
            var cutoff = DateTime.UtcNow.AddMinutes(-5);
            foreach (var file in Directory.EnumerateFiles(tracksDir, "*.proxy.part"))
            {
                try
                {
                    if (File.GetLastWriteTimeUtc(file) < cutoff)
                    {
                        File.Delete(file);
                    }
                }
                catch
                {
                    // Ignore files held by another live proxy instance.
                }
            }
        }
        catch
        {
            // Best-effort startup cleanup.
        }
    }

    private async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            TcpClient client;
            try
            {
                client = await _listener.AcceptTcpClientAsync(ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch (SocketException)
            {
                if (ct.IsCancellationRequested) break;
                continue;
            }

            _ = Task.Run(() => HandleClientAsync(client, ct), CancellationToken.None);
        }
    }

    private async Task HandleClientAsync(TcpClient client, CancellationToken serverCt)
    {
        using (client)
        {
            client.NoDelay = true;
            await using var stream = client.GetStream();
            CancellationTokenSource reqCts;
            try
            {
                if (serverCt.IsCancellationRequested) return;
                reqCts = CancellationTokenSource.CreateLinkedTokenSource(serverCt);
            }
            catch (ObjectDisposedException)
            {
                return;
            }
            using var _ = reqCts;
            var headersSent = false;
            var isHead = false;

            try
            {
                var parsed = await ReadHttpRequestAsync(stream, RequestIdleTimeout, reqCts.Token).ConfigureAwait(false);
                if (parsed.HeadersTooLarge)
                {
                    headersSent = true;
                    await WriteSimpleResponseAsync(stream, 431, "Request Header Fields Too Large", "text/plain", [], isHead: false, reqCts.Token).ConfigureAwait(false);
                    return;
                }
                if (parsed.Request is null) return;

                var (method, target, headers) = parsed.Request.Value;
                if (!string.Equals(method, "GET", StringComparison.OrdinalIgnoreCase)
                    && !string.Equals(method, "HEAD", StringComparison.OrdinalIgnoreCase))
                {
                    headersSent = true;
                    await WriteSimpleResponseAsync(stream, 405, "Method Not Allowed", "text/plain", [], isHead: false, reqCts.Token).ConfigureAwait(false);
                    return;
                }

                isHead = string.Equals(method, "HEAD", StringComparison.OrdinalIgnoreCase);
                var pathOnly = target.Split('?', 2)[0];
                var prefix = $"/stream/{_secret}/";
                if (!pathOnly.StartsWith(prefix, StringComparison.Ordinal))
                {
                    headersSent = true;
                    await WriteSimpleResponseAsync(stream, 403, "Forbidden", "text/plain", [], isHead, reqCts.Token).ConfigureAwait(false);
                    return;
                }

                var trackId = Uri.UnescapeDataString(pathOnly[prefix.Length..]);
                if (string.IsNullOrWhiteSpace(trackId))
                {
                    headersSent = true;
                    await WriteSimpleResponseAsync(stream, 404, "Not Found", "text/plain", [], isHead, reqCts.Token).ConfigureAwait(false);
                    return;
                }

                _tracks.TryGetValue(trackId, out var trackMeta);
                headers.TryGetValue("range", out var rangeHeader);

                if (trackMeta?.IsExternal != true)
                {
                    var cached = _cache.GetValidTrack(trackId, trackMeta?.ContentEtag, allowStalePinned: true);
                    if (cached is not null)
                    {
                        if (cached.IsPinned
                            && trackMeta is not null
                            && !string.IsNullOrEmpty(trackMeta.ContentEtag)
                            && !string.Equals(cached.ContentEtag, trackMeta.ContentEtag, StringComparison.Ordinal))
                        {
                            SignalStalePinnedTrack(trackMeta, cached.ContentEtag, trackMeta.ContentEtag);
                        }

                        var mime = !string.IsNullOrWhiteSpace(trackMeta?.MimeType)
                            ? trackMeta.MimeType
                            : OfflineCacheStore.InferMimeTypeFromPath(cached.LocalFilePath);
                        var served = await ServeLocalFileAsync(stream, cached.LocalFilePath, mime, cached.ContentEtag, rangeHeader, isHead, () => headersSent = true, reqCts.Token).ConfigureAwait(false);
                        if (served) return;
                    }
                }

                await ProxyUpstreamAsync(stream, trackId, trackMeta, rangeHeader, isHead, () => headersSent = true, reqCts.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                // Client disconnected or proxy disposed.
            }
            catch (IOException)
            {
                // Playback aborted / seek canceled socket.
            }
            catch (SocketException)
            {
                // Playback aborted / seek canceled socket.
            }
            catch (Exception ex)
            {
                if (!headersSent)
                {
                    try
                    {
                        var body = Encoding.UTF8.GetBytes(ex.Message);
                        await WriteSimpleResponseAsync(stream, 502, "Bad Gateway", "text/plain; charset=utf-8", body, isHead, CancellationToken.None).ConfigureAwait(false);
                    }
                    catch
                    {
                        // Ignore write errors on closed socket.
                    }
                }
            }
        }
    }

    private async Task ProxyUpstreamAsync(
        NetworkStream clientStream,
        string trackId,
        TrackDto? trackMeta,
        string? rangeHeader,
        bool isHead,
        Action markHeadersSent,
        CancellationToken ct)
    {
        var upstreamUri = trackMeta is not null ? _api.ResolveTrackStreamUri(trackMeta) : _api.GetStreamUri(trackId);
        using var req = new HttpRequestMessage(isHead ? HttpMethod.Head : HttpMethod.Get, upstreamUri);
        if (!string.IsNullOrWhiteSpace(rangeHeader) && RangeHeaderValue.TryParse(rangeHeader, out var parsedRange))
        {
            req.Headers.Range = parsedRange;
        }

        using var res = await _api.HttpClient.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);

        var statusCode = (int)res.StatusCode;
        var reason = res.ReasonPhrase ?? GetDefaultReason(statusCode);
        var contentType = res.Content.Headers.ContentType?.ToString() ?? trackMeta?.MimeType ?? "application/octet-stream";
        var contentLength = res.Content.Headers.ContentLength;
        var contentRange = res.Content.Headers.ContentRange;
        var etagHeader = res.Headers.ETag;
        var formattedEtag = etagHeader?.ToString();

        var headerSb = new StringBuilder();
        headerSb.Append($"HTTP/1.1 {statusCode} {reason}\r\n");
        headerSb.Append($"Content-Type: {contentType}\r\n");
        if (contentLength.HasValue)
        {
            headerSb.Append($"Content-Length: {contentLength.Value}\r\n");
        }
        if (contentRange is not null)
        {
            headerSb.Append($"Content-Range: {contentRange}\r\n");
        }
        headerSb.Append("Accept-Ranges: bytes\r\n");
        if (!string.IsNullOrEmpty(formattedEtag))
        {
            headerSb.Append($"ETag: {formattedEtag}\r\n");
        }
        headerSb.Append("Connection: close\r\n\r\n");

        var headerBytes = Encoding.ASCII.GetBytes(headerSb.ToString());
        markHeadersSent();
        await clientStream.WriteAsync(headerBytes, ct).ConfigureAwait(false);
        await clientStream.FlushAsync(ct).ConfigureAwait(false);

        if (isHead || statusCode == 204 || statusCode == 304 || statusCode == 416)
        {
            return;
        }

        var hasContentEncoding = res.Content.Headers.ContentEncoding.Count > 0;
        var cachePlan = CachePlan.None;
        long expectedLength = -1;
        if (trackMeta is not null && !trackMeta.IsExternal && !hasContentEncoding)
        {
            cachePlan = EvaluateCachePlan(statusCode, contentLength, contentRange, out expectedLength);
        }

        var actualEtag = OfflineCacheStore.NormalizeEtagForStorage(etagHeader);
        if (string.IsNullOrWhiteSpace(actualEtag)) actualEtag = trackMeta?.ContentEtag ?? string.Empty;

        string? tempPartPath = null;
        FileStream? cacheStream = null;
        long bytesCopied = 0;
        var reachedCleanEof = false;

        try
        {
            if (cachePlan != CachePlan.None && trackMeta is not null)
            {
                try
                {
                    var finalPath = _cache.GetTrackTargetPath(trackMeta);
                    tempPartPath = $"{finalPath}.{Guid.NewGuid():N}.proxy.part";
                    cacheStream = new FileStream(tempPartPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, useAsync: true);
                }
                catch
                {
                    cacheStream = null;
                    tempPartPath = null;
                }
            }

            await using var upstreamBody = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            var buffer = new byte[65536];
            while (true)
            {
                var read = await upstreamBody.ReadAsync(buffer, ct).ConfigureAwait(false);
                if (read <= 0)
                {
                    reachedCleanEof = true;
                    break;
                }

                await clientStream.WriteAsync(buffer.AsMemory(0, read), ct).ConfigureAwait(false);
                if (cacheStream is not null)
                {
                    try
                    {
                        await cacheStream.WriteAsync(buffer.AsMemory(0, read), ct).ConfigureAwait(false);
                    }
                    catch
                    {
                        // Cache disk failure must never interrupt live playback.
                        await cacheStream.DisposeAsync().ConfigureAwait(false);
                        cacheStream = null;
                        if (tempPartPath is not null && File.Exists(tempPartPath))
                        {
                            try { File.Delete(tempPartPath); } catch { }
                        }
                        tempPartPath = null;
                    }
                }
                bytesCopied += read;
            }
            await clientStream.FlushAsync(ct).ConfigureAwait(false);

            if (cacheStream is not null && trackMeta is not null && tempPartPath is not null)
            {
                await cacheStream.FlushAsync(ct).ConfigureAwait(false);
                await cacheStream.DisposeAsync().ConfigureAwait(false);
                cacheStream = null;

                var finalPath = _cache.GetTrackTargetPath(trackMeta);
                if (cachePlan == CachePlan.FullFile && reachedCleanEof && bytesCopied > 0
                    && (expectedLength < 0 || bytesCopied == expectedLength))
                {
                    try
                    {
                        if (_cache.TryPutAutoCacheTrack(trackMeta.Id, tempPartPath, finalPath, bytesCopied, actualEtag))
                        {
                            _cache.EvictAutoCache(MaxAutoCacheBytes);
                            tempPartPath = null;
                        }
                    }
                    catch
                    {
                        // Best effort: playback already succeeded; another reader may hold the file.
                    }
                }
                else if (cachePlan == CachePlan.PrefixPart && reachedCleanEof && bytesCopied > 0
                    && (expectedLength < 0 || bytesCopied == expectedLength))
                {
                    try
                    {
                        if (_cache.TrySavePrefixPartFile(trackMeta, tempPartPath, bytesCopied, actualEtag))
                        {
                            tempPartPath = null;
                        }
                    }
                    catch
                    {
                        // Best effort prefix caching.
                    }
                }
            }
        }
        finally
        {
            if (cacheStream is not null)
            {
                await cacheStream.DisposeAsync().ConfigureAwait(false);
            }
            if (tempPartPath is not null && File.Exists(tempPartPath))
            {
                try { File.Delete(tempPartPath); } catch { }
            }
        }
    }

    private enum CachePlan
    {
        None,
        FullFile,
        PrefixPart,
    }

    private static CachePlan EvaluateCachePlan(
        int statusCode,
        long? contentLength,
        ContentRangeHeaderValue? contentRange,
        out long expectedBytes)
    {
        expectedBytes = -1;
        if (statusCode == 200)
        {
            if (contentLength is > 0)
            {
                expectedBytes = contentLength.Value;
                return CachePlan.FullFile;
            }
            if (contentLength is null)
            {
                // Chunked transfer-encoded 200 response: cache only after clean EOF with > 0 bytes.
                expectedBytes = -1;
                return CachePlan.FullFile;
            }
            return CachePlan.None;
        }

        if (statusCode == 206 && contentRange is { From: 0, Length: > 0, To: not null })
        {
            if (contentRange.To.Value == contentRange.Length.Value - 1)
            {
                expectedBytes = contentRange.Length.Value;
                return CachePlan.FullFile;
            }
            if (contentRange.To.Value >= 0 && contentRange.To.Value < contentRange.Length.Value - 1)
            {
                expectedBytes = contentRange.To.Value + 1;
                return CachePlan.PrefixPart;
            }
        }
        return CachePlan.None;
    }

    private void SignalStalePinnedTrack(TrackDto track, string cachedEtag, string expectedEtag)
    {
        var handler = StalePinnedTrackServed;
        if (handler is null) return;

        var now = DateTimeOffset.UtcNow;
        if (_lastStaleSignalUtc.TryGetValue(track.Id, out var prev) && now - prev < StaleSignalCooldown)
        {
            return;
        }
        _lastStaleSignalUtc[track.Id] = now;

        var args = new StalePinnedTrackEventArgs(track, cachedEtag, expectedEtag);
        _ = Task.Run(() =>
        {
            try { handler(this, args); }
            catch { /* Subscriber errors must never affect streaming. */ }
        });
    }

    private static async Task<bool> ServeLocalFileAsync(
        NetworkStream clientStream,
        string localPath,
        string contentType,
        string contentEtag,
        string? rangeHeader,
        bool isHead,
        Action markHeadersSent,
        CancellationToken ct)
    {
        FileStream? fs = null;
        long fileSize;
        try
        {
            // Open before sending headers so a file evicted mid-request falls back cleanly to upstream.
            fs = new FileStream(localPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 65536, useAsync: true);
            fileSize = fs.Length;
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            if (fs is not null) await fs.DisposeAsync().ConfigureAwait(false);
            return false;
        }

        await using var ownedStream = fs;

        long start = 0;
        long end = fileSize - 1;
        var isPartial = false;

        if (!string.IsNullOrWhiteSpace(rangeHeader))
        {
            var rangeResult = ParseByteRange(rangeHeader, fileSize, out start, out end);
            if (rangeResult == ByteRangeResult.Unsatisfiable)
            {
                var sb416 = $"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{fileSize}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                markHeadersSent();
                await clientStream.WriteAsync(Encoding.ASCII.GetBytes(sb416), ct).ConfigureAwait(false);
                return true;
            }
            if (rangeResult == ByteRangeResult.Partial)
            {
                isPartial = true;
            }
        }

        var chunkLength = fileSize == 0 ? 0 : end - start + 1;
        var status = isPartial ? "206 Partial Content" : "200 OK";
        var sb = new StringBuilder();
        sb.Append($"HTTP/1.1 {status}\r\n");
        sb.Append($"Content-Type: {contentType}\r\n");
        sb.Append($"Content-Length: {chunkLength}\r\n");
        if (isPartial)
        {
            sb.Append($"Content-Range: bytes {start}-{end}/{fileSize}\r\n");
        }
        sb.Append("Accept-Ranges: bytes\r\n");
        if (!string.IsNullOrEmpty(contentEtag))
        {
            sb.Append($"ETag: {OfflineCacheStore.FormatEtagHeader(contentEtag)}\r\n");
        }
        sb.Append("Connection: close\r\n\r\n");

        markHeadersSent();
        await clientStream.WriteAsync(Encoding.ASCII.GetBytes(sb.ToString()), ct).ConfigureAwait(false);
        if (isHead || chunkLength <= 0)
        {
            await clientStream.FlushAsync(ct).ConfigureAwait(false);
            return true;
        }

        if (start > 0) ownedStream.Seek(start, SeekOrigin.Begin);

        var remaining = chunkLength;
        var buffer = new byte[65536];
        while (remaining > 0)
        {
            var toRead = (int)Math.Min(buffer.Length, remaining);
            var read = await ownedStream.ReadAsync(buffer.AsMemory(0, toRead), ct).ConfigureAwait(false);
            if (read <= 0) break;
            await clientStream.WriteAsync(buffer.AsMemory(0, read), ct).ConfigureAwait(false);
            remaining -= read;
        }
        await clientStream.FlushAsync(ct).ConfigureAwait(false);
        return true;
    }

    private enum ByteRangeResult
    {
        Ignore,
        Partial,
        Unsatisfiable,
    }

    private static ByteRangeResult ParseByteRange(string header, long fileSize, out long start, out long end)
    {
        start = 0;
        end = Math.Max(0, fileSize - 1);
        var trimmed = header.Trim();
        // Per RFC 9110, ignore unknown range units and multi-range requests (serve 200 full representation).
        if (!trimmed.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
        {
            return ByteRangeResult.Ignore;
        }

        var spec = trimmed[6..].Trim();
        if (spec.Contains(','))
        {
            return ByteRangeResult.Ignore;
        }

        if (fileSize <= 0)
        {
            return ByteRangeResult.Unsatisfiable;
        }

        var dash = spec.IndexOf('-');
        if (dash < 0) return ByteRangeResult.Unsatisfiable;

        var left = spec[..dash].Trim();
        var right = spec[(dash + 1)..].Trim();
        if (left.Length == 0 && right.Length == 0) return ByteRangeResult.Unsatisfiable;

        if (left.Length == 0)
        {
            if (!long.TryParse(right, NumberStyles.None, CultureInfo.InvariantCulture, out var suffix) || suffix <= 0)
                return ByteRangeResult.Unsatisfiable;
            start = Math.Max(0, fileSize - suffix);
            end = fileSize - 1;
            return ByteRangeResult.Partial;
        }

        if (!long.TryParse(left, NumberStyles.None, CultureInfo.InvariantCulture, out start) || start >= fileSize)
            return ByteRangeResult.Unsatisfiable;

        if (right.Length == 0)
        {
            end = fileSize - 1;
            return ByteRangeResult.Partial;
        }

        if (!long.TryParse(right, NumberStyles.None, CultureInfo.InvariantCulture, out end))
            return ByteRangeResult.Unsatisfiable;
        end = Math.Min(end, fileSize - 1);
        return end >= start ? ByteRangeResult.Partial : ByteRangeResult.Unsatisfiable;
    }

    private static async Task<((string Method, string Target, Dictionary<string, string> Headers)? Request, bool HeadersTooLarge)> ReadHttpRequestAsync(
        NetworkStream stream,
        TimeSpan idleTimeout,
        CancellationToken ct)
    {
        var buffer = new byte[8192];
        var filled = 0;
        var headerEnd = -1;

        while (filled < buffer.Length)
        {
            using var readCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            readCts.CancelAfter(idleTimeout);
            int read;
            try
            {
                read = await stream.ReadAsync(buffer.AsMemory(filled, buffer.Length - filled), readCts.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                return (null, false);
            }
            if (read <= 0) return (null, false);
            filled += read;
            headerEnd = FindHeaderTerminator(buffer.AsSpan(0, filled));
            if (headerEnd >= 0) break;
        }

        if (headerEnd < 0) return (null, true);
        var raw = Encoding.ASCII.GetString(buffer, 0, headerEnd);
        var lines = raw.Split("\r\n");
        if (lines.Length == 0) return (null, false);

        var reqParts = lines[0].Split(' ', 3);
        if (reqParts.Length < 2) return (null, false);

        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (var i = 1; i < lines.Length; i++)
        {
            var colon = lines[i].IndexOf(':');
            if (colon <= 0) continue;
            var name = lines[i][..colon].Trim();
            var value = lines[i][(colon + 1)..].Trim();
            headers[name] = value;
        }

        return ((reqParts[0], reqParts[1], headers), false);
    }

    private static int FindHeaderTerminator(ReadOnlySpan<byte> data)
    {
        for (var i = 0; i <= data.Length - 4; i++)
        {
            if (data[i] == '\r' && data[i + 1] == '\n' && data[i + 2] == '\r' && data[i + 3] == '\n')
            {
                return i;
            }
        }
        return -1;
    }

    private static async Task WriteSimpleResponseAsync(
        NetworkStream stream,
        int statusCode,
        string reason,
        string contentType,
        byte[] body,
        bool isHead,
        CancellationToken ct)
    {
        var head = Encoding.ASCII.GetBytes(
            $"HTTP/1.1 {statusCode} {reason}\r\nContent-Type: {contentType}\r\nContent-Length: {body.Length}\r\nConnection: close\r\n\r\n");
        await stream.WriteAsync(head, ct).ConfigureAwait(false);
        if (!isHead && body.Length > 0)
        {
            await stream.WriteAsync(body, ct).ConfigureAwait(false);
        }
        await stream.FlushAsync(ct).ConfigureAwait(false);
    }

    private static string GetDefaultReason(int code) => code switch
    {
        200 => "OK",
        206 => "Partial Content",
        304 => "Not Modified",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        416 => "Range Not Satisfiable",
        _ => "Response",
    };

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _cts.Cancel();
        try { _listener.Stop(); } catch { }
        try { _acceptLoop.Wait(TimeSpan.FromSeconds(1)); } catch { }
        _cts.Dispose();
    }
}
