using System.Net;
using System.Net.Http.Headers;
using Microsoft.Data.Sqlite;
using Mwl.Core.Models;

namespace Mwl.Core.Cache;

public sealed class OfflineCacheStore : IDisposable
{
    private readonly SqliteConnection _conn;
    private readonly string _cacheRoot;
    private readonly string _tracksDir;
    private readonly string _coversDir;

    public OfflineCacheStore(string cacheRootDir)
    {
        _cacheRoot = Path.GetFullPath(cacheRootDir);
        _tracksDir = Path.Combine(_cacheRoot, "tracks");
        _coversDir = Path.Combine(_cacheRoot, "covers");
        Directory.CreateDirectory(_tracksDir);
        Directory.CreateDirectory(_coversDir);

        var dbPath = Path.Combine(_cacheRoot, "offline.sqlite");
        _conn = new SqliteConnection($"Data Source={dbPath}");
        _conn.Open();
        InitSchema();
    }

    public string TracksDirectory => _tracksDir;
    public string CoversDirectory => _coversDir;

    private void InitSchema()
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = """
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS cached_tracks (
                track_id         TEXT PRIMARY KEY,
                local_file_path  TEXT NOT NULL,
                size_bytes       INTEGER NOT NULL,
                content_etag     TEXT NOT NULL,
                is_pinned        INTEGER NOT NULL DEFAULT 0,
                last_accessed_at TEXT NOT NULL,
                downloaded_at    TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_cached_tracks_lru ON cached_tracks(is_pinned, last_accessed_at);

            CREATE TABLE IF NOT EXISTS cached_lyrics (
                track_id   TEXT PRIMARY KEY,
                content    TEXT,
                is_synced  INTEGER NOT NULL DEFAULT 0,
                fetched_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS pending_ops (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                op_type      TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at   TEXT NOT NULL
            );
            """;
        cmd.ExecuteNonQuery();
    }

    public CachedTrackEntry? GetValidTrack(string trackId, string? expectedEtag = null)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = """
            SELECT track_id, local_file_path, size_bytes, content_etag, is_pinned, last_accessed_at, downloaded_at
            FROM cached_tracks WHERE track_id = $id
            """;
        cmd.Parameters.AddWithValue("$id", trackId);
        using var reader = cmd.ExecuteReader();
        if (!reader.Read()) return null;

        var entry = new CachedTrackEntry(
            reader.GetString(0),
            reader.GetString(1),
            reader.GetInt64(2),
            reader.GetString(3),
            reader.GetInt32(4) == 1,
            DateTimeOffset.Parse(reader.GetString(5)),
            DateTimeOffset.Parse(reader.GetString(6)));

        if (!File.Exists(entry.LocalFilePath))
        {
            RemoveTrack(trackId);
            return null;
        }
        if (expectedEtag is not null && !string.Equals(entry.ContentEtag, expectedEtag, StringComparison.Ordinal))
        {
            RemoveTrack(trackId);
            return null;
        }

        TouchTrack(trackId);
        return entry;
    }

    public void PutTrack(string trackId, string localFilePath, long sizeBytes, string contentEtag, bool isPinned)
    {
        var now = DateTimeOffset.UtcNow.ToString("O");
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = """
            INSERT INTO cached_tracks (track_id, local_file_path, size_bytes, content_etag, is_pinned, last_accessed_at, downloaded_at)
            VALUES ($id, $path, $size, $etag, $pinned, $now, $now)
            ON CONFLICT(track_id) DO UPDATE SET
                local_file_path = excluded.local_file_path,
                size_bytes = excluded.size_bytes,
                content_etag = excluded.content_etag,
                is_pinned = MAX(cached_tracks.is_pinned, excluded.is_pinned),
                last_accessed_at = excluded.last_accessed_at,
                downloaded_at = excluded.downloaded_at
            """;
        cmd.Parameters.AddWithValue("$id", trackId);
        cmd.Parameters.AddWithValue("$path", localFilePath);
        cmd.Parameters.AddWithValue("$size", sizeBytes);
        cmd.Parameters.AddWithValue("$etag", contentEtag);
        cmd.Parameters.AddWithValue("$pinned", isPinned ? 1 : 0);
        cmd.Parameters.AddWithValue("$now", now);
        cmd.ExecuteNonQuery();
    }

    public void SetPinned(string trackId, bool pinned)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "UPDATE cached_tracks SET is_pinned = $pinned WHERE track_id = $id";
        cmd.Parameters.AddWithValue("$pinned", pinned ? 1 : 0);
        cmd.Parameters.AddWithValue("$id", trackId);
        cmd.ExecuteNonQuery();
    }

    public void TouchTrack(string trackId)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "UPDATE cached_tracks SET last_accessed_at = $now WHERE track_id = $id";
        cmd.Parameters.AddWithValue("$now", DateTimeOffset.UtcNow.ToString("O"));
        cmd.Parameters.AddWithValue("$id", trackId);
        cmd.ExecuteNonQuery();
    }

    public void RemoveTrack(string trackId)
    {
        string? filePath = null;
        using (var read = _conn.CreateCommand())
        {
            read.CommandText = "SELECT local_file_path FROM cached_tracks WHERE track_id = $id";
            read.Parameters.AddWithValue("$id", trackId);
            filePath = read.ExecuteScalar() as string;
        }

        using (var del = _conn.CreateCommand())
        {
            del.CommandText = "DELETE FROM cached_tracks WHERE track_id = $id";
            del.Parameters.AddWithValue("$id", trackId);
            del.ExecuteNonQuery();
        }

        if (!string.IsNullOrEmpty(filePath) && File.Exists(filePath))
        {
            try { File.Delete(filePath); } catch { /* Best-effort cleanup */ }
        }
    }

    public long GetTotalAutoCacheBytes()
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "SELECT COALESCE(SUM(size_bytes), 0) FROM cached_tracks WHERE is_pinned = 0";
        return Convert.ToInt64(cmd.ExecuteScalar());
    }

    public int EvictAutoCache(long maxAutoCacheBytes)
    {
        var current = GetTotalAutoCacheBytes();
        if (current <= maxAutoCacheBytes) return 0;

        var candidates = new List<(string Id, string Path, long Size)>();
        using (var cmd = _conn.CreateCommand())
        {
            cmd.CommandText = """
                SELECT track_id, local_file_path, size_bytes
                FROM cached_tracks
                WHERE is_pinned = 0
                ORDER BY last_accessed_at ASC
                """;
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                candidates.Add((reader.GetString(0), reader.GetString(1), reader.GetInt64(2)));
            }
        }

        var evicted = 0;
        foreach (var c in candidates)
        {
            if (current <= maxAutoCacheBytes) break;
            RemoveTrack(c.Id);
            current -= c.Size;
            evicted++;
        }
        return evicted;
    }

    public async Task<CachedTrackEntry> DownloadTrackAsync(
        HttpClient http,
        Uri streamUri,
        TrackDto track,
        bool isPinned,
        long maxAutoCacheBytes,
        CancellationToken ct = default)
    {
        var existing = GetValidTrack(track.Id, track.ContentEtag);
        if (existing is not null)
        {
            if (isPinned && !existing.IsPinned) SetPinned(track.Id, true);
            return existing with { IsPinned = existing.IsPinned || isPinned };
        }

        var safeId = SanitizeFileName(track.Id);
        var ext = MimeToExtension(track.MimeType);
        var finalPath = Path.Combine(_tracksDir, $"{safeId}{ext}");
        var partPath = $"{finalPath}.part";

        var existingPartBytes = File.Exists(partPath) ? new FileInfo(partPath).Length : 0L;
        using var req = new HttpRequestMessage(HttpMethod.Get, streamUri);
        if (existingPartBytes > 0)
        {
            req.Headers.Range = new RangeHeaderValue(existingPartBytes, null);
        }

        using var res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
        if (res.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable)
        {
            if (File.Exists(partPath)) File.Delete(partPath);
            using var freshRes = await http.GetAsync(streamUri, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
            freshRes.EnsureSuccessStatusCode();
            await WriteToFileAsync(freshRes, partPath, append: false, ct).ConfigureAwait(false);
        }
        else
        {
            res.EnsureSuccessStatusCode();
            var append = res.StatusCode == HttpStatusCode.PartialContent && existingPartBytes > 0;
            await WriteToFileAsync(res, partPath, append, ct).ConfigureAwait(false);
        }

        if (File.Exists(finalPath)) File.Delete(finalPath);
        File.Move(partPath, finalPath);

        var finalSize = new FileInfo(finalPath).Length;
        PutTrack(track.Id, finalPath, finalSize, track.ContentEtag, isPinned);
        EvictAutoCache(maxAutoCacheBytes);

        return GetValidTrack(track.Id, track.ContentEtag)
            ?? throw new IOException($"Failed to index cached track {track.Id}");
    }

    public void PutLyrics(string trackId, string? content, bool isSynced)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = """
            INSERT OR REPLACE INTO cached_lyrics (track_id, content, is_synced, fetched_at)
            VALUES ($id, $content, $synced, $now)
            """;
        cmd.Parameters.AddWithValue("$id", trackId);
        cmd.Parameters.AddWithValue("$content", (object?)content ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$synced", isSynced ? 1 : 0);
        cmd.Parameters.AddWithValue("$now", DateTimeOffset.UtcNow.ToString("O"));
        cmd.ExecuteNonQuery();
    }

    public (string? Content, bool IsSynced)? GetLyrics(string trackId)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "SELECT content, is_synced FROM cached_lyrics WHERE track_id = $id";
        cmd.Parameters.AddWithValue("$id", trackId);
        using var reader = cmd.ExecuteReader();
        if (!reader.Read()) return null;
        return (reader.IsDBNull(0) ? null : reader.GetString(0), reader.GetInt32(1) == 1);
    }

    public void EnqueuePendingOp(string opType, string payloadJson)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "INSERT INTO pending_ops (op_type, payload_json, created_at) VALUES ($type, $payload, $now)";
        cmd.Parameters.AddWithValue("$type", opType);
        cmd.Parameters.AddWithValue("$payload", payloadJson);
        cmd.Parameters.AddWithValue("$now", DateTimeOffset.UtcNow.ToString("O"));
        cmd.ExecuteNonQuery();
    }

    public IReadOnlyList<PendingOpEntry> GetPendingOps()
    {
        var list = new List<PendingOpEntry>();
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "SELECT id, op_type, payload_json, created_at FROM pending_ops ORDER BY id ASC";
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            list.Add(new PendingOpEntry(
                reader.GetInt64(0),
                reader.GetString(1),
                reader.GetString(2),
                DateTimeOffset.Parse(reader.GetString(3))));
        }
        return list;
    }

    public void DeletePendingOp(long id)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "DELETE FROM pending_ops WHERE id = $id";
        cmd.Parameters.AddWithValue("$id", id);
        cmd.ExecuteNonQuery();
    }

    private static async Task WriteToFileAsync(HttpResponseMessage res, string path, bool append, CancellationToken ct)
    {
        await using var src = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
        await using var dst = new FileStream(
            path,
            append ? FileMode.Append : FileMode.Create,
            FileAccess.Write,
            FileShare.None,
            bufferSize: 81920,
            useAsync: true);
        await src.CopyToAsync(dst, ct).ConfigureAwait(false);
    }

    private static string SanitizeFileName(string id)
    {
        var invalid = Path.GetInvalidFileNameChars().ToHashSet();
        var chars = id.Select(c => invalid.Contains(c) ? '_' : c).ToArray();
        return new string(chars);
    }

    private static string MimeToExtension(string mime) => mime.ToLowerInvariant() switch
    {
        "audio/flac" => ".flac",
        "audio/ogg" => ".ogg",
        "audio/wav" => ".wav",
        "audio/mp4" => ".m4a",
        "audio/aac" => ".aac",
        _ => ".mp3",
    };

    public void Dispose()
    {
        _conn.Dispose();
        SqliteConnection.ClearPool(_conn);
    }
}
