package com.mwl.music.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

class MwlApiException(val statusCode: Int, val errorCode: String, message: String) : IOException(message)

class MwlApiClient(
    val httpClient: OkHttpClient,
    private val tokenStore: TokenStore
) {
    private val json = Json { ignoreUnknownKeys = true }

    @Volatile
    var baseUrl: String = tokenStore.get()?.serverUrl ?: "https://music.example.com/"
        set(value) {
            field = value.trim().trimEnd('/') + "/"
        }

    fun streamUrl(trackId: String): String = "${baseUrl}api/v1/tracks/$trackId/stream"
    fun coverUrl(trackId: String, size: String = "thumb"): String =
        "${baseUrl}api/v1/tracks/$trackId/cover?size=$size"

    suspend fun login(username: String, password: String, deviceName: String): AuthTokensResponse =
        withContext(Dispatchers.IO) {
            val payload = buildJsonObject {
                put("username", username)
                put("password", password)
                put("deviceName", deviceName)
                put("platform", "android")
            }
            val res = postJson<AuthTokensResponse>("api/v1/auth/login", json.encodeToString(payload))
            tokenStore.save(baseUrl, res)
            res
        }

    suspend fun registerWithInvite(
        inviteCode: String,
        username: String,
        password: String,
        deviceName: String
    ): AuthTokensResponse = withContext(Dispatchers.IO) {
        val payload = buildJsonObject {
            put("inviteCode", inviteCode)
            put("username", username)
            put("password", password)
            put("deviceName", deviceName)
            put("platform", "android")
        }
        val res = postJson<AuthTokensResponse>("api/v1/auth/register", json.encodeToString(payload))
        tokenStore.save(baseUrl, res)
        res
    }

    suspend fun logout() = withContext(Dispatchers.IO) {
        try {
            val req = Request.Builder()
                .url("${baseUrl}api/v1/auth/logout")
                .post("".toRequestBody(null))
                .build()
            httpClient.newCall(req).execute().close()
        } finally {
            tokenStore.clear()
        }
    }

    suspend fun getTracks(limit: Int = 200, likedOnly: Boolean = false): List<TrackDto> =
        withContext(Dispatchers.IO) {
            val url = "${baseUrl}api/v1/tracks".toHttpUrlOrNull()!!
                .newBuilder()
                .addQueryParameter("limit", limit.coerceIn(1, 200).toString())
                .addQueryParameter("likedOnly", likedOnly.toString())
                .build()
            getJson<PagedResponse<TrackDto>>(url.toString()).items
        }

    suspend fun search(query: String, limit: Int = 50): SearchResponseDto =
        withContext(Dispatchers.IO) {
            val url = "${baseUrl}api/v1/search".toHttpUrlOrNull()!!
                .newBuilder()
                .addQueryParameter("q", query)
                .addQueryParameter("limit", limit.coerceIn(1, 50).toString())
                .build()
            getJson(url.toString())
        }

    suspend fun getPlaylists(): List<PlaylistDto> = withContext(Dispatchers.IO) {
        getJson<ItemsResponse<PlaylistDto>>("${baseUrl}api/v1/me/playlists").items
    }

    suspend fun getStats(range: String = "30d"): StatsResponseDto = withContext(Dispatchers.IO) {
        getJson("${baseUrl}api/v1/me/stats?range=$range")
    }

    suspend fun getLyrics(trackId: String): LyricsResponseDto = withContext(Dispatchers.IO) {
        getJson("${baseUrl}api/v1/tracks/$trackId/lyrics")
    }

    suspend fun setLike(trackId: String, liked: Boolean) = withContext(Dispatchers.IO) {
        val builder = Request.Builder().url("${baseUrl}api/v1/me/likes/$trackId")
        val req = if (liked) builder.put("".toRequestBody(null)).build() else builder.delete().build()
        httpClient.newCall(req).execute().use { res ->
            if (!res.isSuccessful) throw parseError(res.code, res.body?.string())
        }
    }

    suspend fun recordPlay(trackId: String, listenedSec: Double) = withContext(Dispatchers.IO) {
        if (!listenedSec.isFinite() || listenedSec <= 0) return@withContext
        val payload = buildJsonObject {
            put("trackId", trackId)
            put("listenedSec", listenedSec)
        }
        val req = Request.Builder()
            .url("${baseUrl}api/v1/me/plays")
            .post(json.encodeToString(payload).toRequestBody(JSON_MEDIA_TYPE))
            .build()
        httpClient.newCall(req).execute().use { res ->
            if (!res.isSuccessful) throw parseError(res.code, res.body?.string())
        }
    }

    private inline fun <reified T> getJson(url: String): T {
        val req = Request.Builder().url(url).get().build()
        httpClient.newCall(req).execute().use { res ->
            val raw = res.body?.string()
            if (!res.isSuccessful) throw parseError(res.code, raw)
            return json.decodeFromString(raw ?: throw MwlApiException(res.code, "EMPTY_RESPONSE", "Empty body"))
        }
    }

    private inline fun <reified T> postJson(path: String, jsonBody: String): T {
        val req = Request.Builder()
            .url("$baseUrl$path")
            .post(jsonBody.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        httpClient.newCall(req).execute().use { res ->
            val raw = res.body?.string()
            if (!res.isSuccessful) throw parseError(res.code, raw)
            return json.decodeFromString(raw ?: throw MwlApiException(res.code, "EMPTY_RESPONSE", "Empty body"))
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

    private companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}
