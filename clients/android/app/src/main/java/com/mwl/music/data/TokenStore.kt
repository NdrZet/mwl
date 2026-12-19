package com.mwl.music.data

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

class TokenStore(context: Context) {
    private val json = Json { ignoreUnknownKeys = true }

    private val masterKey = MasterKey.Builder(context)
        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        .build()

    private val prefs = EncryptedSharedPreferences.create(
        context,
        "mwl_secure_session",
        masterKey,
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    @Volatile
    private var cached: StoredSession? = loadFromPrefs()

    private fun loadFromPrefs(): StoredSession? {
        val raw = prefs.getString(KEY_SESSION, null) ?: return null
        return runCatching { json.decodeFromString<StoredSession>(raw) }.getOrNull()
    }

    fun get(): StoredSession? = cached

    fun save(serverUrl: String, tokens: AuthTokensResponse) {
        val normalized = serverUrl.trim().trimEnd('/') + "/"
        val expiresAt = System.currentTimeMillis() + (tokens.expiresIn.coerceAtLeast(60) * 1000L)
        val session = StoredSession(
            serverUrl = normalized,
            accessToken = tokens.accessToken,
            refreshToken = tokens.refreshToken,
            accessExpiresAtEpochMs = expiresAt,
            username = tokens.user.username,
            role = tokens.user.role
        )
        cached = session
        prefs.edit().putString(KEY_SESSION, json.encodeToString(session)).apply()
    }

    fun clear() {
        cached = null
        prefs.edit().remove(KEY_SESSION).apply()
    }

    private companion object {
        const val KEY_SESSION = "session_v1"
    }
}
