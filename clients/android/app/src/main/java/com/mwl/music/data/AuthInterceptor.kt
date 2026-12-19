package com.mwl.music.data

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.Authenticator
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.Route
import java.util.concurrent.TimeUnit

class AuthTokenManager(
    private val store: TokenStore,
    private val onSessionExpired: () -> Unit = {}
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val lock = Any()
    private val refreshClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    fun getValidAccessToken(forceRefresh: Boolean = false): String? {
        val current = store.get() ?: return null
        val skewMs = 30_000L
        if (!forceRefresh && current.accessExpiresAtEpochMs - skewMs > System.currentTimeMillis()) {
            return current.accessToken
        }

        synchronized(lock) {
            val latest = store.get() ?: return null
            if (!forceRefresh && latest.accessExpiresAtEpochMs - skewMs > System.currentTimeMillis()) {
                return latest.accessToken
            }
            if (forceRefresh && latest.accessToken != current.accessToken &&
                latest.accessExpiresAtEpochMs - skewMs > System.currentTimeMillis()
            ) {
                return latest.accessToken
            }

            val payload = buildJsonObject { put("refreshToken", latest.refreshToken) }
            val body = json.encodeToString(payload).toRequestBody(JSON_MEDIA_TYPE)
            val request = Request.Builder()
                .url("${latest.serverUrl}api/v1/auth/refresh")
                .post(body)
                .build()

            refreshClient.newCall(request).execute().use { res ->
                if (res.code == 401) {
                    store.clear()
                    onSessionExpired()
                    return null
                }
                if (!res.isSuccessful) return null
                val raw = res.body?.string() ?: return null
                val tokens = json.decodeFromString<AuthTokensResponse>(raw)
                store.save(latest.serverUrl, tokens)
                return tokens.accessToken
            }
        }
    }

    private companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}

class AuthHeaderInterceptor(private val tokenManager: AuthTokenManager) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        val path = original.url.encodedPath
        val isPublic = path.endsWith("/api/v1/auth/login") ||
            path.endsWith("/api/v1/auth/register") ||
            path.endsWith("/api/v1/auth/refresh") ||
            path.startsWith("/health/")

        if (isPublic) return chain.proceed(original)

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
        val path = response.request.url.encodedPath
        if (path.endsWith("/api/v1/auth/login") || path.endsWith("/api/v1/auth/refresh")) {
            return null
        }

        val refreshed = tokenManager.getValidAccessToken(forceRefresh = true) ?: return null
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
