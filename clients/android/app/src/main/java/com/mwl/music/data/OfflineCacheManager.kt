package com.mwl.music.data

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import okhttp3.OkHttpClient
import java.io.File

@OptIn(UnstableApi::class)
class OfflineCacheManager(
    context: Context,
    httpClient: OkHttpClient,
    maxAutoCacheBytes: Long = DEFAULT_MAX_CACHE_BYTES
) {
    private val cacheDir = File(context.filesDir, "audio_cache")
    private val databaseProvider = StandaloneDatabaseProvider(context)
    val simpleCache: SimpleCache = SimpleCache(
        cacheDir,
        LeastRecentlyUsedCacheEvictor(maxAutoCacheBytes),
        databaseProvider
    )

    val cacheDataSourceFactory: CacheDataSource.Factory = CacheDataSource.Factory()
        .setCache(simpleCache)
        .setUpstreamDataSourceFactory(OkHttpDataSource.Factory(httpClient))
        .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

    val cacheSizeBytes: Long
        get() = simpleCache.cacheSpace

    fun release() {
        simpleCache.release()
    }

    companion object {
        const val DEFAULT_MAX_CACHE_BYTES: Long = 2L * 1024L * 1024L * 1024L // 2 GB
    }
}
