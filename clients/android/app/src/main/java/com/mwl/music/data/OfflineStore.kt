package com.mwl.music.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.time.Instant

class OfflineStore(context: Context) : SQLiteOpenHelper(
    context.applicationContext ?: context,
    DB_NAME,
    null,
    DB_VERSION
) {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    private val pinnedDir: File = File((context.applicationContext ?: context).filesDir, PINNED_DIR_NAME)

    private val _pinnedTrackIdsFlow = MutableStateFlow<Set<String>>(emptySet())
    val pinnedTrackIdsFlow: StateFlow<Set<String>> = _pinnedTrackIdsFlow.asStateFlow()

    init {
        if (!pinnedDir.exists()) {
            pinnedDir.mkdirs()
        }
        _pinnedTrackIdsFlow.value = runCatching { queryPinnedIds() }.getOrDefault(emptySet())
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS tracks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                artist_id TEXT NOT NULL,
                artist_name TEXT NOT NULL,
                album_id TEXT NOT NULL,
                album_title TEXT NOT NULL,
                is_liked INTEGER NOT NULL DEFAULT 0,
                is_available INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL,
                json TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_id)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album_id)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_tracks_liked ON tracks(is_liked)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_tracks_title ON tracks(title COLLATE NOCASE)")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS albums (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                album_artist TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                json TEXT NOT NULL
            )
            """.trimIndent()
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS artists (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                json TEXT NOT NULL
            )
            """.trimIndent()
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS playlists (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                json TEXT NOT NULL
            )
            """.trimIndent()
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS playlist_tracks (
                playlist_id TEXT NOT NULL,
                track_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                PRIMARY KEY (playlist_id, track_id)
            )
            """.trimIndent()
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS pinned_tracks (
                track_id TEXT PRIMARY KEY,
                local_file_path TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                downloaded_at_ms INTEGER NOT NULL,
                track_json TEXT NOT NULL
            )
            """.trimIndent()
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS lyrics_cache (
                track_id TEXT PRIMARY KEY,
                content TEXT,
                is_synced INTEGER NOT NULL,
                source TEXT NOT NULL,
                fetched_at_ms INTEGER NOT NULL
            )
            """.trimIndent()
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS translations_cache (
                cache_key TEXT PRIMARY KEY,
                target_lang TEXT NOT NULL,
                translated TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL
            )
            """.trimIndent()
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS pending_ops (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                op_type TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL
            )
            """.trimIndent()
        )

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS sync_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
            """.trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Version 1 schema; future migrations should preserve pinned_tracks and pending_ops.
    }

    // --- Mirror: Tracks ---

    fun upsertTracks(tracks: List<TrackDto>) {
        if (tracks.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (raw in tracks) {
                val track = raw.normalized()
                if (track.id.isBlank()) continue
                val cv = ContentValues().apply {
                    put("id", track.id)
                    put("title", track.title)
                    put("artist_id", track.artistId)
                    put("artist_name", track.artistName)
                    put("album_id", track.albumId)
                    put("album_title", track.albumTitle)
                    put("is_liked", if (track.isLiked) 1 else 0)
                    put("is_available", if (track.isAvailable) 1 else 0)
                    put("updated_at", track.updatedAt)
                    put("json", json.encodeToString(track))
                }
                db.insertWithOnConflict("tracks", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun deleteTracks(trackIds: List<String>) {
        if (trackIds.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (id in trackIds) {
                db.delete("tracks", "id = ?", arrayOf(id))
                db.delete("playlist_tracks", "track_id = ?", arrayOf(id))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun getMirroredTracks(
        likedOnly: Boolean = false,
        artistId: String? = null,
        albumId: String? = null
    ): List<TrackDto> {
        val clauses = mutableListOf("is_available = 1")
        val args = mutableListOf<String>()
        if (likedOnly) {
            clauses.add("is_liked = 1")
        }
        if (!artistId.isNullOrBlank()) {
            clauses.add("artist_id = ?")
            args.add(artistId)
        }
        if (!albumId.isNullOrBlank()) {
            clauses.add("album_id = ?")
            args.add(albumId)
        }
        val sql = "SELECT json FROM tracks WHERE ${clauses.joinToString(" AND ")} ORDER BY title COLLATE NOCASE ASC"
        val result = mutableListOf<TrackDto>()
        readableDatabase.rawQuery(sql, args.toTypedArray()).use { cursor ->
            while (cursor.moveToNext()) {
                val raw = cursor.getString(0)
                runCatching { json.decodeFromString<TrackDto>(raw).normalized() }
                    .getOrNull()
                    ?.let(result::add)
            }
        }
        return result
    }

    fun searchMirroredTracks(query: String): List<TrackDto> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) return emptyList()
        val escaped = trimmed
            .replace("\\", "\\\\")
            .replace("%", "\\%")
            .replace("_", "\\_")
        val pattern = "%$escaped%"
        val sql = """
            SELECT json FROM tracks
            WHERE is_available = 1 AND (
                title LIKE ? ESCAPE '\'
                OR artist_name LIKE ? ESCAPE '\'
                OR album_title LIKE ? ESCAPE '\'
            )
            ORDER BY title COLLATE NOCASE ASC
            LIMIT 100
        """.trimIndent()
        val result = mutableListOf<TrackDto>()
        readableDatabase.rawQuery(sql, arrayOf(pattern, pattern, pattern)).use { cursor ->
            while (cursor.moveToNext()) {
                runCatching { json.decodeFromString<TrackDto>(cursor.getString(0)).normalized() }
                    .getOrNull()
                    ?.let(result::add)
            }
        }
        return result
    }

    fun updateTrackLikeLocal(trackId: String, liked: Boolean) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            readableDatabase.rawQuery(
                "SELECT json FROM tracks WHERE id = ?",
                arrayOf(trackId)
            ).use { cursor ->
                if (cursor.moveToFirst()) {
                    val existing = runCatching {
                        json.decodeFromString<TrackDto>(cursor.getString(0))
                    }.getOrNull()
                    if (existing != null) {
                        val updated = existing.copy(isLiked = liked)
                        val cv = ContentValues().apply {
                            put("is_liked", if (liked) 1 else 0)
                            put("json", json.encodeToString(updated))
                        }
                        db.update("tracks", cv, "id = ?", arrayOf(trackId))
                    }
                }
            }
            readableDatabase.rawQuery(
                "SELECT track_json FROM pinned_tracks WHERE track_id = ?",
                arrayOf(trackId)
            ).use { cursor ->
                if (cursor.moveToFirst()) {
                    val existing = runCatching {
                        json.decodeFromString<TrackDto>(cursor.getString(0))
                    }.getOrNull()
                    if (existing != null) {
                        val cv = ContentValues().apply {
                            put("track_json", json.encodeToString(existing.copy(isLiked = liked)))
                        }
                        db.update("pinned_tracks", cv, "track_id = ?", arrayOf(trackId))
                    }
                }
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    // --- Mirror: Albums, Artists, Playlists ---

    fun upsertAlbums(albums: List<AlbumDto>) {
        if (albums.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (album in albums) {
                val cv = ContentValues().apply {
                    put("id", album.id)
                    put("title", album.title)
                    put("album_artist", album.albumArtist)
                    put("updated_at", album.updatedAt)
                    put("json", json.encodeToString(album))
                }
                db.insertWithOnConflict("albums", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun getMirroredAlbums(): List<AlbumDto> {
        val result = mutableListOf<AlbumDto>()
        readableDatabase.rawQuery(
            "SELECT json FROM albums ORDER BY title COLLATE NOCASE ASC",
            null
        ).use { cursor ->
            while (cursor.moveToNext()) {
                runCatching { json.decodeFromString<AlbumDto>(cursor.getString(0)) }
                    .getOrNull()
                    ?.let(result::add)
            }
        }
        return result
    }

    fun upsertArtists(artists: List<ArtistDto>) {
        if (artists.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (artist in artists) {
                val cv = ContentValues().apply {
                    put("id", artist.id)
                    put("name", artist.name)
                    put("updated_at", artist.updatedAt)
                    put("json", json.encodeToString(artist))
                }
                db.insertWithOnConflict("artists", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun getMirroredArtists(): List<ArtistDto> {
        val result = mutableListOf<ArtistDto>()
        readableDatabase.rawQuery(
            "SELECT json FROM artists ORDER BY name COLLATE NOCASE ASC",
            null
        ).use { cursor ->
            while (cursor.moveToNext()) {
                runCatching { json.decodeFromString<ArtistDto>(cursor.getString(0)) }
                    .getOrNull()
                    ?.let(result::add)
            }
        }
        return result
    }

    fun upsertPlaylists(playlists: List<PlaylistDto>) {
        if (playlists.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (playlist in playlists) {
                val cv = ContentValues().apply {
                    put("id", playlist.id)
                    put("name", playlist.name)
                    put("updated_at", playlist.updatedAt)
                    put("json", json.encodeToString(playlist))
                }
                db.insertWithOnConflict("playlists", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun deletePlaylists(playlistIds: List<String>) {
        if (playlistIds.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (id in playlistIds) {
                db.delete("playlists", "id = ?", arrayOf(id))
                db.delete("playlist_tracks", "playlist_id = ?", arrayOf(id))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun getMirroredPlaylists(): List<PlaylistDto> {
        val result = mutableListOf<PlaylistDto>()
        readableDatabase.rawQuery(
            "SELECT json FROM playlists ORDER BY updated_at DESC",
            null
        ).use { cursor ->
            while (cursor.moveToNext()) {
                runCatching { json.decodeFromString<PlaylistDto>(cursor.getString(0)) }
                    .getOrNull()
                    ?.let(result::add)
            }
        }
        return result
    }

    fun replacePlaylistTracksLocal(playlistId: String, tracks: List<TrackDto>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("playlist_tracks", "playlist_id = ?", arrayOf(playlistId))
            tracks.forEachIndexed { idx, raw ->
                val track = raw.normalized()
                if (track.id.isBlank()) return@forEachIndexed
                val trackCv = ContentValues().apply {
                    put("id", track.id)
                    put("title", track.title)
                    put("artist_id", track.artistId)
                    put("artist_name", track.artistName)
                    put("album_id", track.albumId)
                    put("album_title", track.albumTitle)
                    put("is_liked", if (track.isLiked) 1 else 0)
                    put("is_available", if (track.isAvailable) 1 else 0)
                    put("updated_at", track.updatedAt)
                    put("json", json.encodeToString(track))
                }
                db.insertWithOnConflict("tracks", null, trackCv, SQLiteDatabase.CONFLICT_REPLACE)

                val ptCv = ContentValues().apply {
                    put("playlist_id", playlistId)
                    put("track_id", track.id)
                    put("position", idx)
                }
                db.insertWithOnConflict("playlist_tracks", null, ptCv, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    fun getMirroredPlaylistTracks(playlistId: String): List<TrackDto> {
        val sql = """
            SELECT t.json FROM playlist_tracks pt
            JOIN tracks t ON t.id = pt.track_id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC
        """.trimIndent()
        val result = mutableListOf<TrackDto>()
        readableDatabase.rawQuery(sql, arrayOf(playlistId)).use { cursor ->
            while (cursor.moveToNext()) {
                runCatching { json.decodeFromString<TrackDto>(cursor.getString(0)).normalized() }
                    .getOrNull()
                    ?.let(result::add)
            }
        }
        return result
    }

    // --- Pinned Audio Downloads ---

    suspend fun downloadAndPinTrack(
        track: TrackDto,
        streamUrl: String,
        httpClient: OkHttpClient,
        onProgress: (Float) -> Unit = {}
    ): Result<String> = withContext(Dispatchers.IO) {
        val normalized = track.normalized()
        val trackId = normalized.id
        if (trackId.isBlank()) {
            return@withContext Result.failure(IllegalArgumentException("Track ID cannot be empty"))
        }
        val parsedUrl = streamUrl.toHttpUrlOrNull()
            ?: return@withContext Result.failure(IllegalArgumentException("Invalid stream URL"))

        if (!pinnedDir.exists() && !pinnedDir.mkdirs()) {
            return@withContext Result.failure(IOException("Failed to create pinned audio directory"))
        }

        val fileKey = sha256Hex(trackId)
        val tmpFile = File(pinnedDir, "$fileKey.tmp")
        val finalFile = File(pinnedDir, "$fileKey.audio")
        val dirPrefix = pinnedDir.canonicalPath + File.separator
        if (!tmpFile.canonicalPath.startsWith(dirPrefix) ||
            !finalFile.canonicalPath.startsWith(dirPrefix)
        ) {
            return@withContext Result.failure(SecurityException("Resolved pin path escaped storage directory"))
        }

        try {
            val req = Request.Builder().url(parsedUrl).get().build()
            var written = 0L
            httpClient.newCall(req).execute().use { res ->
                if (!res.isSuccessful) {
                    throw MwlApiException(res.code, "DOWNLOAD_FAILED", "Failed to download track (${res.code})")
                }
                val body = res.body ?: throw IOException("Empty audio response body")
                val expectedLength = body.contentLength()
                onProgress(0f)
                body.byteStream().use { input ->
                    FileOutputStream(tmpFile).use { output ->
                        val buffer = ByteArray(16 * 1024)
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val read = input.read(buffer)
                            if (read == -1) break
                            output.write(buffer, 0, read)
                            written += read
                            if (expectedLength > 0L) {
                                onProgress((written.toFloat() / expectedLength.toFloat()).coerceIn(0f, 1f))
                            }
                        }
                        output.flush()
                    }
                }
                if (written <= 0L) {
                    throw IOException("Downloaded file is empty")
                }
                if (expectedLength > 0L && written != expectedLength) {
                    throw IOException("Incomplete download: got $written of $expectedLength bytes")
                }
            }

            if (finalFile.exists() && !finalFile.delete()) {
                throw IOException("Failed to replace existing pinned file")
            }
            if (!tmpFile.renameTo(finalFile)) {
                tmpFile.copyTo(finalFile, overwrite = true)
                tmpFile.delete()
            }

            val finalSize = finalFile.length()
            val nowMs = System.currentTimeMillis()
            val cv = ContentValues().apply {
                put("track_id", trackId)
                put("local_file_path", finalFile.absolutePath)
                put("size_bytes", finalSize)
                put("downloaded_at_ms", nowMs)
                put("track_json", json.encodeToString(normalized))
            }
            writableDatabase.insertWithOnConflict(
                "pinned_tracks",
                null,
                cv,
                SQLiteDatabase.CONFLICT_REPLACE
            )
            refreshPinnedIds()
            onProgress(1f)
            Result.success(finalFile.absolutePath)
        } catch (err: Exception) {
            tmpFile.delete()
            Result.failure(err)
        }
    }

    fun getPinnedFilePath(trackId: String): String? {
        readableDatabase.rawQuery(
            "SELECT local_file_path FROM pinned_tracks WHERE track_id = ?",
            arrayOf(trackId)
        ).use { cursor ->
            if (!cursor.moveToFirst()) return null
            val path = cursor.getString(0)
            val file = File(path)
            return if (file.exists() && file.length() > 0L) path else null
        }
    }

    fun unpinTrack(trackId: String) {
        var filePath: String? = null
        readableDatabase.rawQuery(
            "SELECT local_file_path FROM pinned_tracks WHERE track_id = ?",
            arrayOf(trackId)
        ).use { cursor ->
            if (cursor.moveToFirst()) {
                filePath = cursor.getString(0)
            }
        }
        writableDatabase.delete("pinned_tracks", "track_id = ?", arrayOf(trackId))
        filePath?.let { path ->
            runCatching { File(path).delete() }
        }
        refreshPinnedIds()
    }

    fun clearPinnedTracks() {
        writableDatabase.delete("pinned_tracks", null, null)
        runCatching {
            pinnedDir.listFiles()?.forEach { it.delete() }
        }
        refreshPinnedIds()
    }

    fun getPinnedBytes(): Long {
        readableDatabase.rawQuery("SELECT COALESCE(SUM(size_bytes), 0) FROM pinned_tracks", null)
            .use { cursor ->
                return if (cursor.moveToFirst()) cursor.getLong(0) else 0L
            }
    }

    fun getPinnedTracks(): List<PinnedTrackEntry> {
        val result = mutableListOf<PinnedTrackEntry>()
        readableDatabase.rawQuery(
            "SELECT track_json, local_file_path, size_bytes, downloaded_at_ms FROM pinned_tracks ORDER BY downloaded_at_ms DESC",
            null
        ).use { cursor ->
            while (cursor.moveToNext()) {
                val trackJson = cursor.getString(0)
                val path = cursor.getString(1)
                val size = cursor.getLong(2)
                val downloadedAt = cursor.getLong(3)
                val track = runCatching { json.decodeFromString<TrackDto>(trackJson).normalized() }
                    .getOrNull() ?: continue
                result.add(
                    PinnedTrackEntry(
                        track = track,
                        localFilePath = path,
                        sizeBytes = size,
                        downloadedAtEpochMs = downloadedAt
                    )
                )
            }
        }
        return result
    }

    private fun queryPinnedIds(): Set<String> {
        val ids = LinkedHashSet<String>()
        readableDatabase.rawQuery("SELECT track_id, local_file_path FROM pinned_tracks", null)
            .use { cursor ->
                while (cursor.moveToNext()) {
                    val id = cursor.getString(0)
                    val path = cursor.getString(1)
                    if (File(path).exists()) {
                        ids.add(id)
                    }
                }
            }
        return ids
    }

    private fun refreshPinnedIds() {
        _pinnedTrackIdsFlow.value = runCatching { queryPinnedIds() }.getOrDefault(emptySet())
    }

    // --- Lyrics & Translation Cache ---

    fun getCachedLyrics(trackId: String): LyricsResponseDto? {
        readableDatabase.rawQuery(
            "SELECT content, is_synced, source FROM lyrics_cache WHERE track_id = ?",
            arrayOf(trackId)
        ).use { cursor ->
            if (!cursor.moveToFirst()) return null
            val content = if (cursor.isNull(0)) null else cursor.getString(0)
            val isSynced = cursor.getInt(1) == 1
            val source = cursor.getString(2)
            return LyricsResponseDto(
                trackId = trackId,
                content = content,
                isSynced = isSynced,
                source = source
            )
        }
    }

    fun putCachedLyrics(lyrics: LyricsResponseDto) {
        val cv = ContentValues().apply {
            put("track_id", lyrics.trackId)
            if (lyrics.content != null) put("content", lyrics.content) else putNull("content")
            put("is_synced", if (lyrics.isSynced) 1 else 0)
            put("source", lyrics.source)
            put("fetched_at_ms", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict(
            "lyrics_cache",
            null,
            cv,
            SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    fun getCachedTranslation(trackId: String, targetLang: String): String? {
        val key = translationKey(trackId, targetLang)
        readableDatabase.rawQuery(
            "SELECT translated FROM translations_cache WHERE cache_key = ?",
            arrayOf(key)
        ).use { cursor ->
            return if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    }

    fun putCachedTranslation(trackId: String, targetLang: String, translated: String) {
        if (translated.isBlank()) return
        val key = translationKey(trackId, targetLang)
        val cv = ContentValues().apply {
            put("cache_key", key)
            put("target_lang", targetLang)
            put("translated", translated)
            put("created_at_ms", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict(
            "translations_cache",
            null,
            cv,
            SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    private fun translationKey(trackId: String, targetLang: String): String =
        "$trackId::${targetLang.trim().lowercase()}"

    // --- Pending Offline Ops ---

    fun enqueuePendingLike(trackId: String, liked: Boolean) {
        val payload = buildJsonObject {
            put("trackId", trackId)
            put("liked", liked)
        }
        insertPendingOp(OP_LIKE, json.encodeToString(payload))
    }

    fun enqueuePendingPlay(trackId: String, listenedSec: Double) {
        if (!listenedSec.isFinite() || listenedSec <= 0.0) return
        val payload = buildJsonObject {
            put("trackId", trackId)
            put("listenedSec", listenedSec)
            put("playedAt", Instant.now().toString())
        }
        insertPendingOp(OP_PLAY, json.encodeToString(payload))
    }

    private fun insertPendingOp(opType: String, payloadJson: String) {
        val cv = ContentValues().apply {
            put("op_type", opType)
            put("payload_json", payloadJson)
            put("created_at_ms", System.currentTimeMillis())
        }
        writableDatabase.insert("pending_ops", null, cv)
    }

    suspend fun replayPendingOps(apiClient: MwlApiClient): Int = withContext(Dispatchers.IO) {
        val ops = mutableListOf<Triple<Long, String, String>>()
        readableDatabase.rawQuery(
            "SELECT id, op_type, payload_json FROM pending_ops ORDER BY id ASC",
            null
        ).use { cursor ->
            while (cursor.moveToNext()) {
                ops.add(Triple(cursor.getLong(0), cursor.getString(1), cursor.getString(2)))
            }
        }

        var replayed = 0
        for ((id, opType, payloadJson) in ops) {
            try {
                val obj = json.parseToJsonElement(payloadJson).jsonObject
                when (opType) {
                    OP_LIKE -> {
                        val trackId = obj["trackId"]?.jsonPrimitive?.content.orEmpty()
                        val liked = obj["liked"]?.jsonPrimitive?.booleanOrNull ?: false
                        if (trackId.isNotEmpty()) {
                            apiClient.setLike(trackId, liked)
                        }
                    }
                    OP_PLAY -> {
                        val trackId = obj["trackId"]?.jsonPrimitive?.content.orEmpty()
                        val listenedSec = obj["listenedSec"]?.jsonPrimitive?.doubleOrNull ?: 0.0
                        val playedAt = obj["playedAt"]?.jsonPrimitive?.content
                        if (trackId.isNotEmpty() && listenedSec > 0.0) {
                            apiClient.recordPlay(
                                trackId = trackId,
                                listenedSec = listenedSec,
                                playedAt = playedAt
                            )
                        }
                    }
                }
                writableDatabase.delete("pending_ops", "id = ?", arrayOf(id.toString()))
                replayed++
            } catch (err: MwlApiException) {
                val isPermanentClientError = err.statusCode in 400..499 &&
                    err.statusCode != 401 &&
                    err.statusCode != 408 &&
                    err.statusCode != 429
                if (isPermanentClientError) {
                    // Drop unrecoverable 4xx operations so the FIFO queue never stalls forever.
                    writableDatabase.delete("pending_ops", "id = ?", arrayOf(id.toString()))
                } else {
                    break
                }
            } catch (_: IOException) {
                break
            } catch (_: Exception) {
                // Drop malformed payloads so subsequent ops can flush.
                writableDatabase.delete("pending_ops", "id = ?", arrayOf(id.toString()))
            }
        }
        replayed
    }

    // --- Sync Meta & Cleanup ---

    fun getLastSyncAt(): String? {
        readableDatabase.rawQuery(
            "SELECT value FROM sync_meta WHERE key = ?",
            arrayOf(META_LAST_SYNC_AT)
        ).use { cursor ->
            return if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    }

    fun setLastSyncAt(isoTimestamp: String) {
        val cv = ContentValues().apply {
            put("key", META_LAST_SYNC_AT)
            put("value", isoTimestamp)
        }
        writableDatabase.insertWithOnConflict(
            "sync_meta",
            null,
            cv,
            SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    fun clearAllOnLogout() {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("tracks", null, null)
            db.delete("albums", null, null)
            db.delete("artists", null, null)
            db.delete("playlists", null, null)
            db.delete("playlist_tracks", null, null)
            db.delete("pinned_tracks", null, null)
            db.delete("lyrics_cache", null, null)
            db.delete("translations_cache", null, null)
            db.delete("pending_ops", null, null)
            db.delete("sync_meta", null, null)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        runCatching {
            pinnedDir.listFiles()?.forEach { it.delete() }
        }
        _pinnedTrackIdsFlow.value = emptySet()
    }

    private companion object {
        const val DB_NAME = "mwl_offline.db"
        const val DB_VERSION = 1
        const val PINNED_DIR_NAME = "pinned_audio"
        const val OP_LIKE = "like"
        const val OP_PLAY = "play"
        const val META_LAST_SYNC_AT = "last_sync_at"

        fun sha256Hex(input: String): String {
            val bytes = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
            val chars = CharArray(bytes.size * 2)
            val hex = "0123456789abcdef"
            for (i in bytes.indices) {
                val v = bytes[i].toInt() and 0xFF
                chars[i * 2] = hex[v ushr 4]
                chars[i * 2 + 1] = hex[v and 0x0F]
            }
            return String(chars)
        }
    }
}
