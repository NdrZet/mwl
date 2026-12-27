package com.mwl.music.player

import android.app.PendingIntent
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.CacheBitmapLoader
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.google.common.util.concurrent.MoreExecutors
import com.mwl.music.MwlApplication
import com.mwl.music.ui.MainActivity
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

@OptIn(UnstableApi::class)
class MwlPlaybackService : MediaSessionService() {
    private var mediaSession: MediaSession? = null
    private var bitmapExecutor: ExecutorService? = null
    private var exoPlayer: ExoPlayer? = null
    private var repeatLoopListener: Player.Listener? = null

    override fun onCreate() {
        super.onCreate()
        val app = application as MwlApplication
        val mediaSourceFactory = DefaultMediaSourceFactory(app.offlineCache.mediaDataSourceFactory)

        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        val player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(mediaSourceFactory)
            .setAudioAttributes(audioAttrs, /* handleAudioFocus = */ true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()

        val loopListener = object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) {
                    app.playbackManager.onServiceRepeatLoop(player.currentMediaItemIndex)
                }
            }

            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo,
                newPosition: Player.PositionInfo,
                reason: Int
            ) {
                if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION &&
                    oldPosition.mediaItemIndex == newPosition.mediaItemIndex &&
                    oldPosition.positionMs >= 1_000L &&
                    newPosition.positionMs < oldPosition.positionMs
                ) {
                    app.playbackManager.onServiceRepeatLoop(newPosition.mediaItemIndex)
                }
            }
        }
        exoPlayer = player
        repeatLoopListener = loopListener
        player.addListener(loopListener)

        val sessionActivity = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val executor = Executors.newSingleThreadExecutor()
        bitmapExecutor = executor
        val bitmapLoader = CacheBitmapLoader(
            DataSourceBitmapLoader(
                MoreExecutors.listeningDecorator(executor),
                OkHttpDataSource.Factory(app.httpClient),
                /* options = */ null,
                MAX_ARTWORK_DIMENSION_PX
            )
        )

        mediaSession = MediaSession.Builder(this, player)
            .setSessionActivity(sessionActivity)
            .setBitmapLoader(bitmapLoader)
            .build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? =
        mediaSession

    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = mediaSession?.player
        if (player == null ||
            !player.playWhenReady ||
            player.mediaItemCount == 0 ||
            player.playbackState == Player.STATE_ENDED
        ) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        repeatLoopListener?.let { listener ->
            exoPlayer?.removeListener(listener)
        }
        repeatLoopListener = null
        exoPlayer = null
        mediaSession?.run {
            player.release()
            release()
        }
        mediaSession = null
        bitmapExecutor?.shutdownNow()
        bitmapExecutor = null
        super.onDestroy()
    }

    private companion object {
        const val MAX_ARTWORK_DIMENSION_PX = 512
    }
}
