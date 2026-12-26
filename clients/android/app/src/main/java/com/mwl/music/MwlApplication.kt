package com.mwl.music

import android.app.Application
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.disk.DiskCache
import coil.memory.MemoryCache
import com.mwl.music.data.AuthHeaderInterceptor
import com.mwl.music.data.AuthTokenManager
import com.mwl.music.data.MwlApiClient
import com.mwl.music.data.OfflineCacheManager
import com.mwl.music.data.OfflineStore
import com.mwl.music.data.SettingsStore
import com.mwl.music.data.TokenRefreshAuthenticator
import com.mwl.music.data.TokenStore
import com.mwl.music.player.CoverPaletteExtractor
import com.mwl.music.player.PlaybackManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

class MwlApplication : Application(), ImageLoaderFactory {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    lateinit var tokenStore: TokenStore
        private set
    lateinit var tokenManager: AuthTokenManager
        private set
    lateinit var settingsStore: SettingsStore
        private set
    lateinit var httpClient: OkHttpClient
        private set
    lateinit var externalHttpClient: OkHttpClient
        private set
    lateinit var apiClient: MwlApiClient
        private set
    lateinit var offlineStore: OfflineStore
        private set
    lateinit var offlineCache: OfflineCacheManager
        private set
    lateinit var playbackManager: PlaybackManager
        private set
    lateinit var coverPaletteExtractor: CoverPaletteExtractor
        private set

    override fun onCreate() {
        super.onCreate()
        tokenStore = TokenStore(this)
        settingsStore = SettingsStore(this)
        // TokenStore.clear() fires sessionFlow -> null before this callback, which PlaybackManager
        // observes to stop and clear playback automatically.
        tokenManager = AuthTokenManager(
            store = tokenStore,
            onSessionExpired = {}
        )
        externalHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
        // AuthHeaderInterceptor and TokenRefreshAuthenticator are origin-scoped so third-party
        // hosts never receive Bearer tokens.
        httpClient = OkHttpClient.Builder()
            .addInterceptor(AuthHeaderInterceptor(tokenManager))
            .authenticator(TokenRefreshAuthenticator(tokenManager))
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
        apiClient = MwlApiClient(httpClient, tokenStore)
        offlineStore = OfflineStore(this)
        offlineCache = OfflineCacheManager(
            context = this,
            httpClient = httpClient,
            maxAutoCacheBytes = settingsStore.current.autoCacheMaxBytes
        )
        coverPaletteExtractor = CoverPaletteExtractor(this)
        playbackManager = PlaybackManager(
            context = this,
            apiClient = apiClient,
            offlineStore = offlineStore,
            tokenStore = tokenStore
        )

        appScope.launch {
            settingsStore.settingsFlow
                .map { it.autoCacheMaxBytes }
                .distinctUntilChanged()
                .drop(1)
                .collect { maxBytes ->
                    offlineCache.updateMaxAutoCacheBytes(maxBytes)
                }
        }
    }

    override fun newImageLoader(): ImageLoader =
        ImageLoader.Builder(this)
            .okHttpClient(httpClient)
            .memoryCache {
                MemoryCache.Builder(this)
                    .maxSizePercent(0.20)
                    .build()
            }
            .diskCache {
                DiskCache.Builder()
                    .directory(cacheDir.resolve("image_cache"))
                    .maxSizeBytes(100L * 1024L * 1024L)
                    .build()
            }
            .respectCacheHeaders(false)
            .build()
}
