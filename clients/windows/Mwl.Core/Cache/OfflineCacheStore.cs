using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;
using Mwl.Core.Models;

namespace Mwl.Core.Cache;

public sealed class OfflineCacheStore : IDisposable
{
    public const long DefaultMaxCoverCacheBytes = 256L * 1024 * 1024; // 256 MB

    private sealed class RefCountedLock
    {
        public readonly SemaphoreSlim Semaphore = new(1, 1);
        public int RefCount;
    }

    private static readonly HashSet<string> WindowsReservedNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    };

    private readonly Lock _dbLock = new();
    private readonly Lock _downloadLocksGate = new();
    private readonly Dictionary<string, RefCountedLock> _downloadLocks = new(StringComparer.Ordinal);
    private readonly SqliteConnection _conn;
    private readonly string _cacheRoot;
    private readonly string _tracksDir;
    private readonly string _coversDir;
    private readonly string _artistImagesDir;

    public OfflineCacheStore(string cacheRootDir)
    {
        _cacheRoot = Path.GetFullPath(cacheRootDir);
        _tracksDir = Path.Combine(_cacheRoot, "tracks");
        _coversDir = Path.Combine(_cacheRoot, "covers");
        _artistImagesDir = Path.Combine(_coversDir, "artists");
        Directory.CreateDirectory(_tracksDir);
        Directory.CreateDirectory(_coversDir);
        Directory.CreateDirectory(_artistImagesDir);

        var dbPath = Path.Combine(_cacheRoot, "offline.sqlite");
        _conn = new SqliteConnection($"Data Source={dbPath}");
        _conn.Open();
        InitSchema();
    }

    public string TracksDirectory => _tracksDir;
    public string CoversDirectory => _coversDir;
    public string ArtistImagesDirectory => _artistImagesDir;

    private void InitSchema()
    {
        lock (_dbLock)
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

                CREATE TABLE IF NOT EXISTS cached_translations (
                    cache_key       TEXT PRIMARY KEY,
                    target_lang     TEXT NOT NULL,
                    translated_text TEXT NOT NULL,
                    updated_at      TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS cover_entries (
                    cache_key        TEXT PRIMARY KEY,
                    file_path        TEXT NOT NULL,
                    size_bytes       INTEGER NOT NULL,
                    last_accessed_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_cover_entries_lru ON cover_entries(last_accessed_at);

                CREATE TABLE IF NOT EXISTS cached_artist_images (
                    artist_id        TEXT NOT NULL,
                    kind             TEXT NOT NULL,
                    source_url       TEXT NOT NULL,
                    local_file_path  TEXT NOT NULL,
                    size_bytes       INTEGER NOT NULL,
                    last_accessed_at TEXT NOT NULL,
                    PRIMARY KEY (artist_id, kind)
                );

                CREATE TABLE IF NOT EXISTS pending_ops (
                    id           INTEGER PRIMARY KEY AUTOINCREMENT,
                    op_type      TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at   TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sync_state (
                    key   TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS tracks (
                    id           TEXT PRIMARY KEY,
                    title        TEXT NOT NULL,
                    artist_id    TEXT NOT NULL,
                    artist_name  TEXT NOT NULL,
                    album_id     TEXT NOT NULL,
                    album_title  TEXT NOT NULL,
                    track_number INTEGER,
                    disc_number  INTEGER,
                    year         INTEGER,
                    genre        TEXT,
                    duration_sec REAL NOT NULL,
                    bitrate_kbps INTEGER,
                    sample_rate  INTEGER,
                    mime_type    TEXT NOT NULL,
                    file_size    INTEGER NOT NULL,
                    content_etag TEXT NOT NULL,
                    cover_hash   TEXT,
                    is_available INTEGER NOT NULL DEFAULT 1,
                    is_liked     INTEGER NOT NULL DEFAULT 0,
                    updated_at   TEXT NOT NULL,
                    created_at   TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_id);
                CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album_id);
                CREATE INDEX IF NOT EXISTS idx_tracks_liked ON tracks(is_liked);

                CREATE TABLE IF NOT EXISTS albums (
                    id                 TEXT PRIMARY KEY,
                    title              TEXT NOT NULL,
                    album_artist       TEXT NOT NULL,
                    album_artist_id    TEXT,
                    year               INTEGER,
                    cover_hash         TEXT,
                    track_count        INTEGER NOT NULL,
                    total_duration_sec REAL NOT NULL,
                    updated_at         TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS artists (
                    id          TEXT PRIMARY KEY,
                    name        TEXT NOT NULL,
                    thumb_url   TEXT,
                    banner_url  TEXT,
                    genre       TEXT,
                    bio_en      TEXT,
                    bio_ru      TEXT,
                    album_count INTEGER NOT NULL,
                    track_count INTEGER NOT NULL,
                    updated_at  TEXT NOT NULL,
                    cover_hash  TEXT
                );

                CREATE TABLE IF NOT EXISTS playlists (
                    id          TEXT PRIMARY KEY,
                    name        TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    cover_hash  TEXT,
                    track_count INTEGER NOT NULL DEFAULT 0,
                    created_at  TEXT NOT NULL,
                    updated_at  TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS playlist_tracks (
                    playlist_id TEXT NOT NULL,
                    track_id    TEXT NOT NULL,
                    position    INTEGER NOT NULL,
                    PRIMARY KEY (playlist_id, position)
                );
                CREATE INDEX IF NOT EXISTS idx_playlist_tracks_pid ON playlist_tracks(playlist_id);
                PRAGMA user_version = 3;
                """;
            cmd.ExecuteNonQuery();
            EnsureColumnLocked("tracks", "created_at", "TEXT");
            EnsureColumnLocked("albums", "album_artist_id", "TEXT");
            EnsureColumnLocked("artists", "cover_hash", "TEXT");
        }
    }

    private void EnsureColumnLocked(string tableName, string columnName, string columnType)
    {
        using (var check = _conn.CreateCommand())
        {
            check.CommandText = $"PRAGMA table_info({tableName})";
            using var reader = check.ExecuteReader();
            while (reader.Read())
            {
                if (string.Equals(reader.GetString(1), columnName, StringComparison.OrdinalIgnoreCase))
                {
                    return;
                }
            }
        }
        using var alter = _conn.CreateCommand();
        alter.CommandText = $"ALTER TABLE {tableName} ADD COLUMN {columnName} {columnType}";
        alter.ExecuteNonQuery();
    }

    public string GetTrackTargetPath(TrackDto track)
    {
        var safeId = SanitizeFileName(track.Id);
        var ext = MimeToExtension(track.MimeType);
        return Path.Combine(_tracksDir, $"{safeId}{ext}");
    }

    public CachedTrackEntry? GetValidTrack(string trackId, string? expectedEtag = null, bool allowStalePinned = false)
    {
        lock (_dbLock)
        {
            CachedTrackEntry? entry;
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT track_id, local_file_path, size_bytes, content_etag, is_pinned, last_accessed_at, downloaded_at
                    FROM cached_tracks WHERE track_id = $id
                    """;
                cmd.Parameters.AddWithValue("$id", trackId);
                using var reader = cmd.ExecuteReader();
                if (!reader.Read()) return null;

                entry = new CachedTrackEntry(
                    reader.GetString(0),
                    reader.GetString(1),
                    reader.GetInt64(2),
                    reader.GetString(3),
                    reader.GetInt32(4) == 1,
                    DateTimeOffset.Parse(reader.GetString(5)),
                    DateTimeOffset.Parse(reader.GetString(6)));
            }

            if (!File.Exists(entry.LocalFilePath))
            {
                RemoveTrackLocked(trackId);
                return null;
            }
            if (expectedEtag is not null && !string.Equals(entry.ContentEtag, expectedEtag, StringComparison.Ordinal))
            {
                // Never discard a pinned offline copy before a replacement download succeeds.
                if (entry.IsPinned)
                {
                    if (!allowStalePinned) return null;
                    TouchTrackLocked(trackId);
                    return entry;
                }
                RemoveTrackLocked(trackId);
                return null;
            }

            TouchTrackLocked(trackId);
            return entry;
        }
    }

    public void PutTrack(string trackId, string localFilePath, long sizeBytes, string contentEtag, bool isPinned)
    {
        lock (_dbLock)
        {
            PutTrackLocked(trackId, localFilePath, sizeBytes, contentEtag, isPinned);
        }
    }

    public bool TryPutAutoCacheTrack(string trackId, string tempPartPath, string finalPath, long sizeBytes, string contentEtag)
    {
        lock (_dbLock)
        {
            using (var check = _conn.CreateCommand())
            {
                check.CommandText = "SELECT is_pinned FROM cached_tracks WHERE track_id = $id";
                check.Parameters.AddWithValue("$id", trackId);
                var existingPinned = check.ExecuteScalar();
                if (existingPinned is not null && Convert.ToInt32(existingPinned) == 1)
                {
                    return false;
                }
            }

            File.Move(tempPartPath, finalPath, overwrite: true);
            PutTrackLocked(trackId, finalPath, sizeBytes, contentEtag, isPinned: false);
            return true;
        }
    }

    private void PutTrackLocked(string trackId, string localFilePath, long sizeBytes, string contentEtag, bool isPinned)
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
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "UPDATE cached_tracks SET is_pinned = $pinned WHERE track_id = $id";
            cmd.Parameters.AddWithValue("$pinned", pinned ? 1 : 0);
            cmd.Parameters.AddWithValue("$id", trackId);
            cmd.ExecuteNonQuery();
        }
    }

    public void TouchTrack(string trackId)
    {
        lock (_dbLock) TouchTrackLocked(trackId);
    }

    private void TouchTrackLocked(string trackId)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "UPDATE cached_tracks SET last_accessed_at = $now WHERE track_id = $id";
        cmd.Parameters.AddWithValue("$now", DateTimeOffset.UtcNow.ToString("O"));
        cmd.Parameters.AddWithValue("$id", trackId);
        cmd.ExecuteNonQuery();
    }

    public void RemoveTrack(string trackId)
    {
        lock (_dbLock) RemoveTrackLocked(trackId);
    }

    private void RemoveTrackLocked(string trackId)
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

    public IReadOnlyList<PinnedTrackItem> GetPinnedTracks()
    {
        lock (_dbLock)
        {
            var result = new List<PinnedTrackItem>();
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                SELECT c.track_id, c.local_file_path, c.size_bytes, c.content_etag, c.is_pinned, c.last_accessed_at, c.downloaded_at,
                       t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                       t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                       t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                       t.cover_hash, t.is_available, t.is_liked, t.updated_at, t.created_at
                FROM cached_tracks c
                LEFT JOIN tracks t ON t.id = c.track_id
                WHERE c.is_pinned = 1
                ORDER BY c.downloaded_at DESC
                """;
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                var entry = new CachedTrackEntry(
                    reader.GetString(0),
                    reader.GetString(1),
                    reader.GetInt64(2),
                    reader.GetString(3),
                    reader.GetInt32(4) == 1,
                    DateTimeOffset.Parse(reader.GetString(5)),
                    DateTimeOffset.Parse(reader.GetString(6)));

                var track = reader.IsDBNull(7) ? null : ReadTrackDto(reader, startCol: 7);
                result.Add(new PinnedTrackItem(entry, track));
            }
            return result;
        }
    }

    public HashSet<string> GetPinnedTrackIds()
    {
        lock (_dbLock)
        {
            var set = new HashSet<string>(StringComparer.Ordinal);
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT track_id FROM cached_tracks WHERE is_pinned = 1";
            using var reader = cmd.ExecuteReader();
            while (reader.Read()) set.Add(reader.GetString(0));
            return set;
        }
    }

    public long GetTotalAutoCacheBytes()
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT COALESCE(SUM(size_bytes), 0) FROM cached_tracks WHERE is_pinned = 0";
            return Convert.ToInt64(cmd.ExecuteScalar());
        }
    }

    public long GetTotalPinnedBytes()
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT COALESCE(SUM(size_bytes), 0) FROM cached_tracks WHERE is_pinned = 1";
            return Convert.ToInt64(cmd.ExecuteScalar());
        }
    }

    public OfflineStorageStats GetStorageStats()
    {
        lock (_dbLock)
        {
            long pinnedBytes = 0, autoBytes = 0, coverBytes = 0, partBytes = 0;
            int pinnedCount = 0, autoCount = 0, coverCount = 0, partCount = 0;

            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = "SELECT is_pinned, COUNT(*), COALESCE(SUM(size_bytes), 0) FROM cached_tracks GROUP BY is_pinned";
                using var reader = cmd.ExecuteReader();
                while (reader.Read())
                {
                    var isPinned = reader.GetInt32(0) == 1;
                    var count = reader.GetInt32(1);
                    var sum = reader.GetInt64(2);
                    if (isPinned) { pinnedCount = count; pinnedBytes = sum; }
                    else { autoCount = count; autoBytes = sum; }
                }
            }

            if (Directory.Exists(_tracksDir))
            {
                foreach (var file in Directory.EnumerateFiles(_tracksDir, "*.part"))
                {
                    try
                    {
                        partBytes += new FileInfo(file).Length;
                        partCount++;
                    }
                    catch
                    {
                        // File disappeared mid-scan.
                    }
                }
            }

            if (Directory.Exists(_coversDir))
            {
                foreach (var file in Directory.EnumerateFiles(_coversDir, "*", SearchOption.AllDirectories))
                {
                    try
                    {
                        coverBytes += new FileInfo(file).Length;
                        coverCount++;
                    }
                    catch
                    {
                        // File disappeared mid-scan.
                    }
                }
            }

            return new OfflineStorageStats(pinnedBytes, pinnedCount, autoBytes, autoCount, coverBytes, coverCount, partBytes, partCount);
        }
    }

    public int CleanupStalePartFiles(TimeSpan? maxAge = null)
    {
        var threshold = maxAge ?? TimeSpan.FromHours(24);
        var cutoff = threshold <= TimeSpan.Zero ? DateTime.MaxValue : DateTime.UtcNow - threshold;
        var deleted = 0;
        if (!Directory.Exists(_tracksDir)) return 0;

        HashSet<string> activePrefixes;
        lock (_downloadLocksGate)
        {
            activePrefixes = _downloadLocks.Keys
                .Select(id => $"{SanitizeFileName(id)}.")
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
        }

        foreach (var file in Directory.EnumerateFiles(_tracksDir, "*.part"))
        {
            try
            {
                var name = Path.GetFileName(file);
                if (activePrefixes.Any(prefix => name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)))
                {
                    continue;
                }
                if (File.GetLastWriteTimeUtc(file) < cutoff)
                {
                    File.Delete(file);
                    deleted++;
                }
            }
            catch
            {
                // Ignore files held by another live writer.
            }
        }
        return deleted;
    }

    public bool TrySavePrefixPartFile(TrackDto track, string tempPartPath, long byteCount, string contentEtag)
    {
        if (byteCount <= 0) return false;
        lock (_dbLock)
        {
            using var check = _conn.CreateCommand();
            check.CommandText = "SELECT is_pinned FROM cached_tracks WHERE track_id = $id";
            check.Parameters.AddWithValue("$id", track.Id);
            var existing = check.ExecuteScalar();
            if (existing is not null)
            {
                return false;
            }
        }

        var partPath = GetResumablePartPath(track, contentEtag);
        if (File.Exists(partPath))
        {
            try
            {
                if (new FileInfo(partPath).Length >= byteCount) return false;
            }
            catch
            {
                // Replace unreadable part file.
            }
        }

        File.Move(tempPartPath, partPath, overwrite: true);
        return true;
    }

    internal string GetResumablePartPath(TrackDto track, string? contentEtag)
    {
        var finalPath = GetTrackTargetPath(track);
        var etagHash = ComputeEtagHash(contentEtag ?? string.Empty);
        return $"{finalPath}.{etagHash}.part";
    }

    private static string ComputeEtagHash(string etag) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(etag))).ToLowerInvariant()[..12];

    public static string NormalizeEtagForStorage(EntityTagHeaderValue? etag)
    {
        if (etag is null) return string.Empty;
        if (etag.IsWeak)
        {
            return $"W/{etag.Tag}";
        }
        return etag.Tag.Trim('"');
    }

    public static string FormatEtagHeader(string? etag)
    {
        if (string.IsNullOrWhiteSpace(etag)) return string.Empty;
        var trimmed = etag.Trim();
        if (IsWeakEtag(trimmed)) return trimmed;
        if (trimmed.Length >= 2 && trimmed[0] == '"' && trimmed[^1] == '"') return trimmed;
        return $"\"{trimmed}\"";
    }

    public static bool IsWeakEtag(string? etag) =>
        !string.IsNullOrWhiteSpace(etag)
        && etag.TrimStart().StartsWith("W/", StringComparison.Ordinal);

    public int EvictAutoCache(long maxAutoCacheBytes)
    {
        lock (_dbLock)
        {
            long current;
            using (var sumCmd = _conn.CreateCommand())
            {
                sumCmd.CommandText = "SELECT COALESCE(SUM(size_bytes), 0) FROM cached_tracks WHERE is_pinned = 0";
                current = Convert.ToInt64(sumCmd.ExecuteScalar());
            }
            if (current <= maxAutoCacheBytes) return 0;

            var candidates = new List<(string Id, long Size)>();
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT track_id, size_bytes
                    FROM cached_tracks
                    WHERE is_pinned = 0
                    ORDER BY last_accessed_at ASC
                    """;
                using var reader = cmd.ExecuteReader();
                while (reader.Read())
                {
                    candidates.Add((reader.GetString(0), reader.GetInt64(1)));
                }
            }

            var evicted = 0;
            foreach (var c in candidates)
            {
                if (current <= maxAutoCacheBytes) break;
                RemoveTrackLocked(c.Id);
                current -= c.Size;
                evicted++;
            }
            return evicted;
        }
    }

    public int EvictCoverCache(long maxCoverCacheBytes)
    {
        lock (_dbLock)
        {
            long current;
            using (var sumCmd = _conn.CreateCommand())
            {
                sumCmd.CommandText = "SELECT COALESCE(SUM(size_bytes), 0) FROM cover_entries";
                current = Convert.ToInt64(sumCmd.ExecuteScalar());
            }
            if (current <= maxCoverCacheBytes) return 0;

            var candidates = new List<(string Key, string Path, long Size)>();
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT cache_key, file_path, size_bytes
                    FROM cover_entries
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
                if (current <= maxCoverCacheBytes) break;
                using (var del = _conn.CreateCommand())
                {
                    del.CommandText = "DELETE FROM cover_entries WHERE cache_key = $key";
                    del.Parameters.AddWithValue("$key", c.Key);
                    del.ExecuteNonQuery();
                }

                const string artistPrefix = "artist:";
                if (c.Key.StartsWith(artistPrefix, StringComparison.Ordinal))
                {
                    var rest = c.Key[artistPrefix.Length..];
                    var lastColon = rest.LastIndexOf(':');
                    if (lastColon > 0 && lastColon < rest.Length - 1)
                    {
                        var artistId = rest[..lastColon];
                        var kind = rest[(lastColon + 1)..];
                        using var delArt = _conn.CreateCommand();
                        delArt.CommandText = "DELETE FROM cached_artist_images WHERE artist_id = $id AND kind = $kind";
                        delArt.Parameters.AddWithValue("$id", artistId);
                        delArt.Parameters.AddWithValue("$kind", kind);
                        delArt.ExecuteNonQuery();
                    }
                }

                if (!IsCoverPathReferencedLocked(c.Path) && File.Exists(c.Path))
                {
                    try { File.Delete(c.Path); } catch { }
                }
                current -= c.Size;
                evicted++;
            }
            return evicted;
        }
    }

    private bool IsCoverPathReferencedLocked(string filePath)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = "SELECT COUNT(*) FROM cover_entries WHERE file_path = $path";
        cmd.Parameters.AddWithValue("$path", filePath);
        return Convert.ToInt64(cmd.ExecuteScalar()) > 0;
    }

    public void ClearCoverCache()
    {
        lock (_dbLock)
        {
            using (var del = _conn.CreateCommand())
            {
                del.CommandText = "DELETE FROM cover_entries; DELETE FROM cached_artist_images;";
                del.ExecuteNonQuery();
            }

            if (Directory.Exists(_coversDir))
            {
                foreach (var file in Directory.EnumerateFiles(_coversDir, "*", SearchOption.AllDirectories))
                {
                    try { File.Delete(file); } catch { }
                }
            }
        }
    }

    public async Task<CachedTrackEntry> DownloadTrackAsync(
        HttpClient http,
        Uri streamUri,
        TrackDto track,
        bool isPinned,
        long maxAutoCacheBytes,
        CancellationToken ct = default)
    {
        var lockEntry = AcquireDownloadLock(track.Id);
        var acquired = false;
        try
        {
            await lockEntry.Semaphore.WaitAsync(ct).ConfigureAwait(false);
            acquired = true;

            var existing = GetValidTrack(track.Id, track.ContentEtag, allowStalePinned: false);
            if (existing is not null)
            {
                if (isPinned && !existing.IsPinned) SetPinned(track.Id, true);
                return existing with { IsPinned = existing.IsPinned || isPinned };
            }

            var finalPath = GetTrackTargetPath(track);
            var partPath = GetResumablePartPath(track, track.ContentEtag);
            CleanupOtherDownloadParts(finalPath, partPath);

            var existingPartBytes = File.Exists(partPath) ? new FileInfo(partPath).Length : 0L;
            using var req = new HttpRequestMessage(HttpMethod.Get, streamUri);
            if (existingPartBytes > 0)
            {
                req.Headers.Range = new RangeHeaderValue(existingPartBytes, null);
                // RFC 9110: If-Range accepts strong ETags only; never send weak ETags there.
                if (!string.IsNullOrEmpty(track.ContentEtag) && !IsWeakEtag(track.ContentEtag))
                {
                    req.Headers.TryAddWithoutValidation("If-Range", FormatEtagHeader(track.ContentEtag));
                }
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
                var append = res.StatusCode == HttpStatusCode.PartialContent
                    && existingPartBytes > 0
                    && res.Content.Headers.ContentRange?.From == existingPartBytes;
                await WriteToFileAsync(res, partPath, append, ct).ConfigureAwait(false);
            }

            File.Move(partPath, finalPath, overwrite: true);
            CleanupOtherDownloadParts(finalPath, keepPartPath: null);

            var finalSize = new FileInfo(finalPath).Length;
            UpsertTracks([track]);
            PutTrack(track.Id, finalPath, finalSize, track.ContentEtag, isPinned);
            EvictAutoCache(maxAutoCacheBytes);

            return GetValidTrack(track.Id, track.ContentEtag, allowStalePinned: true)
                ?? throw new IOException($"Failed to index cached track {track.Id}");
        }
        finally
        {
            if (acquired) lockEntry.Semaphore.Release();
            ReleaseDownloadLock(track.Id, lockEntry);
        }
    }

    private RefCountedLock AcquireDownloadLock(string trackId)
    {
        lock (_downloadLocksGate)
        {
            if (!_downloadLocks.TryGetValue(trackId, out var entry))
            {
                entry = new RefCountedLock();
                _downloadLocks[trackId] = entry;
            }
            entry.RefCount++;
            return entry;
        }
    }

    private void ReleaseDownloadLock(string trackId, RefCountedLock entry)
    {
        var dispose = false;
        lock (_downloadLocksGate)
        {
            entry.RefCount--;
            if (entry.RefCount == 0)
            {
                _downloadLocks.Remove(trackId);
                dispose = true;
            }
        }
        if (dispose) entry.Semaphore.Dispose();
    }

    private void CleanupOtherDownloadParts(string finalPath, string? keepPartPath)
    {
        try
        {
            var fileName = Path.GetFileName(finalPath);
            var prefix = $"{fileName}.";
            foreach (var file in Directory.EnumerateFiles(_tracksDir, $"{prefix}*.part"))
            {
                if (file.EndsWith(".proxy.part", StringComparison.OrdinalIgnoreCase)) continue;
                if (keepPartPath is not null && string.Equals(file, keepPartPath, StringComparison.OrdinalIgnoreCase)) continue;
                try { File.Delete(file); } catch { }
            }
        }
        catch
        {
            // Best-effort cleanup of stale mismatched-ETag .part files.
        }
    }

    internal int ActiveDownloadLockCount
    {
        get { lock (_downloadLocksGate) return _downloadLocks.Count; }
    }

    public void PutLyrics(string trackId, string? content, bool isSynced)
    {
        lock (_dbLock)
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
    }

    public (string? Content, bool IsSynced)? GetLyrics(string trackId)
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT content, is_synced FROM cached_lyrics WHERE track_id = $id";
            cmd.Parameters.AddWithValue("$id", trackId);
            using var reader = cmd.ExecuteReader();
            if (!reader.Read()) return null;
            return (reader.IsDBNull(0) ? null : reader.GetString(0), reader.GetInt32(1) == 1);
        }
    }

    public static string ComputeTranslationCacheKey(string text, string targetLang)
    {
        var bytes = Encoding.UTF8.GetBytes($"{targetLang.Trim().ToLowerInvariant()}::{text}");
        return Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    }

    public string? GetTranslation(string text, string targetLang)
    {
        var key = ComputeTranslationCacheKey(text, targetLang);
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT translated_text FROM cached_translations WHERE cache_key = $key";
            cmd.Parameters.AddWithValue("$key", key);
            return cmd.ExecuteScalar() as string;
        }
    }

    public void PutTranslation(string text, string targetLang, string translatedText)
    {
        var key = ComputeTranslationCacheKey(text, targetLang);
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT OR REPLACE INTO cached_translations (cache_key, target_lang, translated_text, updated_at)
                VALUES ($key, $lang, $text, $now)
                """;
            cmd.Parameters.AddWithValue("$key", key);
            cmd.Parameters.AddWithValue("$lang", targetLang);
            cmd.Parameters.AddWithValue("$text", translatedText);
            cmd.Parameters.AddWithValue("$now", DateTimeOffset.UtcNow.ToString("O"));
            cmd.ExecuteNonQuery();
        }
    }

    public (int LyricsRemoved, int TranslationsRemoved) ClearLyricsAndTranslationCache()
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            int lyricsRemoved;
            using (var cmd = _conn.CreateCommand())
            {
                cmd.Transaction = tx;
                cmd.CommandText = "DELETE FROM cached_lyrics";
                lyricsRemoved = cmd.ExecuteNonQuery();
            }
            int translationsRemoved;
            using (var cmd = _conn.CreateCommand())
            {
                cmd.Transaction = tx;
                cmd.CommandText = "DELETE FROM cached_translations";
                translationsRemoved = cmd.ExecuteNonQuery();
            }
            tx.Commit();
            return (lyricsRemoved, translationsRemoved);
        }
    }

    public string? GetCachedCoverPath(string? coverHash, string size = "thumb")
    {
        if (!IsValidCoverHash(coverHash)) return null;
        var safeSize = size == "full" ? "full" : "thumb";
        var fullPath = Path.Combine(_coversDir, safeSize, $"{coverHash}.webp");
        var key = $"{coverHash}:{safeSize}";

        lock (_dbLock)
        {
            if (!File.Exists(fullPath)) return null;
            TouchCoverEntryLocked(key, fullPath);
            return fullPath;
        }
    }

    public async Task<string?> SaveCoverBytesAsync(
        string? coverHash,
        string size,
        byte[] bytes,
        long maxCoverCacheBytes = DefaultMaxCoverCacheBytes,
        CancellationToken ct = default)
    {
        if (!IsValidCoverHash(coverHash) || bytes.Length == 0) return null;
        var safeSize = size == "full" ? "full" : "thumb";
        var dir = Path.Combine(_coversDir, safeSize);
        Directory.CreateDirectory(dir);
        var finalPath = Path.Combine(dir, $"{coverHash}.webp");
        var tmpPath = $"{finalPath}.{Guid.NewGuid():N}.tmp";
        await File.WriteAllBytesAsync(tmpPath, bytes, ct).ConfigureAwait(false);
        File.Move(tmpPath, finalPath, overwrite: true);

        var key = $"{coverHash}:{safeSize}";
        lock (_dbLock)
        {
            UpsertCoverEntryLocked(key, finalPath, bytes.Length);
        }
        EvictCoverCache(maxCoverCacheBytes);
        return finalPath;
    }

    public string? GetCachedArtistImagePath(string artistId, string kind, string sourceUrl)
    {
        if (string.IsNullOrWhiteSpace(artistId) || string.IsNullOrWhiteSpace(sourceUrl)) return null;
        lock (_dbLock)
        {
            string? path = null;
            string? cachedUrl = null;
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT source_url, local_file_path
                    FROM cached_artist_images
                    WHERE artist_id = $id AND kind = $kind
                    """;
                cmd.Parameters.AddWithValue("$id", artistId);
                cmd.Parameters.AddWithValue("$kind", kind);
                using var reader = cmd.ExecuteReader();
                if (!reader.Read()) return null;
                cachedUrl = reader.GetString(0);
                path = reader.GetString(1);
            }

            if (!string.Equals(cachedUrl, sourceUrl, StringComparison.Ordinal) || string.IsNullOrEmpty(path) || !File.Exists(path))
            {
                return null;
            }

            var now = DateTimeOffset.UtcNow.ToString("O");
            using (var touch = _conn.CreateCommand())
            {
                touch.CommandText = "UPDATE cached_artist_images SET last_accessed_at = $now WHERE artist_id = $id AND kind = $kind";
                touch.Parameters.AddWithValue("$now", now);
                touch.Parameters.AddWithValue("$id", artistId);
                touch.Parameters.AddWithValue("$kind", kind);
                touch.ExecuteNonQuery();
            }

            TouchCoverEntryLocked($"artist:{artistId}:{kind}", path);
            return path;
        }
    }

    public async Task<string?> SaveArtistImageBytesAsync(
        string artistId,
        string kind,
        string sourceUrl,
        byte[] bytes,
        string extension,
        long maxCoverCacheBytes = DefaultMaxCoverCacheBytes,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(artistId) || bytes.Length == 0) return null;
        Directory.CreateDirectory(_artistImagesDir);

        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sourceUrl))).ToLowerInvariant();
        var safeExt = extension is ".png" or ".webp" or ".jpg" or ".jpeg" ? extension : ".jpg";
        var finalPath = Path.Combine(_artistImagesDir, $"{hash}{safeExt}");
        var tmpPath = $"{finalPath}.{Guid.NewGuid():N}.tmp";
        await File.WriteAllBytesAsync(tmpPath, bytes, ct).ConfigureAwait(false);
        File.Move(tmpPath, finalPath, overwrite: true);

        var now = DateTimeOffset.UtcNow.ToString("O");
        string? previousPath = null;
        lock (_dbLock)
        {
            using (var oldCmd = _conn.CreateCommand())
            {
                oldCmd.CommandText = "SELECT local_file_path FROM cached_artist_images WHERE artist_id = $id AND kind = $kind";
                oldCmd.Parameters.AddWithValue("$id", artistId);
                oldCmd.Parameters.AddWithValue("$kind", kind);
                previousPath = oldCmd.ExecuteScalar() as string;
            }

            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT OR REPLACE INTO cached_artist_images (artist_id, kind, source_url, local_file_path, size_bytes, last_accessed_at)
                VALUES ($id, $kind, $url, $path, $size, $now)
                """;
            cmd.Parameters.AddWithValue("$id", artistId);
            cmd.Parameters.AddWithValue("$kind", kind);
            cmd.Parameters.AddWithValue("$url", sourceUrl);
            cmd.Parameters.AddWithValue("$path", finalPath);
            cmd.Parameters.AddWithValue("$size", bytes.Length);
            cmd.Parameters.AddWithValue("$now", now);
            cmd.ExecuteNonQuery();

            UpsertCoverEntryLocked($"artist:{artistId}:{kind}", finalPath, bytes.Length);

            if (!string.IsNullOrEmpty(previousPath)
                && !string.Equals(previousPath, finalPath, StringComparison.OrdinalIgnoreCase)
                && !IsCoverPathReferencedLocked(previousPath)
                && File.Exists(previousPath))
            {
                try { File.Delete(previousPath); } catch { }
            }
        }
        EvictCoverCache(maxCoverCacheBytes);
        return finalPath;
    }

    private void UpsertCoverEntryLocked(string key, string filePath, long sizeBytes)
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = """
            INSERT OR REPLACE INTO cover_entries (cache_key, file_path, size_bytes, last_accessed_at)
            VALUES ($key, $path, $size, $now)
            """;
        cmd.Parameters.AddWithValue("$key", key);
        cmd.Parameters.AddWithValue("$path", filePath);
        cmd.Parameters.AddWithValue("$size", sizeBytes);
        cmd.Parameters.AddWithValue("$now", DateTimeOffset.UtcNow.ToString("O"));
        cmd.ExecuteNonQuery();
    }

    private void TouchCoverEntryLocked(string key, string filePath)
    {
        long size = 0;
        try { size = new FileInfo(filePath).Length; } catch { }
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = """
            INSERT INTO cover_entries (cache_key, file_path, size_bytes, last_accessed_at)
            VALUES ($key, $path, $size, $now)
            ON CONFLICT(cache_key) DO UPDATE SET
                last_accessed_at = excluded.last_accessed_at,
                file_path = excluded.file_path,
                size_bytes = excluded.size_bytes
            """;
        cmd.Parameters.AddWithValue("$key", key);
        cmd.Parameters.AddWithValue("$path", filePath);
        cmd.Parameters.AddWithValue("$size", size);
        cmd.Parameters.AddWithValue("$now", DateTimeOffset.UtcNow.ToString("O"));
        cmd.ExecuteNonQuery();
    }

    private static bool IsValidCoverHash(string? hash) =>
        hash is { Length: 64 } && hash.All(Uri.IsHexDigit);

    public void EnqueuePendingOp(string opType, string payloadJson)
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "INSERT INTO pending_ops (op_type, payload_json, created_at) VALUES ($type, $payload, $now)";
            cmd.Parameters.AddWithValue("$type", opType);
            cmd.Parameters.AddWithValue("$payload", payloadJson);
            cmd.Parameters.AddWithValue("$now", DateTimeOffset.UtcNow.ToString("O"));
            cmd.ExecuteNonQuery();
        }
    }

    public IReadOnlyList<PendingOpEntry> GetPendingOps()
    {
        lock (_dbLock)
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
    }

    public int GetPendingOpCount()
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM pending_ops";
            return Convert.ToInt32(cmd.ExecuteScalar());
        }
    }

    public void DeletePendingOp(long id)
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "DELETE FROM pending_ops WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", id);
            cmd.ExecuteNonQuery();
        }
    }

    /// <summary>
    /// Removes stale queued like mutations for <paramref name="trackId"/> after an online like update succeeds.
    /// </summary>
    public int RemovePendingOpsForLike(string trackId)
    {
        if (string.IsNullOrEmpty(trackId)) return 0;
        lock (_dbLock)
        {
            return DeleteMatchingPendingOpsLocked("TrackId", trackId, ["set_like"]);
        }
    }

    /// <summary>
    /// Removes stale queued playlist mutations for <paramref name="playlistId"/> after an online action succeeds.
    /// Optionally limits removal to specific <paramref name="opTypes"/>.
    /// </summary>
    public int RemovePendingOpsForPlaylist(string playlistId, IReadOnlyCollection<string>? opTypes = null)
    {
        if (string.IsNullOrEmpty(playlistId)) return 0;
        var allowed = opTypes is { Count: > 0 }
            ? opTypes.ToHashSet(StringComparer.Ordinal)
            : new HashSet<string>(["playlist_update", "playlist_delete", "playlist_replace_tracks"], StringComparer.Ordinal);
        lock (_dbLock)
        {
            return DeleteMatchingPendingOpsLocked("PlaylistId", playlistId, allowed);
        }
    }

    private int DeleteMatchingPendingOpsLocked(string jsonPropertyName, string targetId, IReadOnlyCollection<string> opTypes)
    {
        var idsToDelete = new List<long>();
        using (var cmd = _conn.CreateCommand())
        {
            cmd.CommandText = "SELECT id, op_type, payload_json FROM pending_ops ORDER BY id ASC";
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                var id = reader.GetInt64(0);
                var opType = reader.GetString(1);
                if (!opTypes.Contains(opType)) continue;
                var json = reader.GetString(2);
                try
                {
                    using var doc = JsonDocument.Parse(json);
                    if (doc.RootElement.TryGetProperty(jsonPropertyName, out var prop)
                        && string.Equals(prop.GetString(), targetId, StringComparison.Ordinal))
                    {
                        idsToDelete.Add(id);
                    }
                }
                catch
                {
                    // Skip malformed payload.
                }
            }
        }

        if (idsToDelete.Count == 0) return 0;

        using var tx = _conn.BeginTransaction();
        using var del = _conn.CreateCommand();
        del.Transaction = tx;
        del.CommandText = "DELETE FROM pending_ops WHERE id = $id";
        var pId = del.Parameters.Add("$id", SqliteType.Integer);
        foreach (var id in idsToDelete)
        {
            pId.Value = id;
            del.ExecuteNonQuery();
        }
        tx.Commit();
        return idsToDelete.Count;
    }

    public string? GetSyncValue(string key)
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT value FROM sync_state WHERE key = $key";
            cmd.Parameters.AddWithValue("$key", key);
            return cmd.ExecuteScalar() as string;
        }
    }

    public void SetSyncValue(string key, string value)
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "INSERT OR REPLACE INTO sync_state (key, value) VALUES ($key, $value)";
            cmd.Parameters.AddWithValue("$key", key);
            cmd.Parameters.AddWithValue("$value", value);
            cmd.ExecuteNonQuery();
        }
    }

    public void ApplySyncDelta(SyncResponseDto delta) => ApplySyncDelta(delta, albums: null, artists: null);

    public void ApplySyncDelta(
        SyncResponseDto delta,
        IReadOnlyList<AlbumDto>? albums,
        IReadOnlyList<ArtistDto>? artists)
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            foreach (var t in delta.Tracks) UpsertTrackLocked(t, tx);

            using (var resetLikes = _conn.CreateCommand())
            {
                resetLikes.Transaction = tx;
                resetLikes.CommandText = "UPDATE tracks SET is_liked = 0";
                resetLikes.ExecuteNonQuery();
            }
            using (var setLike = _conn.CreateCommand())
            {
                setLike.Transaction = tx;
                setLike.CommandText = "UPDATE tracks SET is_liked = 1 WHERE id = $id";
                var p = setLike.Parameters.Add("$id", SqliteType.Text);
                foreach (var id in delta.Likes)
                {
                    p.Value = id;
                    setLike.ExecuteNonQuery();
                }
            }

            ReplacePlaylistsLocked(delta.Playlists, tx);
            if (albums is not null) UpsertAlbumsLocked(albums, replaceAll: true, tx);
            if (artists is not null) UpsertArtistsLocked(artists, replaceAll: true, tx);
            ReapplyPendingOpsLocked(tx);

            using (var cursor = _conn.CreateCommand())
            {
                cursor.Transaction = tx;
                cursor.CommandText = "INSERT OR REPLACE INTO sync_state (key, value) VALUES ('last_sync_at', $val)";
                cursor.Parameters.AddWithValue("$val", delta.ServerTime);
                cursor.ExecuteNonQuery();
            }

            tx.Commit();
        }
    }

    private void ReapplyPendingOpsLocked(SqliteTransaction tx)
    {
        var ops = new List<(string OpType, string PayloadJson)>();
        using (var cmd = _conn.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "SELECT op_type, payload_json FROM pending_ops ORDER BY id ASC";
            using var reader = cmd.ExecuteReader();
            while (reader.Read()) ops.Add((reader.GetString(0), reader.GetString(1)));
        }

        foreach (var (opType, json) in ops)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;
                switch (opType)
                {
                    case "set_like":
                        if (root.TryGetProperty("TrackId", out var lid) && root.TryGetProperty("Liked", out var lval))
                        {
                            using var cmd = _conn.CreateCommand();
                            cmd.Transaction = tx;
                            cmd.CommandText = "UPDATE tracks SET is_liked = $liked WHERE id = $id";
                            cmd.Parameters.AddWithValue("$liked", lval.GetBoolean() ? 1 : 0);
                            cmd.Parameters.AddWithValue("$id", lid.GetString() ?? string.Empty);
                            cmd.ExecuteNonQuery();
                        }
                        break;
                    case "playlist_update":
                        if (root.TryGetProperty("PlaylistId", out var uid))
                        {
                            var name = root.TryGetProperty("Name", out var np) ? np.GetString() : null;
                            var desc = root.TryGetProperty("Description", out var dp) ? dp.GetString() : null;
                            if (name is not null)
                            {
                                using var cmd = _conn.CreateCommand();
                                cmd.Transaction = tx;
                                cmd.CommandText = "UPDATE playlists SET name = $name WHERE id = $id";
                                cmd.Parameters.AddWithValue("$name", name);
                                cmd.Parameters.AddWithValue("$id", uid.GetString() ?? string.Empty);
                                cmd.ExecuteNonQuery();
                            }
                            if (desc is not null)
                            {
                                using var cmd = _conn.CreateCommand();
                                cmd.Transaction = tx;
                                cmd.CommandText = "UPDATE playlists SET description = $desc WHERE id = $id";
                                cmd.Parameters.AddWithValue("$desc", desc);
                                cmd.Parameters.AddWithValue("$id", uid.GetString() ?? string.Empty);
                                cmd.ExecuteNonQuery();
                            }
                        }
                        break;
                    case "playlist_delete":
                        if (root.TryGetProperty("PlaylistId", out var did))
                        {
                            var pid = did.GetString() ?? string.Empty;
                            using var delPt = _conn.CreateCommand();
                            delPt.Transaction = tx;
                            delPt.CommandText = "DELETE FROM playlist_tracks WHERE playlist_id = $pid";
                            delPt.Parameters.AddWithValue("$pid", pid);
                            delPt.ExecuteNonQuery();
                            using var del = _conn.CreateCommand();
                            del.Transaction = tx;
                            del.CommandText = "DELETE FROM playlists WHERE id = $pid";
                            del.Parameters.AddWithValue("$pid", pid);
                            del.ExecuteNonQuery();
                        }
                        break;
                    case "playlist_replace_tracks":
                        if (root.TryGetProperty("PlaylistId", out var rpid)
                            && root.TryGetProperty("TrackIds", out var rtids)
                            && rtids.ValueKind == JsonValueKind.Array)
                        {
                            var pid = rpid.GetString() ?? string.Empty;
                            var ids = rtids.EnumerateArray()
                                .Select(el => el.GetString())
                                .Where(s => !string.IsNullOrEmpty(s))
                                .Select(s => s!)
                                .ToList();
                            using (var delPt = _conn.CreateCommand())
                            {
                                delPt.Transaction = tx;
                                delPt.CommandText = "DELETE FROM playlist_tracks WHERE playlist_id = $pid";
                                delPt.Parameters.AddWithValue("$pid", pid);
                                delPt.ExecuteNonQuery();
                            }
                            using (var ins = _conn.CreateCommand())
                            {
                                ins.Transaction = tx;
                                ins.CommandText = "INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES ($pid, $tid, $pos)";
                                var pPid = ins.Parameters.Add("$pid", SqliteType.Text);
                                var pTid = ins.Parameters.Add("$tid", SqliteType.Text);
                                var pPos = ins.Parameters.Add("$pos", SqliteType.Integer);
                                pPid.Value = pid;
                                for (var i = 0; i < ids.Count; i++)
                                {
                                    pTid.Value = ids[i];
                                    pPos.Value = i;
                                    ins.ExecuteNonQuery();
                                }
                            }
                            using (var upd = _conn.CreateCommand())
                            {
                                upd.Transaction = tx;
                                upd.CommandText = "UPDATE playlists SET track_count = $cnt WHERE id = $pid";
                                upd.Parameters.AddWithValue("$cnt", ids.Count);
                                upd.Parameters.AddWithValue("$pid", pid);
                                upd.ExecuteNonQuery();
                            }
                        }
                        break;
                }
            }
            catch
            {
                // Ignore malformed queued op payload.
            }
        }
    }

    private void ReapplyPendingLikeOpsLocked(SqliteTransaction tx)
    {
        var likeOps = new List<string>();
        using (var cmd = _conn.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "SELECT payload_json FROM pending_ops WHERE op_type = 'set_like' ORDER BY id ASC";
            using var reader = cmd.ExecuteReader();
            while (reader.Read()) likeOps.Add(reader.GetString(0));
        }

        foreach (var json in likeOps)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;
                if (root.TryGetProperty("TrackId", out var lid) && root.TryGetProperty("Liked", out var lval))
                {
                    using var cmd = _conn.CreateCommand();
                    cmd.Transaction = tx;
                    cmd.CommandText = "UPDATE tracks SET is_liked = $liked WHERE id = $id";
                    cmd.Parameters.AddWithValue("$liked", lval.GetBoolean() ? 1 : 0);
                    cmd.Parameters.AddWithValue("$id", lid.GetString() ?? string.Empty);
                    cmd.ExecuteNonQuery();
                }
            }
            catch
            {
                // Ignore malformed queued op payload.
            }
        }
    }

    public void UpsertTracks(IReadOnlyList<TrackDto> tracks)
    {
        if (tracks.Count == 0) return;
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            foreach (var t in tracks) UpsertTrackLocked(t, tx);
            ReapplyPendingLikeOpsLocked(tx);
            tx.Commit();
        }
    }

    public void SetLocalLike(string trackId, bool liked)
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "UPDATE tracks SET is_liked = $liked WHERE id = $id";
            cmd.Parameters.AddWithValue("$liked", liked ? 1 : 0);
            cmd.Parameters.AddWithValue("$id", trackId);
            cmd.ExecuteNonQuery();
        }
    }

    public void UpsertAlbums(IReadOnlyList<AlbumDto> albums, bool replaceAll = false)
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            UpsertAlbumsLocked(albums, replaceAll, tx);
            tx.Commit();
        }
    }

    private void UpsertAlbumsLocked(IReadOnlyList<AlbumDto> albums, bool replaceAll, SqliteTransaction tx)
    {
        if (replaceAll)
        {
            using var clear = _conn.CreateCommand();
            clear.Transaction = tx;
            clear.CommandText = "DELETE FROM albums";
            clear.ExecuteNonQuery();
        }

        using var cmd = _conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            INSERT INTO albums (id, title, album_artist, album_artist_id, year, cover_hash, track_count, total_duration_sec, updated_at)
            VALUES ($id, $title, $artist, $artistId, $year, $cover, $count, $dur, $updated)
            ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                album_artist = excluded.album_artist,
                album_artist_id = COALESCE(excluded.album_artist_id, albums.album_artist_id),
                year = excluded.year,
                cover_hash = excluded.cover_hash,
                track_count = excluded.track_count,
                total_duration_sec = excluded.total_duration_sec,
                updated_at = excluded.updated_at
            """;
        var pId = cmd.Parameters.Add("$id", SqliteType.Text);
        var pTitle = cmd.Parameters.Add("$title", SqliteType.Text);
        var pArtist = cmd.Parameters.Add("$artist", SqliteType.Text);
        var pArtistId = cmd.Parameters.Add("$artistId", SqliteType.Text);
        var pYear = cmd.Parameters.Add("$year", SqliteType.Integer);
        var pCover = cmd.Parameters.Add("$cover", SqliteType.Text);
        var pCount = cmd.Parameters.Add("$count", SqliteType.Integer);
        var pDur = cmd.Parameters.Add("$dur", SqliteType.Real);
        var pUpdated = cmd.Parameters.Add("$updated", SqliteType.Text);

        foreach (var a in albums)
        {
            pId.Value = a.Id;
            pTitle.Value = a.Title;
            pArtist.Value = a.AlbumArtist;
            pArtistId.Value = (object?)a.AlbumArtistId ?? DBNull.Value;
            pYear.Value = (object?)a.Year ?? DBNull.Value;
            pCover.Value = (object?)a.CoverHash ?? DBNull.Value;
            pCount.Value = a.TrackCount;
            pDur.Value = a.TotalDurationSec;
            pUpdated.Value = a.UpdatedAt;
            cmd.ExecuteNonQuery();
        }
    }

    public void UpsertAlbumDetail(AlbumDetailDto detail)
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            using (var cmd = _conn.CreateCommand())
            {
                cmd.Transaction = tx;
                cmd.CommandText = """
                    INSERT INTO albums (id, title, album_artist, album_artist_id, year, cover_hash, track_count, total_duration_sec, updated_at)
                    VALUES ($id, $title, $artist, $artistId, $year, $cover, $count, $dur, $updated)
                    ON CONFLICT(id) DO UPDATE SET
                        title = excluded.title,
                        album_artist = excluded.album_artist,
                        album_artist_id = COALESCE(excluded.album_artist_id, albums.album_artist_id),
                        year = COALESCE(excluded.year, albums.year),
                        cover_hash = COALESCE(excluded.cover_hash, albums.cover_hash),
                        track_count = excluded.track_count,
                        total_duration_sec = excluded.total_duration_sec,
                        updated_at = excluded.updated_at
                    """;
                cmd.Parameters.AddWithValue("$id", detail.Id);
                cmd.Parameters.AddWithValue("$title", detail.Title);
                cmd.Parameters.AddWithValue("$artist", detail.AlbumArtist);
                cmd.Parameters.AddWithValue("$artistId", (object?)detail.AlbumArtistId ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$year", (object?)detail.Year ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$cover", (object?)detail.CoverHash ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$count", detail.TrackCount);
                cmd.Parameters.AddWithValue("$dur", detail.TotalDurationSec);
                cmd.Parameters.AddWithValue("$updated", detail.UpdatedAt);
                cmd.ExecuteNonQuery();
            }
            foreach (var t in detail.Tracks) UpsertTrackLocked(t, tx);
            ReapplyPendingLikeOpsLocked(tx);
            tx.Commit();
        }
    }

    public void UpsertArtists(IReadOnlyList<ArtistDto> artists, bool replaceAll = false)
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            UpsertArtistsLocked(artists, replaceAll, tx);
            tx.Commit();
        }
    }

    private void UpsertArtistsLocked(IReadOnlyList<ArtistDto> artists, bool replaceAll, SqliteTransaction tx)
    {
        if (replaceAll)
        {
            var keepIds = artists.Select(a => a.Id).ToHashSet(StringComparer.Ordinal);
            var existingIds = new List<string>();
            using (var read = _conn.CreateCommand())
            {
                read.Transaction = tx;
                read.CommandText = "SELECT id FROM artists";
                using var reader = read.ExecuteReader();
                while (reader.Read()) existingIds.Add(reader.GetString(0));
            }
            foreach (var id in existingIds.Where(id => !keepIds.Contains(id)))
            {
                using var del = _conn.CreateCommand();
                del.Transaction = tx;
                del.CommandText = "DELETE FROM artists WHERE id = $id";
                del.Parameters.AddWithValue("$id", id);
                del.ExecuteNonQuery();
            }
        }

        using var cmd = _conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            INSERT INTO artists (id, name, thumb_url, banner_url, genre, album_count, track_count, updated_at, cover_hash)
            VALUES ($id, $name, $thumb, $banner, $genre, $albums, $tracks, $updated, $cover)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                thumb_url = COALESCE(excluded.thumb_url, artists.thumb_url),
                banner_url = COALESCE(excluded.banner_url, artists.banner_url),
                genre = COALESCE(excluded.genre, artists.genre),
                album_count = excluded.album_count,
                track_count = excluded.track_count,
                updated_at = excluded.updated_at,
                cover_hash = COALESCE(excluded.cover_hash, artists.cover_hash)
            """;
        var pId = cmd.Parameters.Add("$id", SqliteType.Text);
        var pName = cmd.Parameters.Add("$name", SqliteType.Text);
        var pThumb = cmd.Parameters.Add("$thumb", SqliteType.Text);
        var pBanner = cmd.Parameters.Add("$banner", SqliteType.Text);
        var pGenre = cmd.Parameters.Add("$genre", SqliteType.Text);
        var pAlbums = cmd.Parameters.Add("$albums", SqliteType.Integer);
        var pTracks = cmd.Parameters.Add("$tracks", SqliteType.Integer);
        var pUpdated = cmd.Parameters.Add("$updated", SqliteType.Text);
        var pCover = cmd.Parameters.Add("$cover", SqliteType.Text);

        foreach (var a in artists)
        {
            pId.Value = a.Id;
            pName.Value = a.Name;
            pThumb.Value = (object?)a.ThumbUrl ?? DBNull.Value;
            pBanner.Value = (object?)a.BannerUrl ?? DBNull.Value;
            pGenre.Value = (object?)a.Genre ?? DBNull.Value;
            pAlbums.Value = a.AlbumCount;
            pTracks.Value = a.TrackCount;
            pUpdated.Value = a.UpdatedAt;
            pCover.Value = (object?)a.CoverHash ?? DBNull.Value;
            cmd.ExecuteNonQuery();
        }
    }

    public void UpsertArtistDetail(ArtistDetailDto detail)
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            using (var cmd = _conn.CreateCommand())
            {
                cmd.Transaction = tx;
                cmd.CommandText = """
                    INSERT INTO artists (id, name, thumb_url, banner_url, genre, bio_en, bio_ru, album_count, track_count, updated_at, cover_hash)
                    VALUES ($id, $name, $thumb, $banner, $genre, $bioEn, $bioRu, $albums, $tracks, $updated, $cover)
                    ON CONFLICT(id) DO UPDATE SET
                        name = excluded.name,
                        updated_at = excluded.updated_at,
                        thumb_url = COALESCE(excluded.thumb_url, artists.thumb_url),
                        banner_url = COALESCE(excluded.banner_url, artists.banner_url),
                        genre = COALESCE(excluded.genre, artists.genre),
                        bio_en = COALESCE(excluded.bio_en, artists.bio_en),
                        bio_ru = COALESCE(excluded.bio_ru, artists.bio_ru),
                        cover_hash = COALESCE(excluded.cover_hash, artists.cover_hash)
                    """;
                cmd.Parameters.AddWithValue("$id", detail.Id);
                cmd.Parameters.AddWithValue("$name", detail.Name);
                cmd.Parameters.AddWithValue("$thumb", (object?)detail.ThumbUrl ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$banner", (object?)detail.BannerUrl ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$genre", (object?)detail.Genre ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$bioEn", (object?)detail.BioEn ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$bioRu", (object?)detail.BioRu ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$albums", detail.Albums.Count);
                cmd.Parameters.AddWithValue("$tracks", detail.Tracks.Count);
                cmd.Parameters.AddWithValue("$updated", detail.UpdatedAt);
                cmd.Parameters.AddWithValue("$cover", (object?)detail.CoverHash ?? DBNull.Value);
                cmd.ExecuteNonQuery();
            }
            foreach (var t in detail.Tracks) UpsertTrackLocked(t, tx);
            ReapplyPendingLikeOpsLocked(tx);

            if (detail.Albums.Count > 0)
            {
                using var albCmd = _conn.CreateCommand();
                albCmd.Transaction = tx;
                // Keep global album track_count/total_duration_sec intact because artist detail returns artist-scoped counts.
                albCmd.CommandText = """
                    INSERT INTO albums (id, title, album_artist, album_artist_id, year, cover_hash, track_count, total_duration_sec, updated_at)
                    VALUES ($id, $title, $artist, $artistId, $year, $cover, $count, $dur, $updated)
                    ON CONFLICT(id) DO UPDATE SET
                        title = excluded.title,
                        album_artist = excluded.album_artist,
                        album_artist_id = COALESCE(excluded.album_artist_id, albums.album_artist_id),
                        year = COALESCE(excluded.year, albums.year),
                        cover_hash = COALESCE(excluded.cover_hash, albums.cover_hash),
                        updated_at = excluded.updated_at
                    """;
                var pId = albCmd.Parameters.Add("$id", SqliteType.Text);
                var pTitle = albCmd.Parameters.Add("$title", SqliteType.Text);
                var pArtist = albCmd.Parameters.Add("$artist", SqliteType.Text);
                var pArtistId = albCmd.Parameters.Add("$artistId", SqliteType.Text);
                var pYear = albCmd.Parameters.Add("$year", SqliteType.Integer);
                var pCover = albCmd.Parameters.Add("$cover", SqliteType.Text);
                var pCount = albCmd.Parameters.Add("$count", SqliteType.Integer);
                var pDur = albCmd.Parameters.Add("$dur", SqliteType.Real);
                var pUpdated = albCmd.Parameters.Add("$updated", SqliteType.Text);

                foreach (var a in detail.Albums)
                {
                    pId.Value = a.Id;
                    pTitle.Value = a.Title;
                    pArtist.Value = a.AlbumArtist;
                    pArtistId.Value = (object?)a.AlbumArtistId ?? DBNull.Value;
                    pYear.Value = (object?)a.Year ?? DBNull.Value;
                    pCover.Value = (object?)a.CoverHash ?? DBNull.Value;
                    pCount.Value = a.TrackCount;
                    pDur.Value = a.TotalDurationSec;
                    pUpdated.Value = a.UpdatedAt;
                    albCmd.ExecuteNonQuery();
                }
            }
            tx.Commit();
        }
    }

    public void UpsertArtistInfo(ArtistInfoDto info)
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                UPDATE artists SET
                    thumb_url = COALESCE($thumb, thumb_url),
                    banner_url = COALESCE($banner, banner_url),
                    genre = COALESCE($genre, genre),
                    bio_en = COALESCE($bioEn, bio_en),
                    bio_ru = COALESCE($bioRu, bio_ru)
                WHERE id = $id
                """;
            cmd.Parameters.AddWithValue("$id", info.Id);
            cmd.Parameters.AddWithValue("$thumb", (object?)info.ThumbUrl ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$banner", (object?)info.BannerUrl ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$genre", (object?)info.Genre ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$bioEn", (object?)info.BioEn ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$bioRu", (object?)info.BioRu ?? DBNull.Value);
            cmd.ExecuteNonQuery();
        }
    }

    public void UpsertPlaylists(IReadOnlyList<PlaylistDto> playlists)
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            ReplacePlaylistsLocked(playlists, tx);
            tx.Commit();
        }
    }

    public void UpsertPlaylist(PlaylistDto playlist)
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT OR REPLACE INTO playlists (id, name, description, cover_hash, track_count, created_at, updated_at)
                VALUES ($id, $name, $desc, $cover, $count, $created, $updated)
                """;
            cmd.Parameters.AddWithValue("$id", playlist.Id);
            cmd.Parameters.AddWithValue("$name", playlist.Name);
            cmd.Parameters.AddWithValue("$desc", playlist.Description);
            cmd.Parameters.AddWithValue("$cover", (object?)playlist.CoverHash ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$count", playlist.TrackCount);
            cmd.Parameters.AddWithValue("$created", playlist.CreatedAt);
            cmd.Parameters.AddWithValue("$updated", playlist.UpdatedAt);
            cmd.ExecuteNonQuery();
        }
    }

    public void UpsertPlaylistDetail(PlaylistDetailDto detail)
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            using (var cmd = _conn.CreateCommand())
            {
                cmd.Transaction = tx;
                cmd.CommandText = """
                    INSERT OR REPLACE INTO playlists (id, name, description, cover_hash, track_count, created_at, updated_at)
                    VALUES ($id, $name, $desc, $cover, $count, $created, $updated)
                    """;
                cmd.Parameters.AddWithValue("$id", detail.Id);
                cmd.Parameters.AddWithValue("$name", detail.Name);
                cmd.Parameters.AddWithValue("$desc", detail.Description);
                cmd.Parameters.AddWithValue("$cover", (object?)detail.CoverHash ?? DBNull.Value);
                cmd.Parameters.AddWithValue("$count", detail.Tracks.Count);
                cmd.Parameters.AddWithValue("$created", detail.CreatedAt);
                cmd.Parameters.AddWithValue("$updated", detail.UpdatedAt);
                cmd.ExecuteNonQuery();
            }

            foreach (var t in detail.Tracks) UpsertTrackLocked(t, tx);

            using (var del = _conn.CreateCommand())
            {
                del.Transaction = tx;
                del.CommandText = "DELETE FROM playlist_tracks WHERE playlist_id = $pid";
                del.Parameters.AddWithValue("$pid", detail.Id);
                del.ExecuteNonQuery();
            }

            using (var ins = _conn.CreateCommand())
            {
                ins.Transaction = tx;
                ins.CommandText = "INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES ($pid, $tid, $pos)";
                var pPid = ins.Parameters.Add("$pid", SqliteType.Text);
                var pTid = ins.Parameters.Add("$tid", SqliteType.Text);
                var pPos = ins.Parameters.Add("$pos", SqliteType.Integer);
                pPid.Value = detail.Id;
                for (var i = 0; i < detail.Tracks.Count; i++)
                {
                    pTid.Value = detail.Tracks[i].Id;
                    pPos.Value = i;
                    ins.ExecuteNonQuery();
                }
            }

            ReapplyPendingOpsLocked(tx);
            tx.Commit();
        }
    }

    public void ReplaceLocalPlaylistTracks(string playlistId, IReadOnlyList<string> trackIds)
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            using (var del = _conn.CreateCommand())
            {
                del.Transaction = tx;
                del.CommandText = "DELETE FROM playlist_tracks WHERE playlist_id = $pid";
                del.Parameters.AddWithValue("$pid", playlistId);
                del.ExecuteNonQuery();
            }
            using (var ins = _conn.CreateCommand())
            {
                ins.Transaction = tx;
                ins.CommandText = "INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES ($pid, $tid, $pos)";
                var pPid = ins.Parameters.Add("$pid", SqliteType.Text);
                var pTid = ins.Parameters.Add("$tid", SqliteType.Text);
                var pPos = ins.Parameters.Add("$pos", SqliteType.Integer);
                pPid.Value = playlistId;
                for (var i = 0; i < trackIds.Count; i++)
                {
                    pTid.Value = trackIds[i];
                    pPos.Value = i;
                    ins.ExecuteNonQuery();
                }
            }
            using (var upd = _conn.CreateCommand())
            {
                upd.Transaction = tx;
                upd.CommandText = "UPDATE playlists SET track_count = $cnt, updated_at = $now WHERE id = $pid";
                upd.Parameters.AddWithValue("$cnt", trackIds.Count);
                upd.Parameters.AddWithValue("$now", DateTimeOffset.UtcNow.ToString("O"));
                upd.Parameters.AddWithValue("$pid", playlistId);
                upd.ExecuteNonQuery();
            }
            tx.Commit();
        }
    }

    public void UpdateLocalPlaylistMeta(string playlistId, string? name, string? description)
    {
        lock (_dbLock)
        {
            var now = DateTimeOffset.UtcNow.ToString("O");
            if (name is not null)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = "UPDATE playlists SET name = $name, updated_at = $now WHERE id = $pid";
                cmd.Parameters.AddWithValue("$name", name);
                cmd.Parameters.AddWithValue("$now", now);
                cmd.Parameters.AddWithValue("$pid", playlistId);
                cmd.ExecuteNonQuery();
            }
            if (description is not null)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = "UPDATE playlists SET description = $desc, updated_at = $now WHERE id = $pid";
                cmd.Parameters.AddWithValue("$desc", description);
                cmd.Parameters.AddWithValue("$now", now);
                cmd.Parameters.AddWithValue("$pid", playlistId);
                cmd.ExecuteNonQuery();
            }
        }
    }

    public bool IsPlaylistCompleteLocally(string playlistId, int expectedTrackCount)
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id = $pid";
            cmd.Parameters.AddWithValue("$pid", playlistId);
            var storedRows = Convert.ToInt32(cmd.ExecuteScalar());
            return storedRows == expectedTrackCount;
        }
    }

    public void RemoveLocalPlaylist(string playlistId)
    {
        lock (_dbLock)
        {
            using var tx = _conn.BeginTransaction();
            using (var delTracks = _conn.CreateCommand())
            {
                delTracks.Transaction = tx;
                delTracks.CommandText = "DELETE FROM playlist_tracks WHERE playlist_id = $pid";
                delTracks.Parameters.AddWithValue("$pid", playlistId);
                delTracks.ExecuteNonQuery();
            }
            using (var del = _conn.CreateCommand())
            {
                del.Transaction = tx;
                del.CommandText = "DELETE FROM playlists WHERE id = $pid";
                del.Parameters.AddWithValue("$pid", playlistId);
                del.ExecuteNonQuery();
            }
            tx.Commit();
        }
    }

    public IReadOnlyList<TrackDto> GetMirrorTracks(bool likedOnly = false, string sort = "title", int? limit = null)
    {
        lock (_dbLock)
        {
            var where = likedOnly ? "WHERE is_available = 1 AND is_liked = 1" : "WHERE is_available = 1";
            var list = new List<TrackDto>();
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = $"""
                SELECT id, title, artist_id, artist_name, album_id, album_title,
                       track_number, disc_number, year, genre, duration_sec,
                       bitrate_kbps, sample_rate, mime_type, file_size, content_etag,
                       cover_hash, is_available, is_liked, updated_at, created_at
                FROM tracks
                {where}
                """;
            using var reader = cmd.ExecuteReader();
            while (reader.Read()) list.Add(ReadTrackDto(reader, 0));

            IEnumerable<TrackDto> sorted = sort switch
            {
                "added" => list
                    .OrderByDescending(t => t.CreatedAt ?? t.UpdatedAt, StringComparer.Ordinal)
                    .ThenBy(t => t.Id, StringComparer.Ordinal),
                "recent" => list
                    .OrderByDescending(t => t.UpdatedAt, StringComparer.Ordinal)
                    .ThenBy(t => t.Id, StringComparer.Ordinal),
                _ => list
                    .OrderBy(t => t.Title, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(t => t.Id, StringComparer.Ordinal),
            };

            if (limit.HasValue)
            {
                sorted = sorted.Take(Math.Max(1, limit.Value));
            }
            return sorted.ToList();
        }
    }

    public IReadOnlyList<AlbumDto> GetMirrorAlbums(string? sort = null)
    {
        lock (_dbLock)
        {
            var list = new List<AlbumDto>();
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                SELECT id, title, album_artist, year, cover_hash, track_count, total_duration_sec, updated_at, album_artist_id
                FROM albums
                WHERE track_count > 0
                """;
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                list.Add(new AlbumDto(
                    reader.GetString(0),
                    reader.GetString(1),
                    reader.GetString(2),
                    reader.IsDBNull(3) ? null : reader.GetInt32(3),
                    reader.IsDBNull(4) ? null : reader.GetString(4),
                    reader.GetInt32(5),
                    reader.GetDouble(6),
                    reader.GetString(7),
                    reader.IsDBNull(8) ? null : reader.GetString(8)));
            }

            // Sort in managed code so Unicode/Cyrillic ordering matches expectations (SQLite NOCASE is ASCII-only).
            return sort switch
            {
                "year_desc" => list
                    .OrderByDescending(a => a.Year ?? 0)
                    .ThenBy(a => a.Title, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(a => a.Id, StringComparer.Ordinal)
                    .ToList(),
                "year_asc" => list
                    .OrderBy(a => a.Year ?? int.MaxValue)
                    .ThenBy(a => a.Title, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(a => a.Id, StringComparer.Ordinal)
                    .ToList(),
                "artist" => list
                    .OrderBy(a => a.AlbumArtist, StringComparer.OrdinalIgnoreCase)
                    .ThenByDescending(a => a.Year ?? 0)
                    .ThenBy(a => a.Title, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(a => a.Id, StringComparer.Ordinal)
                    .ToList(),
                _ => list
                    .OrderBy(a => a.Title, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(a => a.Id, StringComparer.Ordinal)
                    .ToList(),
            };
        }
    }

    public AlbumDetailDto? GetMirrorAlbumDetail(string albumId)
    {
        lock (_dbLock)
        {
            AlbumDto? album = null;
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT id, title, album_artist, year, cover_hash, track_count, total_duration_sec, updated_at, album_artist_id
                    FROM albums WHERE id = $id
                    """;
                cmd.Parameters.AddWithValue("$id", albumId);
                using var reader = cmd.ExecuteReader();
                if (reader.Read())
                {
                    album = new AlbumDto(
                        reader.GetString(0),
                        reader.GetString(1),
                        reader.GetString(2),
                        reader.IsDBNull(3) ? null : reader.GetInt32(3),
                        reader.IsDBNull(4) ? null : reader.GetString(4),
                        reader.GetInt32(5),
                        reader.GetDouble(6),
                        reader.GetString(7),
                        reader.IsDBNull(8) ? null : reader.GetString(8));
                }
            }

            var tracks = new List<TrackDto>();
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT id, title, artist_id, artist_name, album_id, album_title,
                           track_number, disc_number, year, genre, duration_sec,
                           bitrate_kbps, sample_rate, mime_type, file_size, content_etag,
                           cover_hash, is_available, is_liked, updated_at, created_at
                    FROM tracks
                    WHERE album_id = $id AND is_available = 1
                    """;
                cmd.Parameters.AddWithValue("$id", albumId);
                using var reader = cmd.ExecuteReader();
                while (reader.Read()) tracks.Add(ReadTrackDto(reader, 0));
            }

            tracks = tracks
                .OrderBy(t => t.DiscNumber ?? 1)
                .ThenBy(t => t.TrackNumber ?? 9999)
                .ThenBy(t => t.Title, StringComparer.OrdinalIgnoreCase)
                .ThenBy(t => t.Id, StringComparer.Ordinal)
                .ToList();

            if (album is null && tracks.Count == 0) return null;
            var first = tracks.FirstOrDefault();
            return new AlbumDetailDto(
                album?.Id ?? albumId,
                album?.Title ?? first?.AlbumTitle ?? "Album",
                album?.AlbumArtist ?? first?.ArtistName ?? string.Empty,
                album?.Year ?? first?.Year,
                album?.CoverHash ?? first?.CoverHash,
                tracks.Count,
                tracks.Sum(t => t.DurationSec),
                album?.UpdatedAt ?? first?.UpdatedAt ?? string.Empty,
                tracks,
                album?.AlbumArtistId);
        }
    }

    public IReadOnlyList<ArtistDto> GetMirrorArtists()
    {
        lock (_dbLock)
        {
            var list = new List<ArtistDto>();
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                SELECT ar.id, ar.name, ar.thumb_url, ar.banner_url, ar.genre, ar.album_count, ar.track_count, ar.updated_at,
                       COALESCE(
                           ar.cover_hash,
                           (SELECT t.cover_hash FROM tracks t WHERE t.artist_id = ar.id AND t.is_available = 1 AND t.cover_hash IS NOT NULL LIMIT 1)
                       )
                FROM artists ar
                WHERE ar.track_count > 0
                """;
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                list.Add(new ArtistDto(
                    reader.GetString(0),
                    reader.GetString(1),
                    reader.IsDBNull(2) ? null : reader.GetString(2),
                    reader.IsDBNull(3) ? null : reader.GetString(3),
                    reader.IsDBNull(4) ? null : reader.GetString(4),
                    reader.GetInt32(5),
                    reader.GetInt32(6),
                    reader.GetString(7),
                    reader.IsDBNull(8) ? null : reader.GetString(8)));
            }
            return list
                .OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase)
                .ThenBy(a => a.Id, StringComparer.Ordinal)
                .ToList();
        }
    }

    public ArtistDetailDto? GetMirrorArtistDetail(string artistId)
    {
        lock (_dbLock)
        {
            string? name = null, bioEn = null, bioRu = null, banner = null, thumb = null, genre = null, updatedAt = null;
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT name, bio_en, bio_ru, banner_url, thumb_url, genre, updated_at
                    FROM artists WHERE id = $id
                    """;
                cmd.Parameters.AddWithValue("$id", artistId);
                using var reader = cmd.ExecuteReader();
                if (reader.Read())
                {
                    name = reader.GetString(0);
                    bioEn = reader.IsDBNull(1) ? null : reader.GetString(1);
                    bioRu = reader.IsDBNull(2) ? null : reader.GetString(2);
                    banner = reader.IsDBNull(3) ? null : reader.GetString(3);
                    thumb = reader.IsDBNull(4) ? null : reader.GetString(4);
                    genre = reader.IsDBNull(5) ? null : reader.GetString(5);
                    updatedAt = reader.GetString(6);
                }
            }

            var tracks = new List<TrackDto>();
            var albumMetaById = new Dictionary<string, (string? Title, string? AlbumArtist, string? AlbumArtistId, int? Year, string? CoverHash, string? UpdatedAt)>(StringComparer.Ordinal);
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                           t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                           t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                           t.cover_hash, t.is_available, t.is_liked, t.updated_at, t.created_at,
                           a.title, a.album_artist, a.album_artist_id, a.year, a.cover_hash, a.updated_at
                    FROM tracks t
                    LEFT JOIN albums a ON a.id = t.album_id
                    WHERE t.artist_id = $id AND t.is_available = 1
                    """;
                cmd.Parameters.AddWithValue("$id", artistId);
                using var reader = cmd.ExecuteReader();
                while (reader.Read())
                {
                    var track = ReadTrackDto(reader, 0);
                    tracks.Add(track);
                    if (!albumMetaById.ContainsKey(track.AlbumId) && !reader.IsDBNull(21))
                    {
                        albumMetaById[track.AlbumId] = (
                            reader.GetString(21),
                            reader.IsDBNull(22) ? null : reader.GetString(22),
                            reader.IsDBNull(23) ? null : reader.GetString(23),
                            reader.IsDBNull(24) ? null : reader.GetInt32(24),
                            reader.IsDBNull(25) ? null : reader.GetString(25),
                            reader.IsDBNull(26) ? null : reader.GetString(26));
                    }
                }
            }

            tracks = tracks
                .OrderBy(t => t.AlbumTitle, StringComparer.OrdinalIgnoreCase)
                .ThenBy(t => t.AlbumId, StringComparer.Ordinal)
                .ThenBy(t => t.DiscNumber ?? 1)
                .ThenBy(t => t.TrackNumber ?? 9999)
                .ThenBy(t => t.Title, StringComparer.OrdinalIgnoreCase)
                .ThenBy(t => t.Id, StringComparer.Ordinal)
                .ToList();

            if (name is null && tracks.Count == 0) return null;
            var albums = tracks
                .GroupBy(t => t.AlbumId)
                .Select(g =>
                {
                    var sample = g.First();
                    albumMetaById.TryGetValue(g.Key, out var meta);
                    return new AlbumDto(
                        g.Key,
                        meta.Title ?? sample.AlbumTitle,
                        meta.AlbumArtist ?? sample.ArtistName,
                        meta.Year ?? sample.Year,
                        meta.CoverHash ?? sample.CoverHash,
                        g.Count(),
                        g.Sum(t => t.DurationSec),
                        meta.UpdatedAt ?? sample.UpdatedAt,
                        meta.AlbumArtistId);
                })
                .OrderByDescending(a => a.Year ?? 0)
                .ThenBy(a => a.Title, StringComparer.OrdinalIgnoreCase)
                .ToList();

            return new ArtistDetailDto(
                artistId,
                name ?? tracks[0].ArtistName,
                bioEn,
                bioRu,
                banner,
                thumb,
                genre,
                updatedAt ?? tracks.FirstOrDefault()?.UpdatedAt ?? string.Empty,
                albums,
                tracks);
        }
    }

    public IReadOnlyList<PlaylistDto> GetMirrorPlaylists()
    {
        lock (_dbLock)
        {
            var list = new List<PlaylistDto>();
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                SELECT id, name, description, cover_hash, track_count, created_at, updated_at
                FROM playlists
                ORDER BY updated_at DESC
                """;
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                list.Add(new PlaylistDto(
                    reader.GetString(0),
                    reader.GetString(1),
                    reader.GetString(2),
                    reader.IsDBNull(3) ? null : reader.GetString(3),
                    reader.GetInt32(4),
                    reader.GetString(5),
                    reader.GetString(6)));
            }
            return list;
        }
    }

    public PlaylistDetailDto? GetMirrorPlaylistDetail(string playlistId)
    {
        lock (_dbLock)
        {
            PlaylistDto? playlist = null;
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT id, name, description, cover_hash, track_count, created_at, updated_at
                    FROM playlists WHERE id = $id
                    """;
                cmd.Parameters.AddWithValue("$id", playlistId);
                using var reader = cmd.ExecuteReader();
                if (reader.Read())
                {
                    playlist = new PlaylistDto(
                        reader.GetString(0),
                        reader.GetString(1),
                        reader.GetString(2),
                        reader.IsDBNull(3) ? null : reader.GetString(3),
                        reader.GetInt32(4),
                        reader.GetString(5),
                        reader.GetString(6));
                }
            }
            if (playlist is null) return null;

            var tracks = new List<TrackDto>();
            using (var cmd = _conn.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                           t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                           t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                           t.cover_hash, t.is_available, t.is_liked, t.updated_at, t.created_at
                    FROM playlist_tracks pt
                    JOIN tracks t ON t.id = pt.track_id
                    WHERE pt.playlist_id = $pid AND t.is_available = 1
                    ORDER BY pt.position ASC
                    """;
                cmd.Parameters.AddWithValue("$pid", playlistId);
                using var reader = cmd.ExecuteReader();
                while (reader.Read()) tracks.Add(ReadTrackDto(reader, 0));
            }

            return new PlaylistDetailDto(
                playlist.Id,
                playlist.Name,
                playlist.Description,
                playlist.CoverHash,
                tracks.Count,
                playlist.CreatedAt,
                playlist.UpdatedAt,
                tracks);
        }
    }

    public SearchResponseDto SearchMirror(string query, int limit = 30, bool flacOnly = false)
    {
        var needle = query.Trim();
        if (needle.Length == 0) return new SearchResponseDto([], [], []);

        // Perform Unicode-aware substring matching in managed code because SQLite LIKE is ASCII-only for NOCASE.
        var tracks = GetMirrorTracks()
            .Where(t => (!flacOnly || Mwl.Core.Media.AudioQualityFormatter.IsFlacTrack(t))
                && (t.Title.Contains(needle, StringComparison.OrdinalIgnoreCase)
                    || t.ArtistName.Contains(needle, StringComparison.OrdinalIgnoreCase)
                    || t.AlbumTitle.Contains(needle, StringComparison.OrdinalIgnoreCase)))
            .Take(limit)
            .ToList();

        var albums = GetMirrorAlbums()
            .Where(a => a.Title.Contains(needle, StringComparison.OrdinalIgnoreCase)
                || a.AlbumArtist.Contains(needle, StringComparison.OrdinalIgnoreCase))
            .Take(limit)
            .ToList();

        var artists = GetMirrorArtists()
            .Where(a => a.Name.Contains(needle, StringComparison.OrdinalIgnoreCase))
            .Take(limit)
            .ToList();

        return new SearchResponseDto(
            tracks,
            albums,
            artists,
            new SearchMetaDto(
                Quality: flacOnly ? "flac" : "any",
                IncludeExternal: false,
                ExternalIncluded: false,
                LosslessExternalAvailable: false));
    }

    public void ClearMirror()
    {
        lock (_dbLock)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                DELETE FROM sync_state;
                DELETE FROM playlist_tracks;
                DELETE FROM playlists;
                DELETE FROM tracks;
                DELETE FROM albums;
                DELETE FROM artists;
                DELETE FROM pending_ops;
                """;
            cmd.ExecuteNonQuery();
        }
    }

    private void UpsertTrackLocked(TrackDto t, SqliteTransaction tx)
    {
        using var cmd = _conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = """
            INSERT INTO tracks (
                id, title, artist_id, artist_name, album_id, album_title,
                track_number, disc_number, year, genre, duration_sec,
                bitrate_kbps, sample_rate, mime_type, file_size, content_etag,
                cover_hash, is_available, is_liked, updated_at, created_at
            )
            VALUES (
                $id, $title, $artistId, $artistName, $albumId, $albumTitle,
                $trackNum, $discNum, $year, $genre, $dur,
                $bitrate, $sampleRate, $mime, $fileSize, $etag,
                $cover, $avail, $liked, $updated, $created
            )
            ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                artist_id = excluded.artist_id,
                artist_name = excluded.artist_name,
                album_id = excluded.album_id,
                album_title = excluded.album_title,
                track_number = excluded.track_number,
                disc_number = excluded.disc_number,
                year = excluded.year,
                genre = excluded.genre,
                duration_sec = excluded.duration_sec,
                bitrate_kbps = excluded.bitrate_kbps,
                sample_rate = excluded.sample_rate,
                mime_type = excluded.mime_type,
                file_size = excluded.file_size,
                content_etag = excluded.content_etag,
                cover_hash = excluded.cover_hash,
                is_available = excluded.is_available,
                is_liked = excluded.is_liked,
                updated_at = excluded.updated_at,
                created_at = COALESCE(excluded.created_at, tracks.created_at)
            """;
        cmd.Parameters.AddWithValue("$id", t.Id);
        cmd.Parameters.AddWithValue("$title", t.Title);
        cmd.Parameters.AddWithValue("$artistId", t.ArtistId);
        cmd.Parameters.AddWithValue("$artistName", t.ArtistName);
        cmd.Parameters.AddWithValue("$albumId", t.AlbumId);
        cmd.Parameters.AddWithValue("$albumTitle", t.AlbumTitle);
        cmd.Parameters.AddWithValue("$trackNum", (object?)t.TrackNumber ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$discNum", (object?)t.DiscNumber ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$year", (object?)t.Year ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$genre", (object?)t.Genre ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$dur", t.DurationSec);
        cmd.Parameters.AddWithValue("$bitrate", (object?)t.BitrateKbps ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$sampleRate", (object?)t.SampleRate ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$mime", t.MimeType);
        cmd.Parameters.AddWithValue("$fileSize", t.FileSize);
        cmd.Parameters.AddWithValue("$etag", t.ContentEtag);
        cmd.Parameters.AddWithValue("$cover", (object?)t.CoverHash ?? DBNull.Value);
        cmd.Parameters.AddWithValue("$avail", t.IsAvailable ? 1 : 0);
        cmd.Parameters.AddWithValue("$liked", t.IsLiked ? 1 : 0);
        cmd.Parameters.AddWithValue("$updated", t.UpdatedAt);
        cmd.Parameters.AddWithValue("$created", (object?)t.CreatedAt ?? DBNull.Value);
        cmd.ExecuteNonQuery();
    }

    private void ReplacePlaylistsLocked(IReadOnlyList<PlaylistDto> playlists, SqliteTransaction tx)
    {
        var keepIds = playlists.Select(p => p.Id).ToHashSet(StringComparer.Ordinal);
        var existingIds = new List<string>();
        using (var read = _conn.CreateCommand())
        {
            read.Transaction = tx;
            read.CommandText = "SELECT id FROM playlists";
            using var reader = read.ExecuteReader();
            while (reader.Read()) existingIds.Add(reader.GetString(0));
        }
        foreach (var id in existingIds.Where(id => !keepIds.Contains(id)))
        {
            using var delPt = _conn.CreateCommand();
            delPt.Transaction = tx;
            delPt.CommandText = "DELETE FROM playlist_tracks WHERE playlist_id = $pid";
            delPt.Parameters.AddWithValue("$pid", id);
            delPt.ExecuteNonQuery();

            using var del = _conn.CreateCommand();
            del.Transaction = tx;
            del.CommandText = "DELETE FROM playlists WHERE id = $pid";
            del.Parameters.AddWithValue("$pid", id);
            del.ExecuteNonQuery();
        }

        using var up = _conn.CreateCommand();
        up.Transaction = tx;
        up.CommandText = """
            INSERT OR REPLACE INTO playlists (id, name, description, cover_hash, track_count, created_at, updated_at)
            VALUES ($id, $name, $desc, $cover, $count, $created, $updated)
            """;
        var pId = up.Parameters.Add("$id", SqliteType.Text);
        var pName = up.Parameters.Add("$name", SqliteType.Text);
        var pDesc = up.Parameters.Add("$desc", SqliteType.Text);
        var pCover = up.Parameters.Add("$cover", SqliteType.Text);
        var pCount = up.Parameters.Add("$count", SqliteType.Integer);
        var pCreated = up.Parameters.Add("$created", SqliteType.Text);
        var pUpdated = up.Parameters.Add("$updated", SqliteType.Text);
        foreach (var p in playlists)
        {
            pId.Value = p.Id;
            pName.Value = p.Name;
            pDesc.Value = p.Description;
            pCover.Value = (object?)p.CoverHash ?? DBNull.Value;
            pCount.Value = p.TrackCount;
            pCreated.Value = p.CreatedAt;
            pUpdated.Value = p.UpdatedAt;
            up.ExecuteNonQuery();
        }
    }

    private static TrackDto ReadTrackDto(SqliteDataReader r, int startCol) => new(
        r.GetString(startCol + 0),
        r.GetString(startCol + 1),
        r.GetString(startCol + 2),
        r.GetString(startCol + 3),
        r.GetString(startCol + 4),
        r.GetString(startCol + 5),
        r.IsDBNull(startCol + 6) ? null : r.GetInt32(startCol + 6),
        r.IsDBNull(startCol + 7) ? null : r.GetInt32(startCol + 7),
        r.IsDBNull(startCol + 8) ? null : r.GetInt32(startCol + 8),
        r.IsDBNull(startCol + 9) ? null : r.GetString(startCol + 9),
        r.GetDouble(startCol + 10),
        r.IsDBNull(startCol + 11) ? null : r.GetInt32(startCol + 11),
        r.IsDBNull(startCol + 12) ? null : r.GetInt32(startCol + 12),
        r.GetString(startCol + 13),
        r.GetInt64(startCol + 14),
        r.GetString(startCol + 15),
        r.IsDBNull(startCol + 16) ? null : r.GetString(startCol + 16),
        r.GetInt32(startCol + 17) == 1,
        r.GetInt32(startCol + 18) == 1,
        r.GetString(startCol + 19),
        r.FieldCount > startCol + 20 && !r.IsDBNull(startCol + 20) ? r.GetString(startCol + 20) : null);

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

    internal static string SanitizeFileName(string id)
    {
        var invalid = Path.GetInvalidFileNameChars().ToHashSet();
        var hasInvalid = false;
        var chars = new char[id.Length];
        for (var i = 0; i < id.Length; i++)
        {
            if (invalid.Contains(id[i]))
            {
                chars[i] = '_';
                hasInvalid = true;
            }
            else
            {
                chars[i] = id[i];
            }
        }

        var sanitized = new string(chars);
        var trimmed = sanitized.TrimEnd('.', ' ');
        var stem = trimmed.Split('.', 2)[0];
        var isReserved = string.IsNullOrWhiteSpace(trimmed) || WindowsReservedNames.Contains(stem);
        var needsHash = hasInvalid || isReserved || trimmed.Length != sanitized.Length || id.Length > 100;

        if (!needsHash)
        {
            return sanitized;
        }

        var baseName = string.IsNullOrWhiteSpace(trimmed) ? "track" : trimmed;
        if (isReserved)
        {
            baseName = $"_{baseName}";
        }
        if (baseName.Length > 64)
        {
            baseName = baseName[..64].TrimEnd('.', ' ');
        }

        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(id))).ToLowerInvariant()[..12];
        return $"{baseName}-{hash}";
    }

    public static string MimeToExtension(string? mime)
    {
        var baseMime = (mime ?? string.Empty).Split(';', 2)[0].Trim().ToLowerInvariant();
        return baseMime switch
        {
            "audio/flac" or "audio/x-flac" => ".flac",
            "audio/ogg" or "audio/oga" => ".ogg",
            "audio/opus" => ".opus",
            "audio/wav" or "audio/x-wav" or "audio/wave" => ".wav",
            "audio/mp4" or "audio/x-m4a" or "audio/m4a" => ".m4a",
            "audio/x-m4p" => ".m4p",
            "audio/aac" or "audio/x-aac" => ".aac",
            "audio/aiff" or "audio/x-aiff" => ".aiff",
            "audio/webm" => ".webm",
            _ => ".mp3",
        };
    }

    public static string InferMimeTypeFromPath(string? path)
    {
        var ext = Path.GetExtension(path ?? string.Empty).ToLowerInvariant();
        return ext switch
        {
            ".flac" => "audio/flac",
            ".mp3" => "audio/mpeg",
            ".m4a" or ".mp4" => "audio/mp4",
            ".m4p" => "audio/x-m4p",
            ".ogg" or ".oga" => "audio/ogg",
            ".opus" => "audio/opus",
            ".wav" => "audio/wav",
            ".aac" => "audio/aac",
            ".aif" or ".aiff" => "audio/aiff",
            ".webm" => "audio/webm",
            _ => "application/octet-stream",
        };
    }

    public void Dispose()
    {
        lock (_dbLock)
        {
            _conn.Dispose();
            SqliteConnection.ClearPool(_conn);
        }
    }
}
