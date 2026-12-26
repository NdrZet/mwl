package com.mwl.music.data

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Authenticator
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.Route
import java.io.IOException
import java.util.concurrent.TimeUnit

interface SessionBacking {
    fun get(): StoredSession?
    fun generation(): Long
    fun save(serverUrl: String, tokens: AuthTokensResponse, expectedGeneration: Long? = null): Boolean
    fun clear(expectedGeneration: Long? = null)
}

class AuthTokenManager(
    private val store: SessionBacking,
    private val onSessionExpired: () -> Unit = {},
    private val refreshClient: OkHttpClient = defaultRefreshClient(),
    private val nowMs: () -> Long = System::currentTimeMillis
) {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }
    private val lock = Any()

    internal fun isServerOrigin(url: HttpUrl): Boolean =
        isSameServerOrigin(url, store.get()?.serverUrl)

    fun getValidAccessToken(
        forceRefresh: Boolean = false,
        failedAccessToken: String? = null
    ): String? {
        val current = store.get() ?: return null
        if (!forceRefresh && current.accessExpiresAtEpochMs - EXPIRY_SKEW_MS > nowMs()) {
            return current.accessToken
        }

        synchronized(lock) {
            val latest = store.get() ?: return null
            val startGen = store.generation()

            if (!forceRefresh && latest.accessExpiresAtEpochMs - EXPIRY_SKEW_MS > nowMs()) {
                return latest.accessToken
            }

            // If another thread already rotated the access token while we waited for the lock,
            // reuse it instead of replaying a spent refresh token.
            if (forceRefresh && failedAccessToken != null &&
                latest.accessToken != failedAccessToken &&
                latest.accessExpiresAtEpochMs - EXPIRY_SKEW_MS > nowMs()
            ) {
                return latest.accessToken
            }
            if (forceRefresh && failedAccessToken == null &&
                latest.accessToken != current.accessToken &&
                latest.accessExpiresAtEpochMs - EXPIRY_SKEW_MS > nowMs()
            ) {
                return latest.accessToken
            }

            val payload = buildJsonObject { put("refreshToken", latest.refreshToken) }
            val body = json.encodeToString(payload).toRequestBody(JSON_MEDIA_TYPE)
            val request = Request.Builder()
                .url("${latest.serverUrl}api/v1/auth/refresh")
                .post(body)
                .build()

            val outcome = try {
                refreshClient.newCall(request).execute().use { res ->
                    when {
                        res.code == 401 -> RefreshOutcome.Unauthorized
                        !res.isSuccessful -> RefreshOutcome.TransientFailure
                        else -> {
                            val raw = res.body?.string()
                            val tokens = if (!raw.isNullOrBlank()) {
                                runCatching { json.decodeFromString<AuthTokensResponse>(raw) }.getOrNull()
                            } else {
                                null
                            }
                            if (tokens != null) RefreshOutcome.Success(tokens) else RefreshOutcome.TransientFailure
                        }
                    }
                }
            } catch (_: IOException) {
                RefreshOutcome.TransientFailure
            }

            return when (outcome) {
                is RefreshOutcome.Success -> {
                    val saved = store.save(latest.serverUrl, outcome.tokens, expectedGeneration = startGen)
                    if (saved) outcome.tokens.accessToken else null
                }
                RefreshOutcome.Unauthorized -> {
                    if (store.generation() == startGen) {
                        store.clear(expectedGeneration = startGen)
                        if (store.generation() == startGen + 1L) {
                            onSessionExpired()
                        }
                    }
                    null
                }
                RefreshOutcome.TransientFailure -> null
            }
        }
    }

    private sealed interface RefreshOutcome {
        data class Success(val tokens: AuthTokensResponse) : RefreshOutcome
        data object Unauthorized : RefreshOutcome
        data object TransientFailure : RefreshOutcome
    }

    companion object {
        private const val EXPIRY_SKEW_MS = 30_000L
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        private fun defaultRefreshClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .build()

        internal fun isSameServerOrigin(url: HttpUrl, serverUrl: String?): Boolean {
            val base = serverUrl?.toHttpUrlOrNull() ?: return false
            return url.scheme.equals(base.scheme, ignoreCase = true) &&
                url.host.equals(base.host, ignoreCase = true) &&
                url.port == base.port
        }

        internal fun isPublicAuthPath(path: String): Boolean =
            path.endsWith("/api/v1/auth/login") ||
                path.endsWith("/api/v1/auth/register") ||
                path.endsWith("/api/v1/auth/refresh") ||
                path.startsWith("/health/")
    }
}

class AuthHeaderInterceptor(private val tokenManager: AuthTokenManager) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        if (!tokenManager.isServerOrigin(original.url)) {
            return chain.proceed(original)
        }
        if (AuthTokenManager.isPublicAuthPath(original.url.encodedPath)) {
            return chain.proceed(original)
        }

        val token = tokenManager.getValidAccessToken(forceRefresh = false)
        val request = if (token != null) {
            original.newBuilder()
                .header("Authorization", "Bearer $token")
                .build()
        } else {
            original
        }
        return chain.proceed(request)
    }
}

class TokenRefreshAuthenticator(private val tokenManager: AuthTokenManager) : Authenticator {
    override fun authenticate(route: Route?, response: Response): Request? {
        if (responseCount(response) >= 2) return null
        if (!tokenManager.isServerOrigin(response.request.url)) return null

        val path = response.request.url.encodedPath
        if (AuthTokenManager.isPublicAuthPath(path)) return null

        val authHeader = response.request.header("Authorization")
        val failedAccessToken = if (authHeader != null && authHeader.startsWith("Bearer ", ignoreCase = true)) {
            authHeader.substring(7).trim().ifEmpty { null }
        } else {
            null
        }

        val refreshed = tokenManager.getValidAccessToken(
            forceRefresh = true,
            failedAccessToken = failedAccessToken
        ) ?: return null

        return response.request.newBuilder()
            .header("Authorization", "Bearer $refreshed")
            .build()
    }

    private fun responseCount(response: Response): Int {
        var count = 1
        var prior = response.priorResponse
        while (prior != null) {
            count++
            prior = prior.priorResponse
        }
        return count
    }
}
