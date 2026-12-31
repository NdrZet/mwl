package com.mwl.music.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

class MwlApiException(
    val statusCode: Int,
    val errorCode: String,
    message: String
) : IOException(message)

class MwlApiClient(
    val httpClient: OkHttpClient,
    private val tokenStore: SessionBacking
) {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    @Volatile
    var baseUrl: String = tokenStore.get()?.serverUrl
        ?.let { runCatching { normalizeBaseUrl(it) }.getOrNull() }
        ?: DEFAULT_BASE_URL
        set(value) {
            field = normalizeBaseUrl(value)
        }

    private fun baseHttpUrl(): HttpUrl =
        baseUrl.toHttpUrlOrNull()
            ?: throw MwlApiException(0, "INVALID_URL", "Invalid server URL: $baseUrl")

    private fun urlBuilder(vararg segments: String): HttpUrl.Builder {
        val builder = baseHttpUrl().newBuilder()
        for (segment in segments) {
            builder.addPathSegment(segment)
        }
        return builder
    }

    private fun resolveServerUrl(relativeOrAbsolute: String): String {
        val trimmed = relativeOrAbsolute.trim()
        val parsedAbs = trimmed.toHttpUrlOrNull()
        if (parsedAbs != null) {
            return parsedAbs.toString()
        }
        val base = baseHttpUrl()
        val relative = if (trimmed.startsWith("/")) trimmed.substring(1) else trimmed
        return base.resolve(relative)?.toString()
            ?: throw MwlApiException(0, "INVALID_URL", "Unable to resolve URL: $trimmed")
    }

    fun streamUrl(trackId: String): String =
        urlBuilder("api", "v1", "tracks", trackId, "stream").build().toString()

    fun resolveTrackStreamUrl(track: TrackDto): String {
        val explicitStream = track.streamUrl?.takeIf { it.isNotBlank() }
        if (explicitStream != null) {
            return resolveServerUrl(explicitStream)
        }
        if (track.isExternal && !track.provider.isNullOrBlank() && !track.externalId.isNullOrBlank()) {
            return urlBuilder(
                "api",
                "v1",
                "discover",
                "stream",
                track.provider.trim().lowercase(),
                track.externalId.trim()
            ).build().toString()
        }
        return streamUrl(track.resolvedId)
    }

    fun coverUrl(trackId: String, size: String = "thumb"): String =
        urlBuilder("api", "v1", "tracks", trackId, "cover")
            .addQueryParameter("size", size)
            .build()
            .toString()

    fun resolveCoverUrl(track: TrackDto, size: String = "thumb"): String? {
        if (!track.coverHash.isNullOrBlank() && !track.isExternal) {
            return coverUrl(track.resolvedId, size)
        }
        val extCover = track.coverUrl?.takeIf { it.isNotBlank() }
        if (extCover != null) {
            val abs = extCover.toHttpUrlOrNull()
            return if (abs != null) {
                if (AuthTokenManager.isSameServerOrigin(abs, baseUrl)) {
                    abs.toString()
                } else {
                    discoverCoverUrl(extCover)
                }
            } else {
                resolveServerUrl(extCover)
            }
        }
        if (!track.coverHash.isNullOrBlank()) {
            return coverUrl(track.resolvedId, size)
        }
        return null
    }

    fun albumCoverUrl(albumId: String, size: String = "thumb"): String =
        urlBuilder("api", "v1", "albums", albumId, "cover")
            .addQueryParameter("size", size)
            .build()
            .toString()

    fun artistCoverUrl(artistId: String, size: String = "thumb"): String =
        urlBuilder("api", "v1", "artists", artistId, "cover")
            .addQueryParameter("size", size)
            .build()
            .toString()

    fun discoverCoverUrl(rawUrl: String): String =
        urlBuilder("api", "v1", "discover", "cover")
            .addQueryParameter("url", rawUrl)
            .build()
            .toString()

    // --- Auth ---

    suspend fun login(username: String, password: String, deviceName: String): AuthTokensResponse =
        withContext(Dispatchers.IO) {
            val normalizedBase = normalizeBaseUrl(baseUrl)
            baseUrl = normalizedBase
            val payload = buildJsonObject {
                put("username", username)
                put("password", password)
                put("deviceName", deviceName)
                put("platform", "android")
            }
            val url = urlBuilder("api", "v1", "auth", "login").build().toString()
            val res = postJson<AuthTokensResponse>(url, json.encodeToString(payload))
            tokenStore.save(normalizedBase, res)
            res
        }

    suspend fun registerWithInvite(
        inviteCode: String,
        username: String,
        password: String,
        deviceName: String,
        email: String? = null
    ): AuthTokensResponse = withContext(Dispatchers.IO) {
        val normalizedBase = normalizeBaseUrl(baseUrl)
        baseUrl = normalizedBase
        val payload = buildJsonObject {
            put("inviteCode", inviteCode)
            put("username", username)
            if (!email.isNullOrBlank()) put("email", email)
            put("password", password)
            put("deviceName", deviceName)
            put("platform", "android")
        }
        val url = urlBuilder("api", "v1", "auth", "register").build().toString()
        val res = postJson<AuthTokensResponse>(url, json.encodeToString(payload))
        tokenStore.save(normalizedBase, res)
        res
    }

    suspend fun logout() = withContext(Dispatchers.IO) {
        try {
            val req = Request.Builder()
                .url(urlBuilder("api", "v1", "auth", "logout").build())
                .post(EMPTY_BODY)
                .build()
            httpClient.newCall(req).execute().close()
        } catch (_: IOException) {
            // Always clear local session even if the server cannot be reached.
        } finally {
            tokenStore.clear()
        }
    }

    suspend fun getMe(): UserDto = withContext(Dispatchers.IO) {
        getJson(urlBuilder("api", "v1", "auth", "me").build().toString())
    }

    suspend fun getSessions(): List<SessionDto> = withContext(Dispatchers.IO) {
        getJson<ItemsResponse<SessionDto>>(
            urlBuilder("api", "v1", "auth", "sessions").build().toString()
        ).items
    }

    suspend fun revokeSession(sessionId: String) = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url(urlBuilder("api", "v1", "auth", "sessions", sessionId).build())
            .delete()
            .build()
        executeNoContent(req)
    }

    // --- Library ---

    suspend fun getTracksPage(
        limit: Int = 200,
        cursor: String? = null,
        sort: String = "title",
        artistId: String? = null,
        albumId: String? = null,
        likedOnly: Boolean = false
    ): PagedResponse<TrackDto> = withContext(Dispatchers.IO) {
        val builder = urlBuilder("api", "v1", "tracks")
            .addQueryParameter("limit", limit.coerceIn(1, 200).toString())
            .addQueryParameter("sort", sort)
            .addQueryParameter("likedOnly", likedOnly.toString())
        if (!cursor.isNullOrBlank()) builder.addQueryParameter("cursor", cursor)
        if (!artistId.isNullOrBlank()) builder.addQueryParameter("artistId", artistId)
        if (!albumId.isNullOrBlank()) builder.addQueryParameter("albumId", albumId)
        val page = getJson<PagedResponse<TrackDto>>(builder.build().toString())
        page.copy(items = page.items.map { it.normalized() })
    }

    suspend fun getTracks(
        limit: Int = 200,
        cursor: String? = null,
        sort: String = "title",
        artistId: String? = null,
        albumId: String? = null,
        likedOnly: Boolean = false
    ): List<TrackDto> = getTracksPage(limit, cursor, sort, artistId, albumId, likedOnly).items

    suspend fun getTrack(trackId: String): TrackDto = withContext(Dispatchers.IO) {
        getJson<TrackDto>(urlBuilder("api", "v1", "tracks", trackId).build().toString()).normalized()
    }

    suspend fun getAlbumsPage(
        limit: Int = 200,
        cursor: String? = null,
        sort: String = "title",
        artistId: String? = null
    ): PagedResponse<AlbumDto> = withContext(Dispatchers.IO) {
        val builder = urlBuilder("api", "v1", "albums")
            .addQueryParameter("limit", limit.coerceIn(1, 200).toString())
            .addQueryParameter("sort", sort)
        if (!cursor.isNullOrBlank()) builder.addQueryParameter("cursor", cursor)
        if (!artistId.isNullOrBlank()) builder.addQueryParameter("artistId", artistId)
        getJson(builder.build().toString())
    }

    suspend fun getAlbums(
        limit: Int = 200,
        cursor: String? = null,
        sort: String = "title",
        artistId: String? = null
    ): List<AlbumDto> = getAlbumsPage(limit, cursor, sort, artistId).items

    suspend fun getAlbumDetail(albumId: String): AlbumDetailDto = withContext(Dispatchers.IO) {
        val detail = getJson<AlbumDetailDto>(urlBuilder("api", "v1", "albums", albumId).build().toString())
        detail.copy(tracks = detail.tracks.map { it.normalized() })
    }

    suspend fun getArtistsPage(
        limit: Int = 200,
        cursor: String? = null
    ): PagedResponse<ArtistDto> = withContext(Dispatchers.IO) {
        val builder = urlBuilder("api", "v1", "artists")
            .addQueryParameter("limit", limit.coerceIn(1, 200).toString())
        if (!cursor.isNullOrBlank()) builder.addQueryParameter("cursor", cursor)
        getJson(builder.build().toString())
    }

    suspend fun getArtists(
        limit: Int = 200,
        cursor: String? = null
    ): List<ArtistDto> = getArtistsPage(limit, cursor).items

    suspend fun getArtistDetail(artistId: String): ArtistDetailDto = withContext(Dispatchers.IO) {
        val detail = getJson<ArtistDetailDto>(urlBuilder("api", "v1", "artists", artistId).build().toString())
        detail.copy(tracks = detail.tracks.map { it.normalized() })
    }

    suspend fun getArtistInfo(artistId: String): ArtistInfoDto = withContext(Dispatchers.IO) {
        getJson(urlBuilder("api", "v1", "artists", artistId, "info").build().toString())
    }

    suspend fun search(
        query: String,
        limit: Int = 50,
        types: String = "tracks,albums,artists",
        includeExternal: Boolean = true,
        quality: String? = null
    ): SearchResponseDto = withContext(Dispatchers.IO) {
        val builder = urlBuilder("api", "v1", "search")
            .addQueryParameter("q", query)
            .addQueryParameter("types", types)
            .addQueryParameter("limit", limit.coerceIn(1, 50).toString())
            .addQueryParameter("includeExternal", includeExternal.toString())
        if (!quality.isNullOrBlank()) {
            builder.addQueryParameter("quality", quality)
        }
        val res = getJson<SearchResponseDto>(builder.build().toString())
        res.copy(tracks = res.tracks.map { it.normalized() })
    }

    suspend fun resolveExternalTrack(request: ResolveExternalRequestDto): ResolveExternalResponseDto =
        withContext(Dispatchers.IO) {
            val url = urlBuilder("api", "v1", "tracks", "resolve-external").build().toString()
            val res = postJson<ResolveExternalResponseDto>(url, json.encodeToString(request))
            res.copy(track = res.track.normalized())
        }

    suspend fun sync(
        since: String? = null,
        limit: Int = 500,
        cursor: String? = null
    ): SyncResponseDto = withContext(Dispatchers.IO) {
        val builder = urlBuilder("api", "v1", "sync")
            .addQueryParameter("limit", limit.coerceIn(1, 2000).toString())
        if (!since.isNullOrBlank()) builder.addQueryParameter("since", since)
        if (!cursor.isNullOrBlank()) builder.addQueryParameter("cursor", cursor)
        val res = getJson<SyncResponseDto>(builder.build().toString())
        res.copy(tracks = res.tracks.map { it.normalized() })
    }

    // --- Media ---

    suspend fun getLyrics(trackId: String): LyricsResponseDto = withContext(Dispatchers.IO) {
        getJson(urlBuilder("api", "v1", "tracks", trackId, "lyrics").build().toString())
    }

    suspend fun translate(text: String, targetLang: String): TranslateResponseDto =
        withContext(Dispatchers.IO) {
            val payload = buildJsonObject {
                put("text", text)
                put("targetLang", targetLang)
            }
            val url = urlBuilder("api", "v1", "translate").build().toString()
            postJson(url, json.encodeToString(payload))
        }

    suspend fun romanize(text: String): RomanizeResponseDto = withContext(Dispatchers.IO) {
        val payload = buildJsonObject { put("text", text) }
        val url = urlBuilder("api", "v1", "romanize").build().toString()
        postJson(url, json.encodeToString(payload))
    }

    // --- User ---

    suspend fun getLikes(): List<String> = withContext(Dispatchers.IO) {
        getJson<LikesResponseDto>(urlBuilder("api", "v1", "me", "likes").build().toString()).trackIds
    }

    suspend fun setLike(trackId: String, liked: Boolean) = withContext(Dispatchers.IO) {
        val builder = Request.Builder().url(urlBuilder("api", "v1", "me", "likes", trackId).build())
        val req = if (liked) builder.put(EMPTY_BODY).build() else builder.delete().build()
        executeNoContent(req)
    }

    suspend fun getPlaylists(): List<PlaylistDto> = withContext(Dispatchers.IO) {
        getJson<ItemsResponse<PlaylistDto>>(
            urlBuilder("api", "v1", "me", "playlists").build().toString()
        ).items
    }

    suspend fun createPlaylist(name: String, description: String = ""): PlaylistDto =
        withContext(Dispatchers.IO) {
            val payload = buildJsonObject {
                put("name", name)
                put("description", description)
            }
            val url = urlBuilder("api", "v1", "me", "playlists").build().toString()
            postJson(url, json.encodeToString(payload))
        }

    suspend fun getPlaylistDetail(playlistId: String): PlaylistDetailDto = withContext(Dispatchers.IO) {
        val detail = getJson<PlaylistDetailDto>(
            urlBuilder("api", "v1", "me", "playlists", playlistId).build().toString()
        )
        detail.copy(tracks = detail.tracks.map { it.normalized() })
    }

    suspend fun updatePlaylist(
        playlistId: String,
        name: String? = null,
        description: String? = null
    ): PlaylistDto = withContext(Dispatchers.IO) {
        val payload = buildJsonObject {
            if (name != null) put("name", name)
            if (description != null) put("description", description)
        }
        val req = Request.Builder()
            .url(urlBuilder("api", "v1", "me", "playlists", playlistId).build())
            .patch(json.encodeToString(payload).toRequestBody(JSON_MEDIA_TYPE))
            .build()
        executeJson(req)
    }

    suspend fun deletePlaylist(playlistId: String) = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url(urlBuilder("api", "v1", "me", "playlists", playlistId).build())
            .delete()
            .build()
        executeNoContent(req)
    }

    suspend fun replacePlaylistTracks(
        playlistId: String,
        trackIds: List<String>
    ): PlaylistTracksUpdatedDto = withContext(Dispatchers.IO) {
        val payload = buildJsonObject {
            put("trackIds", buildJsonArray {
                trackIds.forEach { add(it) }
            })
        }
        val req = Request.Builder()
            .url(urlBuilder("api", "v1", "me", "playlists", playlistId, "tracks").build())
            .put(json.encodeToString(payload).toRequestBody(JSON_MEDIA_TYPE))
            .build()
        executeJson(req)
    }

    suspend fun recordPlay(
        trackId: String,
        listenedSec: Double,
        completed: Boolean? = null,
        skipped: Boolean? = null,
        sourceContext: String? = null,
        playedAt: String? = null
    ) = withContext(Dispatchers.IO) {
        if (!listenedSec.isFinite() || listenedSec <= 0.0) return@withContext
        val payload = buildJsonObject {
            put("trackId", trackId)
            put("listenedSec", listenedSec)
            if (completed != null) put("completed", completed)
            if (skipped != null) put("skipped", skipped)
            if (!sourceContext.isNullOrBlank()) put("sourceContext", sourceContext)
            if (!playedAt.isNullOrBlank()) put("playedAt", playedAt)
        }
        val req = Request.Builder()
            .url(urlBuilder("api", "v1", "me", "plays").build())
            .post(json.encodeToString(payload).toRequestBody(JSON_MEDIA_TYPE))
            .build()
        executeNoContent(req)
    }

    suspend fun getStats(range: String = "30d"): StatsResponseDto = withContext(Dispatchers.IO) {
        val url = urlBuilder("api", "v1", "me", "stats")
            .addQueryParameter("range", range)
            .build()
            .toString()
        getJson(url)
    }

    // --- Recommendations ---

    suspend fun getHomeRecommendations(includeExternal: Boolean = true): HomeRecommendationsDto =
        withContext(Dispatchers.IO) {
            val url = urlBuilder("api", "v1", "recommendations", "home")
                .addQueryParameter("includeExternal", includeExternal.toString())
                .build()
                .toString()
            val res = getJson<HomeRecommendationsDto>(url)
            res.copy(
                quickPicks = res.quickPicks.map { it.normalized() },
                recentlyPlayed = res.recentlyPlayed.map { it.normalized() },
                madeForYou = res.madeForYou.map { mix -> mix.copy(tracks = mix.tracks.map { it.normalized() }) },
                recommendedTracks = res.recommendedTracks.map { it.normalized() },
                becauseYouListenedTo = res.becauseYouListenedTo?.let { bylt ->
                    bylt.copy(
                        seedTrack = bylt.seedTrack?.normalized(),
                        tracks = bylt.tracks.map { it.normalized() }
                    )
                }
            )
        }

    suspend fun getRadio(
        trackId: String? = null,
        artistId: String? = null,
        limit: Int = 25,
        includeExternal: Boolean = true
    ): RadioResponseDto = withContext(Dispatchers.IO) {
        val builder = urlBuilder("api", "v1", "recommendations", "radio")
            .addQueryParameter("limit", limit.coerceIn(1, 100).toString())
            .addQueryParameter("includeExternal", includeExternal.toString())
        if (!trackId.isNullOrBlank()) builder.addQueryParameter("trackId", trackId)
        if (!artistId.isNullOrBlank()) builder.addQueryParameter("artistId", artistId)
        val res = getJson<RadioResponseDto>(builder.build().toString())
        res.copy(tracks = res.tracks.map { it.normalized() })
    }

    suspend fun getSimilarArtists(artistId: String): SimilarArtistsResponseDto =
        withContext(Dispatchers.IO) {
            getJson(
                urlBuilder("api", "v1", "recommendations", "similar-artists", artistId)
                    .build()
                    .toString()
            )
        }

    // --- Discover ---

    suspend fun getDiscoverCapabilities(): DiscoverCapabilitiesDto = withContext(Dispatchers.IO) {
        getJson(urlBuilder("api", "v1", "discover", "capabilities").build().toString())
    }

    suspend fun discoverSearch(
        query: String,
        type: String = "all",
        limit: Int = 20
    ): DiscoverSearchResponseDto = withContext(Dispatchers.IO) {
        val url = urlBuilder("api", "v1", "discover", "search")
            .addQueryParameter("q", query)
            .addQueryParameter("type", type)
            .addQueryParameter("limit", limit.coerceIn(1, 50).toString())
            .build()
            .toString()
        getJson(url)
    }

    suspend fun discoverTrending(limit: Int = 20): DiscoverTrendingResponseDto =
        withContext(Dispatchers.IO) {
            val url = urlBuilder("api", "v1", "discover", "trending")
                .addQueryParameter("limit", limit.coerceIn(1, 50).toString())
                .build()
                .toString()
            getJson(url)
        }

    suspend fun discoverRelated(
        artist: String = "",
        track: String = "",
        limit: Int = 20
    ): DiscoverRelatedResponseDto = withContext(Dispatchers.IO) {
        val url = urlBuilder("api", "v1", "discover", "related")
            .addQueryParameter("artist", artist)
            .addQueryParameter("track", track)
            .addQueryParameter("limit", limit.coerceIn(1, 50).toString())
            .build()
            .toString()
        getJson(url)
    }

    suspend fun enqueueImport(request: ImportTrackRequestDto): ImportJobDto =
        withContext(Dispatchers.IO) {
            val url = urlBuilder("api", "v1", "discover", "import").build().toString()
            postJson<ImportJobResponseDto>(url, json.encodeToString(request)).job
        }

    suspend fun getImportJobs(): List<ImportJobDto> = withContext(Dispatchers.IO) {
        getJson<ImportJobsResponseDto>(
            urlBuilder("api", "v1", "discover", "jobs").build().toString()
        ).jobs
    }

    suspend fun deleteImportJob(jobId: String) = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url(urlBuilder("api", "v1", "discover", "jobs", jobId).build())
            .delete()
            .build()
        executeNoContent(req)
    }

    // --- HTTP Helpers ---

    private inline fun <reified T> getJson(url: String): T {
        val req = Request.Builder().url(url).get().build()
        return executeJson(req)
    }

    private inline fun <reified T> postJson(url: String, jsonBody: String): T {
        val req = Request.Builder()
            .url(url)
            .post(jsonBody.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return executeJson(req)
    }

    private inline fun <reified T> executeJson(req: Request): T {
        httpClient.newCall(req).execute().use { res ->
            val raw = res.body?.string()
            if (!res.isSuccessful) throw parseError(res.code, raw)
            if (raw.isNullOrBlank()) {
                throw MwlApiException(res.code, "EMPTY_RESPONSE", "Empty response body")
            }
            return try {
                json.decodeFromString(raw)
            } catch (err: Exception) {
                throw MwlApiException(
                    res.code,
                    "INVALID_JSON",
                    "Failed to parse server response: ${err.message}"
                )
            }
        }
    }

    private fun executeNoContent(req: Request) {
        httpClient.newCall(req).execute().use { res ->
            if (!res.isSuccessful) {
                throw parseError(res.code, res.body?.string())
            }
        }
    }

    private fun parseError(status: Int, body: String?): MwlApiException {
        if (!body.isNullOrBlank()) {
            val env = runCatching { json.decodeFromString<ApiErrorEnvelope>(body) }.getOrNull()
            if (env?.error != null) {
                return MwlApiException(status, env.error.code, env.error.message)
            }
        }
        return MwlApiException(status, "HTTP_ERROR", "Request failed with status $status")
    }

    companion object {
        const val DEFAULT_BASE_URL = "https://music.example.com/"
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val EMPTY_BODY = ByteArray(0).toRequestBody(null)

        fun normalizeBaseUrl(raw: String): String {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) {
                throw MwlApiException(0, "INVALID_URL", "Server URL cannot be empty")
            }
            val parsed = trimmed.toHttpUrlOrNull()
                ?: throw MwlApiException(0, "INVALID_URL", "Invalid server URL: $trimmed")
            if (!parsed.scheme.equals("http", ignoreCase = true) &&
                !parsed.scheme.equals("https", ignoreCase = true)
            ) {
                throw MwlApiException(0, "INVALID_URL", "Server URL must use http:// or https://")
            }
            if (parsed.host.isBlank()) {
                throw MwlApiException(0, "INVALID_URL", "Server URL must include a host")
            }
            val cleaned = parsed.newBuilder()
                .query(null)
                .fragment(null)
                .build()
                .toString()
                .trimEnd('/')
            return "$cleaned/"
        }

        fun isCleartextServer(url: String): Boolean =
            url.trim().toHttpUrlOrNull()?.scheme?.equals("http", ignoreCase = true) == true
    }
}
