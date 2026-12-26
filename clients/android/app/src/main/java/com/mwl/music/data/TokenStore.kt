package com.mwl.music.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.IOException
import java.security.GeneralSecurityException
import java.util.concurrent.atomic.AtomicLong

class TokenStore(context: Context) : SessionBacking {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    private val stateLock = Any()
    private val prefs: SharedPreferences? = createEncryptedPrefs(context.applicationContext ?: context)

    val sessionGeneration: AtomicLong = AtomicLong(0L)

    @Volatile
    private var cached: StoredSession? = loadFromPrefs()

    private val _sessionFlow = MutableStateFlow(cached)
    val sessionFlow: StateFlow<StoredSession?> = _sessionFlow.asStateFlow()

    private fun createEncryptedPrefs(context: Context): SharedPreferences? {
        return runCatching { buildEncryptedPrefs(context) }
            .recoverCatching { err ->
                if (err is GeneralSecurityException || err is IOException) {
                    context.deleteSharedPreferences(PREFS_NAME)
                    buildEncryptedPrefs(context)
                } else {
                    throw err
                }
            }
            .getOrNull()
    }

    private fun buildEncryptedPrefs(context: Context): SharedPreferences {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        return EncryptedSharedPreferences.create(
            context,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    private fun loadFromPrefs(): StoredSession? {
        val raw = runCatching { prefs?.getString(KEY_SESSION, null) }.getOrNull() ?: return null
        return runCatching { json.decodeFromString<StoredSession>(raw) }.getOrNull()
    }

    override fun get(): StoredSession? = cached

    override fun generation(): Long = sessionGeneration.get()

    override fun save(
        serverUrl: String,
        tokens: AuthTokensResponse,
        expectedGeneration: Long?
    ): Boolean {
        val normalized = runCatching { MwlApiClient.normalizeBaseUrl(serverUrl) }
            .getOrElse { serverUrl.trim().trimEnd('/') + "/" }
        val expiresAt = System.currentTimeMillis() + (tokens.expiresIn.coerceAtLeast(60) * 1000L)
        val session = StoredSession(
            serverUrl = normalized,
            accessToken = tokens.accessToken,
            refreshToken = tokens.refreshToken,
            accessExpiresAtEpochMs = expiresAt,
            username = tokens.user.username,
            role = tokens.user.role
        )
        synchronized(stateLock) {
            if (expectedGeneration != null && sessionGeneration.get() != expectedGeneration) {
                return false
            }
            sessionGeneration.incrementAndGet()
            cached = session
            _sessionFlow.value = session
            runCatching {
                prefs?.edit()?.putString(KEY_SESSION, json.encodeToString(session))?.apply()
            }
            return true
        }
    }

    override fun clear(expectedGeneration: Long?) {
        synchronized(stateLock) {
            if (expectedGeneration != null && sessionGeneration.get() != expectedGeneration) {
                return
            }
            sessionGeneration.incrementAndGet()
            cached = null
            _sessionFlow.value = null
            runCatching {
                prefs?.edit()?.remove(KEY_SESSION)?.apply()
            }
        }
    }

    private companion object {
        const val PREFS_NAME = "mwl_secure_session"
        const val KEY_SESSION = "session_v1"
    }
}
