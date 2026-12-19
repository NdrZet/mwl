package com.mwl.music

import android.app.Application
import com.mwl.music.data.AuthHeaderInterceptor
import com.mwl.music.data.AuthTokenManager
import com.mwl.music.data.MwlApiClient
import com.mwl.music.data.OfflineCacheManager
import com.mwl.music.data.TokenRefreshAuthenticator
import com.mwl.music.data.TokenStore
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

class MwlApplication : Application() {
    lateinit var tokenStore: TokenStore
        private set
    lateinit var tokenManager: AuthTokenManager
        private set
    lateinit var httpClient: OkHttpClient
        private set
    lateinit var apiClient: MwlApiClient
        private set
    lateinit var offlineCache: OfflineCacheManager
        private set

    override fun onCreate() {
        super.onCreate()
        tokenStore = TokenStore(this)
        tokenManager = AuthTokenManager(tokenStore)
        httpClient = OkHttpClient.Builder()
            .addInterceptor(AuthHeaderInterceptor(tokenManager))
            .authenticator(TokenRefreshAuthenticator(tokenManager))
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
        apiClient = MwlApiClient(httpClient, tokenStore)
        offlineCache = OfflineCacheManager(this, httpClient)
    }
}
