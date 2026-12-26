package com.mwl.music.data

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.FileDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.CacheEvictor
import androidx.media3.datasource.cache.CacheSpan
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import okhttp3.OkHttpClient
import java.io.File
import java.util.TreeSet

/**
 * LRU cache evictor whose byte budget can be adjusted at runtime without recreating SimpleCache.
 */
@OptIn(UnstableApi::class)
internal class MutableLruCacheEvictor(initialMaxBytes: Long) : CacheEvictor {
    @Volatile
    var maxBytes: Long = initialMaxBytes.coerceAtLeast(0L)
        private set

    private val leastRecentlyUsed = TreeSet<CacheSpan>(::compareSpans)
    private var currentSize: Long = 0L

    override fun requiresCacheSpanTouches(): Boolean = true

    override fun onCacheInitialized() {
        // Spans are populated through onSpanAdded callbacks during initialization.
    }

    override fun onStartFile(cache: Cache, key: String, position: Long, length: Long) {
        if (length >= 0L) {
            evictForIncoming(cache, length)
        }
    }

    override fun onSpanAdded(cache: Cache, span: CacheSpan) {
        synchronized(this) {
            leastRecentlyUsed.add(span)
            currentSize += span.length
        }
        evictForIncoming(cache, 0L)
    }

    override fun onSpanRemoved(cache: Cache, span: CacheSpan) {
        synchronized(this) {
            if (leastRecentlyUsed.remove(span)) {
                currentSize -= span.length
            }
        }
    }

    override fun onSpanTouched(cache: Cache, oldSpan: CacheSpan, newSpan: CacheSpan) {
        onSpanRemoved(cache, oldSpan)
        onSpanAdded(cache, newSpan)
    }

    fun updateMaxBytes(cache: Cache, newMaxBytes: Long) {
        val toRemove = ArrayList<CacheSpan>()
        synchronized(this) {
            maxBytes = newMaxBytes.coerceAtLeast(0L)
            var projected = currentSize
            for (span in leastRecentlyUsed) {
                if (projected <= maxBytes) break
                toRemove.add(span)
                projected -= span.length
            }
        }
        // Call removeSpan outside the evictor monitor to preserve SimpleCache -> evictor lock order.
        for (span in toRemove) {
            runCatching { cache.removeSpan(span) }
        }
    }

    private fun evictForIncoming(cache: Cache, incomingLength: Long) {
        while (true) {
            val candidate = synchronized(this) {
                if (currentSize + incomingLength <= maxBytes || leastRecentlyUsed.isEmpty()) {
                    return
                }
                leastRecentlyUsed.first()
            }
            val sizeBefore = synchronized(this) { leastRecentlyUsed.size }
            runCatching { cache.removeSpan(candidate) }
            val sizeAfter = synchronized(this) { leastRecentlyUsed.size }
            if (sizeAfter >= sizeBefore) {
                // Span could not be removed (e.g., locked); stop looping.
                return
            }
        }
    }

    private fun compareSpans(lhs: CacheSpan, rhs: CacheSpan): Int {
        val dt = lhs.lastTouchTimestamp - rhs.lastTouchTimestamp
        if (dt == 0L) {
            return lhs.compareTo(rhs)
        }
        return if (dt < 0L) -1 else 1
    }
}

@OptIn(UnstableApi::class)
private class SchemeRoutingDataSource(
    private val fileDataSource: FileDataSource,
    private val remoteCacheDataSource: DataSource
) : DataSource {
    private var active: DataSource? = null

    override fun addTransferListener(transferListener: TransferListener) {
        fileDataSource.addTransferListener(transferListener)
        remoteCacheDataSource.addTransferListener(transferListener)
    }

    override fun open(dataSpec: DataSpec): Long {
        val scheme = dataSpec.uri.scheme
        val selected = if (scheme.equals("file", ignoreCase = true)) {
            fileDataSource
        } else {
            remoteCacheDataSource
        }
        active = selected
        return selected.open(dataSpec)
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
        active?.read(buffer, offset, length) ?: -1

    override fun getUri(): Uri? = active?.uri

    override fun getResponseHeaders(): Map<String, List<String>> =
        active?.responseHeaders ?: emptyMap()

    override fun close() {
        try {
            active?.close()
        } finally {
            active = null
        }
    }
}

@OptIn(UnstableApi::class)
class OfflineCacheManager(
    context: Context,
    httpClient: OkHttpClient,
    maxAutoCacheBytes: Long = DEFAULT_MAX_CACHE_BYTES
) {
    private val cacheDir = File((context.applicationContext ?: context).filesDir, "audio_cache")
    private val databaseProvider = StandaloneDatabaseProvider(context.applicationContext ?: context)
    private val evictor = MutableLruCacheEvictor(maxAutoCacheBytes)

    val simpleCache: SimpleCache = SimpleCache(
        cacheDir,
        evictor,
        databaseProvider
    )

    val cacheDataSourceFactory: CacheDataSource.Factory = CacheDataSource.Factory()
        .setCache(simpleCache)
        .setUpstreamDataSourceFactory(OkHttpDataSource.Factory(httpClient))
        .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

    val mediaDataSourceFactory: DataSource.Factory = DataSource.Factory {
        SchemeRoutingDataSource(
            fileDataSource = FileDataSource(),
            remoteCacheDataSource = cacheDataSourceFactory.createDataSource()
        )
    }

    val cacheSizeBytes: Long
        get() = simpleCache.cacheSpace

    fun updateMaxAutoCacheBytes(maxBytes: Long) {
        evictor.updateMaxBytes(simpleCache, maxBytes)
    }

    fun clearAutoCache() {
        val keys = simpleCache.keys.toList()
        for (key in keys) {
            runCatching { simpleCache.removeResource(key) }
        }
    }

    fun release() {
        simpleCache.release()
    }

    companion object {
        const val DEFAULT_MAX_CACHE_BYTES: Long = 2L * 1024L * 1024L * 1024L // 2 GB
    }
}
