package com.mwl.music.player

import android.content.ComponentName
import android.content.Context
import android.net.Uri
import android.os.Looper
import android.os.SystemClock
import androidx.compose.runtime.Immutable
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.mwl.music.data.MwlApiClient
import com.mwl.music.data.MwlApiException
import com.mwl.music.data.OfflineStore
import com.mwl.music.data.TokenStore
import com.mwl.music.data.TrackDto
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File
import java.io.IOException
import kotlin.math.max
import kotlin.math.min

enum class RepeatMode {
    OFF,
    ALL,
    ONE
}

enum class SleepTimerMode(val minutes: Int?) {
    OFF(null),
    MIN_15(15),
    MIN_30(30),
    MIN_45(45),
    MIN_60(60),
    END_OF_TRACK(null)
}

@Immutable
data class PlaybackUiState(
    val currentTrack: TrackDto? = null,
    val queue: List<TrackDto> = emptyList(),
    val currentIndex: Int = -1,
    val isPlaying: Boolean = false,
    val isBuffering: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val bufferedPositionMs: Long = 0L,
    val shuffleEnabled: Boolean = false,
    val repeatMode: RepeatMode = RepeatMode.OFF,
    val sourceContext: String? = null,
    val errorMessage: String? = null,
    val sleepTimerMode: SleepTimerMode = SleepTimerMode.OFF,
    val sleepTimerRemainingMs: Long? = null
)

object PlaybackLogic {
    data class QueueMutation<T>(
        val items: List<T>,
        val currentIndex: Int
    )

    data class SleepTimerState(
        val mode: SleepTimerMode = SleepTimerMode.OFF,
        val remainingMs: Long? = null
    )

    data class SleepTimerTick(
        val state: SleepTimerState,
        val shouldPause: Boolean
    )

    fun nextRepeatMode(current: RepeatMode): RepeatMode = when (current) {
        RepeatMode.OFF -> RepeatMode.ALL
        RepeatMode.ALL -> RepeatMode.ONE
        RepeatMode.ONE -> RepeatMode.OFF
    }

    fun minReportSeconds(durationSec: Double): Double {
        if (!durationSec.isFinite() || durationSec <= 0.0) {
            return DEFAULT_MIN_REPORT_SEC
        }
        return max(SHORT_TRACK_FLOOR_SEC, min(DEFAULT_MIN_REPORT_SEC, durationSec * 0.5))
    }

    fun shouldReportPlay(
        isExternal: Boolean,
        listenedSec: Double,
        durationSec: Double
    ): Boolean {
        if (isExternal || !listenedSec.isFinite() || listenedSec <= 0.0) {
            return false
        }
        return listenedSec >= minReportSeconds(durationSec)
    }

    fun isCompletedPlay(
        listenedSec: Double,
        durationSec: Double,
        endedNaturally: Boolean
    ): Boolean {
        if (endedNaturally) return true
        if (!durationSec.isFinite() || durationSec <= 0.0) return false
        return listenedSec >= durationSec * COMPLETION_RATIO
    }

    fun isSkippedPlay(
        listenedSec: Double,
        durationSec: Double,
        endedNaturally: Boolean
    ): Boolean {
        if (endedNaturally) return false
        if (!durationSec.isFinite() || durationSec <= 0.0) return false
        return !isCompletedPlay(listenedSec, durationSec, endedNaturally = false) &&
            listenedSec < min(MAX_SKIP_THRESHOLD_SEC, durationSec * 0.5)
    }

    fun <T> moveItem(
        items: List<T>,
        currentIndex: Int,
        fromIndex: Int,
        toIndex: Int
    ): QueueMutation<T> {
        if (fromIndex !in items.indices || toIndex !in items.indices || fromIndex == toIndex) {
            return QueueMutation(items, currentIndex)
        }
        val mutable = items.toMutableList()
        val moved = mutable.removeAt(fromIndex)
        mutable.add(toIndex, moved)
        val updatedIndex = when {
            currentIndex == fromIndex -> toIndex
            fromIndex < currentIndex && toIndex >= currentIndex -> currentIndex - 1
            fromIndex > currentIndex && toIndex <= currentIndex -> currentIndex + 1
            else -> currentIndex
        }
        return QueueMutation(mutable, updatedIndex)
    }

    fun <T> removeAtAndAdjustIndex(
        items: List<T>,
        currentIndex: Int,
        removeIndex: Int
    ): QueueMutation<T> {
        if (removeIndex !in items.indices) {
            return QueueMutation(items, currentIndex)
        }
        val mutable = items.toMutableList()
        mutable.removeAt(removeIndex)
        val updatedIndex = when {
            mutable.isEmpty() -> -1
            removeIndex < currentIndex -> currentIndex - 1
            removeIndex == currentIndex -> currentIndex.coerceAtMost(mutable.lastIndex)
            else -> currentIndex
        }
        return QueueMutation(mutable, updatedIndex)
    }

    fun insertNextIndex(queueSize: Int, currentIndex: Int): Int {
        if (queueSize <= 0) return 0
        if (currentIndex !in 0 until queueSize) return queueSize
        return (currentIndex + 1).coerceAtMost(queueSize)
    }

    fun initialSleepTimer(mode: SleepTimerMode): SleepTimerState = when (mode) {
        SleepTimerMode.OFF -> SleepTimerState(SleepTimerMode.OFF, null)
        SleepTimerMode.END_OF_TRACK -> SleepTimerState(SleepTimerMode.END_OF_TRACK, null)
        else -> SleepTimerState(mode, (mode.minutes ?: 0) * 60_000L)
    }

    fun tickSleepTimer(current: SleepTimerState, elapsedMs: Long): SleepTimerTick {
        if (current.mode == SleepTimerMode.OFF || current.mode == SleepTimerMode.END_OF_TRACK) {
            return SleepTimerTick(current, shouldPause = false)
        }
        val remaining = current.remainingMs
            ?: return SleepTimerTick(SleepTimerState(), shouldPause = false)
        val nextRemaining = (remaining - elapsedMs.coerceAtLeast(0L)).coerceAtLeast(0L)
        return if (nextRemaining <= 0L) {
            SleepTimerTick(SleepTimerState(SleepTimerMode.OFF, null), shouldPause = true)
        } else {
            SleepTimerTick(SleepTimerState(current.mode, nextRemaining), shouldPause = false)
        }
    }

    fun onTrackEndedForSleepTimer(
        current: SleepTimerState,
        isTrackBoundary: Boolean
    ): SleepTimerTick {
        return if (current.mode == SleepTimerMode.END_OF_TRACK && isTrackBoundary) {
            SleepTimerTick(SleepTimerState(SleepTimerMode.OFF, null), shouldPause = true)
        } else {
            SleepTimerTick(current, shouldPause = false)
        }
    }

    fun isRepeatAutoDiscontinuity(
        reason: Int,
        repeatMode: RepeatMode,
        oldMediaIndex: Int,
        newMediaIndex: Int,
        oldPositionMs: Long,
        newPositionMs: Long
    ): Boolean = reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION &&
        oldMediaIndex >= 0 &&
        oldMediaIndex == newMediaIndex &&
        (repeatMode == RepeatMode.ONE || repeatMode == RepeatMode.ALL) &&
        oldPositionMs >= REPEAT_MIN_OLD_POSITION_MS &&
        newPositionMs < oldPositionMs

    fun isRepeatWrapByPolling(
        repeatMode: RepeatMode,
        previousPositionMs: Long,
        currentPositionMs: Long,
        durationMs: Long,
        isUserSeekPending: Boolean
    ): Boolean = !isUserSeekPending &&
        (repeatMode == RepeatMode.ONE || repeatMode == RepeatMode.ALL) &&
        durationMs >= POLL_MIN_DURATION_MS &&
        previousPositionMs >= (durationMs - POLL_END_WINDOW_MS).coerceAtLeast(durationMs / 2L) &&
        currentPositionMs in 0L..POLL_START_WINDOW_MS &&
        currentPositionMs < previousPositionMs

    fun isDuplicateRepeatBoundary(
        lastBoundaryElapsedMs: Long?,
        nowElapsedMs: Long,
        dedupWindowMs: Long = DEFAULT_REPEAT_DEDUP_WINDOW_MS
    ): Boolean = lastBoundaryElapsedMs != null &&
        (nowElapsedMs - lastBoundaryElapsedMs) in 0L until dedupWindowMs

    private const val DEFAULT_MIN_REPORT_SEC = 10.0
    private const val SHORT_TRACK_FLOOR_SEC = 3.0
    private const val COMPLETION_RATIO = 0.85
    private const val MAX_SKIP_THRESHOLD_SEC = 30.0
    private const val REPEAT_MIN_OLD_POSITION_MS = 1_000L
    private const val POLL_MIN_DURATION_MS = 3_000L
    private const val POLL_END_WINDOW_MS = 2_000L
    private const val POLL_START_WINDOW_MS = 1_500L
    const val DEFAULT_REPEAT_DEDUP_WINDOW_MS = 1_500L
}

class PlaybackManager(
    context: Context,
    private val apiClient: MwlApiClient,
    private val offlineStore: OfflineStore,
    private val tokenStore: TokenStore
) {
    private val appContext = context.applicationContext ?: context
    private val mainScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _state = MutableStateFlow(PlaybackUiState())
    val state: StateFlow<PlaybackUiState> = _state.asStateFlow()

    private val pendingActions = ArrayDeque<(MediaController) -> Unit>()
    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var controller: MediaController? = null
    private var isConnecting = false

    private var positionPollJob: Job? = null
    private var sleepTimerJob: Job? = null

    private var activeTrackedTrack: TrackDto? = null
    private var activeTrackedSourceContext: String? = null
    private var listenedMsAccumulator = 0L
    private var lastPlayingTimestampMs: Long? = null
    private var reportedForCurrentActivation = false
    private var lastRepeatBoundaryElapsedMs: Long? = null
    private var lastPolledPositionMs: Long = 0L
    private var lastPolledMediaIndex: Int = -1
    private var ignorePollWrapUntilElapsedMs: Long = 0L

    private val playerListener = object : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            val active = controller
            if (isPlaying) {
                resumePlayAccumulator()
                startPositionPolling()
            } else {
                pausePlayAccumulator()
                stopPositionPolling()
            }
            _state.update { current ->
                current.copy(
                    isPlaying = isPlaying,
                    isBuffering = active?.playbackState == Player.STATE_BUFFERING
                )
            }
            if (active != null) {
                syncPosition(active)
            }
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            val active = controller ?: return
            when (playbackState) {
                Player.STATE_BUFFERING -> {
                    _state.update { it.copy(isBuffering = true) }
                }
                Player.STATE_READY -> {
                    _state.update { it.copy(isBuffering = false) }
                    syncPosition(active)
                }
                Player.STATE_ENDED -> {
                    pausePlayAccumulator()
                    stopPositionPolling()
                    flushCurrentPlay(endedNaturally = true)

                    val timerTick = PlaybackLogic.onTrackEndedForSleepTimer(
                        current = currentSleepTimerState(),
                        isTrackBoundary = true
                    )
                    if (timerTick.shouldPause) {
                        cancelSleepTimerJob()
                        active.pause()
                    }
                    _state.update { current ->
                        current.copy(
                            isPlaying = false,
                            isBuffering = false,
                            sleepTimerMode = timerTick.state.mode,
                            sleepTimerRemainingMs = timerTick.state.remainingMs
                        )
                    }
                    syncPosition(active)
                }
                Player.STATE_IDLE -> {
                    pausePlayAccumulator()
                    stopPositionPolling()
                    _state.update { it.copy(isBuffering = false, isPlaying = active.isPlaying) }
                }
            }
        }

        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            val active = controller ?: return
            val current = _state.value
            val newIndex = active.currentMediaItemIndex
            val newMediaId = mediaItem?.mediaId
            val previousId = activeTrackedTrack?.resolvedId

            val isSameItemRepeat = reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT &&
                (newIndex == current.currentIndex || newMediaId == previousId)
            if (isSameItemRepeat) {
                val pausedBySleepTimer = handleRepeatLoopBoundary(active)
                _state.update { state ->
                    val resolvedIndex = if (newIndex in state.queue.indices) newIndex else state.currentIndex
                    val resolvedTrack = state.queue.getOrNull(resolvedIndex) ?: state.currentTrack
                    state.copy(
                        currentIndex = resolvedIndex,
                        currentTrack = resolvedTrack,
                        durationMs = resolveDurationMs(active, resolvedTrack),
                        positionMs = if (pausedBySleepTimer) 0L else active.currentPosition.coerceAtLeast(0L),
                        bufferedPositionMs = active.bufferedPosition.coerceAtLeast(0L),
                        errorMessage = null
                    )
                }
                return
            }

            val isNaturalBoundary =
                reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO ||
                    reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT

            val timerTick = PlaybackLogic.onTrackEndedForSleepTimer(
                current = currentSleepTimerState(),
                isTrackBoundary = isNaturalBoundary
            )
            if (timerTick.shouldPause) {
                cancelSleepTimerJob()
                active.pause()
            }

            val nextTrack = current.queue.getOrNull(newIndex)
            val trackChanged = isNaturalBoundary ||
                newMediaId != previousId ||
                newIndex != current.currentIndex

            if (trackChanged) {
                flushCurrentPlay(endedNaturally = isNaturalBoundary)
                resetPlayAccumulator(nextTrack, current.sourceContext)
                if (active.isPlaying && !timerTick.shouldPause) {
                    resumePlayAccumulator()
                }
            }

            _state.update { state ->
                val resolvedIndex = if (newIndex in state.queue.indices) newIndex else state.currentIndex
                val resolvedTrack = state.queue.getOrNull(resolvedIndex) ?: state.currentTrack
                state.copy(
                    currentIndex = resolvedIndex,
                    currentTrack = resolvedTrack,
                    durationMs = resolveDurationMs(active, resolvedTrack),
                    positionMs = active.currentPosition.coerceAtLeast(0L),
                    bufferedPositionMs = active.bufferedPosition.coerceAtLeast(0L),
                    sleepTimerMode = timerTick.state.mode,
                    sleepTimerRemainingMs = timerTick.state.remainingMs,
                    errorMessage = if (trackChanged) null else state.errorMessage
                )
            }
        }

        override fun onPositionDiscontinuity(
            oldPosition: Player.PositionInfo,
            newPosition: Player.PositionInfo,
            reason: Int
        ) {
            if (PlaybackLogic.isRepeatAutoDiscontinuity(
                    reason = reason,
                    repeatMode = _state.value.repeatMode,
                    oldMediaIndex = oldPosition.mediaItemIndex,
                    newMediaIndex = newPosition.mediaItemIndex,
                    oldPositionMs = oldPosition.positionMs,
                    newPositionMs = newPosition.positionMs
                )
            ) {
                handleRepeatLoopBoundary(controller)
            }
        }

        override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) {
            _state.update { it.copy(shuffleEnabled = shuffleModeEnabled) }
        }

        override fun onRepeatModeChanged(repeatMode: Int) {
            _state.update { it.copy(repeatMode = repeatMode.toAppRepeatMode()) }
        }

        override fun onPlayerError(error: PlaybackException) {
            pausePlayAccumulator()
            stopPositionPolling()
            _state.update {
                it.copy(
                    isPlaying = false,
                    isBuffering = false,
                    errorMessage = mapPlaybackError(error)
                )
            }
        }
    }

    init {
        ensureConnected()
        observeSession()
    }

    fun playTracks(
        tracks: List<TrackDto>,
        startIndex: Int = 0,
        sourceContext: String? = null
    ) = runOnMain {
        val normalized = tracks.map { it.normalized() }
        if (normalized.isEmpty()) {
            stopAndClearInternal()
            return@runOnMain
        }
        val clampedIndex = startIndex.coerceIn(0, normalized.lastIndex)
        val targetTrack = normalized[clampedIndex]

        flushCurrentPlay(endedNaturally = false)
        resetPlayAccumulator(targetTrack, sourceContext)
        lastRepeatBoundaryElapsedMs = null
        lastPolledPositionMs = 0L
        lastPolledMediaIndex = -1
        ignorePollWrapUntilElapsedMs = SystemClock.elapsedRealtime() + POLL_WRAP_SUPPRESS_MS

        _state.update { current ->
            current.copy(
                currentTrack = targetTrack,
                queue = normalized,
                currentIndex = clampedIndex,
                isBuffering = true,
                positionMs = 0L,
                durationMs = trackDurationFallbackMs(targetTrack),
                bufferedPositionMs = 0L,
                sourceContext = sourceContext,
                errorMessage = null
            )
        }

        val mediaItems = normalized.map(::buildMediaItem)
        withController { player ->
            player.setMediaItems(mediaItems, clampedIndex, 0L)
            player.prepare()
            player.play()
        }
    }

    fun playTrackNext(track: TrackDto) = runOnMain {
        val normalized = track.normalized()
        val current = _state.value
        if (current.queue.isEmpty()) {
            playTracks(listOf(normalized), 0, current.sourceContext)
            return@runOnMain
        }
        val insertIndex = PlaybackLogic.insertNextIndex(current.queue.size, current.currentIndex)
        val updatedQueue = current.queue.toMutableList().apply {
            add(insertIndex, normalized)
        }
        _state.update { it.copy(queue = updatedQueue) }

        val mediaItem = buildMediaItem(normalized)
        withController { player ->
            if (player.mediaItemCount == 0) {
                rePrepareQueue(player, updatedQueue, current.currentIndex.coerceIn(0, updatedQueue.lastIndex), playWhenReady = false)
            } else {
                player.addMediaItem(insertIndex.coerceIn(0, player.mediaItemCount), mediaItem)
            }
        }
    }

    fun addToQueue(track: TrackDto) = runOnMain {
        val normalized = track.normalized()
        val current = _state.value
        if (current.queue.isEmpty()) {
            playTracks(listOf(normalized), 0, current.sourceContext)
            return@runOnMain
        }
        val updatedQueue = current.queue + normalized
        _state.update { it.copy(queue = updatedQueue) }

        val mediaItem = buildMediaItem(normalized)
        withController { player ->
            if (player.mediaItemCount == 0) {
                rePrepareQueue(player, updatedQueue, current.currentIndex.coerceIn(0, updatedQueue.lastIndex), playWhenReady = false)
            } else {
                player.addMediaItem(mediaItem)
            }
        }
    }

    fun removeFromQueue(index: Int) = runOnMain {
        val current = _state.value
        if (index !in current.queue.indices) return@runOnMain
        if (current.queue.size == 1) {
            stopAndClearInternal()
            return@runOnMain
        }

        val removedCurrent = index == current.currentIndex
        if (removedCurrent) {
            flushCurrentPlay(endedNaturally = false)
        }

        val mutation = PlaybackLogic.removeAtAndAdjustIndex(current.queue, current.currentIndex, index)
        val nextTrack = mutation.items.getOrNull(mutation.currentIndex)

        if (removedCurrent) {
            resetPlayAccumulator(nextTrack, current.sourceContext)
            lastRepeatBoundaryElapsedMs = null
            lastPolledPositionMs = 0L
            lastPolledMediaIndex = mutation.currentIndex
            ignorePollWrapUntilElapsedMs = SystemClock.elapsedRealtime() + POLL_WRAP_SUPPRESS_MS
        }

        _state.update { state ->
            state.copy(
                queue = mutation.items,
                currentIndex = mutation.currentIndex,
                currentTrack = nextTrack,
                positionMs = if (removedCurrent) 0L else state.positionMs,
                bufferedPositionMs = if (removedCurrent) 0L else state.bufferedPositionMs,
                durationMs = if (removedCurrent) trackDurationFallbackMs(nextTrack) else state.durationMs
            )
        }

        withController { player ->
            if (index in 0 until player.mediaItemCount) {
                player.removeMediaItem(index)
                if (removedCurrent && player.isPlaying) {
                    resumePlayAccumulator()
                }
            }
        }
    }

    fun moveQueueItem(fromIndex: Int, toIndex: Int) = runOnMain {
        val current = _state.value
        if (fromIndex !in current.queue.indices ||
            toIndex !in current.queue.indices ||
            fromIndex == toIndex
        ) {
            return@runOnMain
        }
        val mutation = PlaybackLogic.moveItem(current.queue, current.currentIndex, fromIndex, toIndex)
        _state.update { state ->
            state.copy(
                queue = mutation.items,
                currentIndex = mutation.currentIndex,
                currentTrack = mutation.items.getOrNull(mutation.currentIndex)
            )
        }
        withController { player ->
            if (fromIndex in 0 until player.mediaItemCount &&
                toIndex in 0 until player.mediaItemCount
            ) {
                player.moveMediaItem(fromIndex, toIndex)
            }
        }
    }

    fun skipToIndex(index: Int) = runOnMain {
        val current = _state.value
        if (index !in current.queue.indices) return@runOnMain
        val targetTrack = current.queue[index]
        if (index != current.currentIndex) {
            flushCurrentPlay(endedNaturally = false)
            resetPlayAccumulator(targetTrack, current.sourceContext)
        }
        lastRepeatBoundaryElapsedMs = null
        lastPolledPositionMs = 0L
        lastPolledMediaIndex = -1
        ignorePollWrapUntilElapsedMs = SystemClock.elapsedRealtime() + POLL_WRAP_SUPPRESS_MS
        _state.update {
            it.copy(
                currentIndex = index,
                currentTrack = targetTrack,
                positionMs = 0L,
                bufferedPositionMs = 0L,
                durationMs = trackDurationFallbackMs(targetTrack),
                errorMessage = null
            )
        }
        withController { player ->
            if (index in 0 until player.mediaItemCount) {
                player.seekTo(index, 0L)
                if (!player.isPlaying) {
                    player.play()
                }
            } else {
                rePrepareQueue(player, current.queue, index, playWhenReady = true)
            }
        }
    }

    fun clearQueue() = runOnMain {
        stopAndClearInternal()
    }

    fun togglePlayPause() = runOnMain {
        val current = _state.value
        withController { player ->
            if (player.mediaItemCount == 0 && current.currentTrack != null) {
                val queue = current.queue.ifEmpty { listOf(current.currentTrack) }
                val idx = current.currentIndex.coerceIn(0, queue.lastIndex)
                _state.update { it.copy(errorMessage = null) }
                resetPlayAccumulator(queue[idx], current.sourceContext)
                rePrepareQueue(player, queue, idx, playWhenReady = true)
                return@withController
            }
            if (player.playbackState == Player.STATE_ENDED) {
                _state.update { it.copy(errorMessage = null) }
                resetPlayAccumulator(current.currentTrack, current.sourceContext)
                lastRepeatBoundaryElapsedMs = null
                lastPolledPositionMs = 0L
                ignorePollWrapUntilElapsedMs = SystemClock.elapsedRealtime() + POLL_WRAP_SUPPRESS_MS
                player.seekTo(0L)
                player.play()
                return@withController
            }
            if (player.isPlaying) {
                player.pause()
            } else {
                _state.update { it.copy(errorMessage = null) }
                if (player.playbackState == Player.STATE_IDLE && player.mediaItemCount > 0) {
                    player.prepare()
                }
                player.play()
            }
        }
    }

    fun seekTo(positionMs: Long) = runOnMain {
        val clamped = positionMs.coerceAtLeast(0L)
        ignorePollWrapUntilElapsedMs = SystemClock.elapsedRealtime() + POLL_WRAP_SUPPRESS_MS
        lastPolledPositionMs = clamped
        _state.update { it.copy(positionMs = clamped) }
        withController { player -> player.seekTo(clamped) }
    }

    fun seekToNext() = runOnMain {
        withController { player ->
            if (player.mediaItemCount > 0) {
                player.seekToNext()
            }
        }
    }

    fun seekToPrevious() = runOnMain {
        withController { player ->
            if (player.mediaItemCount > 0) {
                player.seekToPrevious()
            }
        }
    }

    fun toggleShuffle() = runOnMain {
        val next = !_state.value.shuffleEnabled
        _state.update { it.copy(shuffleEnabled = next) }
        withController { player -> player.shuffleModeEnabled = next }
    }

    fun cycleRepeatMode() = runOnMain {
        val next = PlaybackLogic.nextRepeatMode(_state.value.repeatMode)
        _state.update { it.copy(repeatMode = next) }
        withController { player -> player.repeatMode = next.toPlayerRepeatMode() }
    }

    fun setSleepTimer(mode: SleepTimerMode) = runOnMain {
        cancelSleepTimerJob()
        val initial = PlaybackLogic.initialSleepTimer(mode)
        _state.update {
            it.copy(
                sleepTimerMode = initial.mode,
                sleepTimerRemainingMs = initial.remainingMs
            )
        }
        if (mode == SleepTimerMode.OFF || mode == SleepTimerMode.END_OF_TRACK) {
            return@runOnMain
        }
        sleepTimerJob = mainScope.launch {
            var lastTickMs = SystemClock.elapsedRealtime()
            while (isActive) {
                delay(SLEEP_TIMER_TICK_MS)
                val now = SystemClock.elapsedRealtime()
                val elapsed = (now - lastTickMs).coerceAtLeast(0L)
                lastTickMs = now

                val tick = PlaybackLogic.tickSleepTimer(currentSleepTimerState(), elapsed)
                _state.update {
                    it.copy(
                        sleepTimerMode = tick.state.mode,
                        sleepTimerRemainingMs = tick.state.remainingMs
                    )
                }
                if (tick.shouldPause) {
                    controller?.pause()
                    break
                }
            }
        }
    }

    fun clearError() = runOnMain {
        _state.update { it.copy(errorMessage = null) }
    }

    fun stopAndClear() = runOnMain {
        stopAndClearInternal()
    }

    fun updateTrackLikeState(trackId: String, liked: Boolean) = runOnMain {
        _state.update { current ->
            val updatedQueue = current.queue.map { track ->
                if (track.matchesId(trackId)) track.copy(isLiked = liked) else track
            }
            val updatedCurrent = current.currentTrack?.let { track ->
                if (track.matchesId(trackId)) track.copy(isLiked = liked) else track
            }
            current.copy(queue = updatedQueue, currentTrack = updatedCurrent)
        }
        activeTrackedTrack = activeTrackedTrack?.let { track ->
            if (track.matchesId(trackId)) track.copy(isLiked = liked) else track
        }
    }

    internal fun onServiceRepeatLoop(mediaItemIndex: Int) = runOnMain {
        val active = controller
        val matchesCurrent = mediaItemIndex >= 0 && (
            mediaItemIndex == _state.value.currentIndex ||
                (active != null && active.currentMediaItemIndex == mediaItemIndex)
            )
        if (matchesCurrent) {
            handleRepeatLoopBoundary(active)
        }
    }

    private fun handleRepeatLoopBoundary(active: Player?): Boolean {
        val now = SystemClock.elapsedRealtime()
        if (PlaybackLogic.isDuplicateRepeatBoundary(lastRepeatBoundaryElapsedMs, now)) {
            return false
        }
        lastRepeatBoundaryElapsedMs = now

        val current = _state.value
        val currentTrack = current.currentTrack ?: activeTrackedTrack
        flushCurrentPlay(endedNaturally = true)

        val timerTick = PlaybackLogic.onTrackEndedForSleepTimer(
            current = currentSleepTimerState(),
            isTrackBoundary = true
        )
        return if (timerTick.shouldPause) {
            cancelSleepTimerJob()
            active?.let { player ->
                player.pause()
                if (player.currentPosition > 0L) {
                    player.seekTo(0L)
                }
            }
            ignorePollWrapUntilElapsedMs = now + POLL_WRAP_SUPPRESS_MS
            lastPolledPositionMs = 0L
            resetPlayAccumulator(currentTrack, current.sourceContext)
            _state.update { state ->
                state.copy(
                    isPlaying = false,
                    positionMs = 0L,
                    sleepTimerMode = timerTick.state.mode,
                    sleepTimerRemainingMs = timerTick.state.remainingMs
                )
            }
            true
        } else {
            resetPlayAccumulator(currentTrack, current.sourceContext)
            if (active?.isPlaying == true) {
                resumePlayAccumulator()
            }
            false
        }
    }

    private fun stopAndClearInternal() {
        flushCurrentPlay(endedNaturally = false)
        stopPositionPolling()
        cancelSleepTimerJob()
        pendingActions.clear()

        activeTrackedTrack = null
        activeTrackedSourceContext = null
        listenedMsAccumulator = 0L
        lastPlayingTimestampMs = null
        reportedForCurrentActivation = false
        lastRepeatBoundaryElapsedMs = null
        lastPolledPositionMs = 0L
        lastPolledMediaIndex = -1
        ignorePollWrapUntilElapsedMs = SystemClock.elapsedRealtime() + POLL_WRAP_SUPPRESS_MS

        _state.value = PlaybackUiState()

        controller?.let { active ->
            active.stop()
            active.clearMediaItems()
        }
    }

    private fun observeSession() {
        mainScope.launch {
            tokenStore.sessionFlow.collect { session ->
                if (session == null) {
                    stopAndClearInternal()
                }
            }
        }
    }

    private fun ensureConnected() {
        if (controller?.isConnected == true || isConnecting) return
        isConnecting = true
        val token = SessionToken(appContext, ComponentName(appContext, MwlPlaybackService::class.java))
        val future = MediaController.Builder(appContext, token)
            .setListener(object : MediaController.Listener {
                override fun onDisconnected(disconnected: MediaController) {
                    if (controller === disconnected) {
                        disconnected.removeListener(playerListener)
                        controller = null
                        controllerFuture = null
                        isConnecting = false
                        pausePlayAccumulator()
                        stopPositionPolling()
                    }
                }
            })
            .buildAsync()
        controllerFuture = future
        future.addListener({
            isConnecting = false
            val resolved = runCatching { future.get() }.getOrNull()
            if (resolved == null) {
                controllerFuture = null
                return@addListener
            }
            controller = resolved
            resolved.addListener(playerListener)

            val hadPendingActions = pendingActions.isNotEmpty()
            while (pendingActions.isNotEmpty()) {
                val action = pendingActions.removeFirst()
                action(resolved)
            }
            if (!hadPendingActions) {
                syncStateFromController(resolved)
            }
        }, ContextCompat.getMainExecutor(appContext))
    }

    private fun withController(action: (MediaController) -> Unit) {
        val active = controller
        if (active != null && active.isConnected) {
            action(active)
        } else {
            pendingActions.addLast(action)
            ensureConnected()
        }
    }

    private fun rePrepareQueue(
        player: MediaController,
        queue: List<TrackDto>,
        startIndex: Int,
        playWhenReady: Boolean
    ) {
        val mediaItems = queue.map(::buildMediaItem)
        player.setMediaItems(mediaItems, startIndex.coerceIn(0, mediaItems.lastIndex), 0L)
        player.prepare()
        if (playWhenReady) {
            player.play()
        }
    }

    private fun buildMediaItem(track: TrackDto): MediaItem {
        val normalized = track.normalized()
        val trackId = normalized.resolvedId
        val pinnedPath = if (trackId in offlineStore.pinnedTrackIdsFlow.value) {
            offlineStore.getPinnedFilePath(trackId)
        } else {
            null
        }
        val pinnedFile = pinnedPath?.let(::File)?.takeIf { it.exists() && it.length() > 0L }
        val streamUri = if (pinnedFile != null) {
            Uri.fromFile(pinnedFile)
        } else {
            Uri.parse(apiClient.resolveTrackStreamUrl(normalized))
        }
        val artworkUri = apiClient.resolveCoverUrl(normalized, size = "full")
            ?.takeIf { it.isNotBlank() }
            ?.let(Uri::parse)

        val metadataBuilder = MediaMetadata.Builder()
            .setTitle(normalized.title)
            .setArtist(normalized.artistName)
            .setAlbumTitle(normalized.albumTitle)
        if (artworkUri != null) {
            metadataBuilder.setArtworkUri(artworkUri)
        }

        return MediaItem.Builder()
            .setMediaId(trackId)
            .setUri(streamUri)
            .setMediaMetadata(metadataBuilder.build())
            .build()
    }

    private fun syncStateFromController(player: MediaController) {
        if (player.isPlaying) {
            resumePlayAccumulator()
            startPositionPolling()
        } else {
            pausePlayAccumulator()
            stopPositionPolling()
        }
        _state.update { current ->
            val index = if (player.currentMediaItemIndex in current.queue.indices) {
                player.currentMediaItemIndex
            } else {
                current.currentIndex
            }
            val track = current.queue.getOrNull(index) ?: current.currentTrack
            current.copy(
                currentIndex = index,
                currentTrack = track,
                isPlaying = player.isPlaying,
                isBuffering = player.playbackState == Player.STATE_BUFFERING,
                shuffleEnabled = player.shuffleModeEnabled,
                repeatMode = player.repeatMode.toAppRepeatMode(),
                positionMs = player.currentPosition.coerceAtLeast(0L),
                durationMs = resolveDurationMs(player, track),
                bufferedPositionMs = player.bufferedPosition.coerceAtLeast(0L)
            )
        }
    }

    private fun startPositionPolling() {
        if (positionPollJob?.isActive == true) return
        positionPollJob = mainScope.launch {
            while (isActive) {
                val active = controller ?: break
                syncPosition(active)
                if (!active.isPlaying) break
                delay(POSITION_POLL_INTERVAL_MS)
            }
        }
    }

    private fun stopPositionPolling() {
        positionPollJob?.cancel()
        positionPollJob = null
    }

    private fun cancelSleepTimerJob() {
        sleepTimerJob?.cancel()
        sleepTimerJob = null
    }

    private fun syncPosition(player: MediaController) {
        val pos = player.currentPosition.coerceAtLeast(0L)
        val mediaIndex = player.currentMediaItemIndex
        val current = _state.value
        val durationMs = resolveDurationMs(player, current.currentTrack)
        val now = SystemClock.elapsedRealtime()

        if (player.isPlaying &&
            lastPolledMediaIndex == mediaIndex &&
            PlaybackLogic.isRepeatWrapByPolling(
                repeatMode = current.repeatMode,
                previousPositionMs = lastPolledPositionMs,
                currentPositionMs = pos,
                durationMs = durationMs,
                isUserSeekPending = now < ignorePollWrapUntilElapsedMs
            )
        ) {
            val pausedBySleepTimer = handleRepeatLoopBoundary(player)
            if (pausedBySleepTimer) {
                lastPolledPositionMs = 0L
                lastPolledMediaIndex = mediaIndex
                return
            }
        }

        lastPolledPositionMs = pos
        lastPolledMediaIndex = mediaIndex

        _state.update { state ->
            state.copy(
                positionMs = pos,
                durationMs = resolveDurationMs(player, state.currentTrack),
                bufferedPositionMs = player.bufferedPosition.coerceAtLeast(0L)
            )
        }
    }

    private fun resolveDurationMs(player: MediaController, track: TrackDto?): Long {
        val raw = player.duration
        return if (raw != C.TIME_UNSET && raw >= 0L) {
            raw
        } else {
            trackDurationFallbackMs(track)
        }
    }

    private fun trackDurationFallbackMs(track: TrackDto?): Long {
        val sec = track?.durationSec ?: return 0L
        return if (sec.isFinite() && sec > 0.0) (sec * 1000.0).toLong() else 0L
    }

    private fun currentSleepTimerState(): PlaybackLogic.SleepTimerState =
        PlaybackLogic.SleepTimerState(
            mode = _state.value.sleepTimerMode,
            remainingMs = _state.value.sleepTimerRemainingMs
        )

    private fun resumePlayAccumulator() {
        if (lastPlayingTimestampMs == null) {
            lastPlayingTimestampMs = SystemClock.elapsedRealtime()
        }
    }

    private fun pausePlayAccumulator() {
        val started = lastPlayingTimestampMs ?: return
        listenedMsAccumulator += (SystemClock.elapsedRealtime() - started).coerceAtLeast(0L)
        lastPlayingTimestampMs = null
    }

    private fun resetPlayAccumulator(track: TrackDto?, sourceContext: String?) {
        activeTrackedTrack = track
        activeTrackedSourceContext = sourceContext
        listenedMsAccumulator = 0L
        lastPlayingTimestampMs = null
        reportedForCurrentActivation = false
    }

    private fun flushCurrentPlay(endedNaturally: Boolean) {
        pausePlayAccumulator()
        val track = activeTrackedTrack ?: return
        if (reportedForCurrentActivation) return

        val listenedSec = listenedMsAccumulator / 1000.0
        val durationSec = track.durationSec.takeIf { it.isFinite() && it > 0.0 }
            ?: (_state.value.durationMs / 1000.0)
        if (!PlaybackLogic.shouldReportPlay(track.isExternal, listenedSec, durationSec)) {
            return
        }
        // Skip reporting and offline queueing when signed out (e.g., logout or expired session).
        if (tokenStore.get() == null) {
            return
        }

        reportedForCurrentActivation = true
        val trackId = track.id.ifBlank { track.resolvedId }
        if (trackId.isBlank()) return

        val completed = PlaybackLogic.isCompletedPlay(listenedSec, durationSec, endedNaturally)
        val skipped = PlaybackLogic.isSkippedPlay(listenedSec, durationSec, endedNaturally)
        val sourceContext = activeTrackedSourceContext

        ioScope.launch {
            try {
                apiClient.recordPlay(
                    trackId = trackId,
                    listenedSec = listenedSec,
                    completed = completed,
                    skipped = skipped,
                    sourceContext = sourceContext
                )
            } catch (err: MwlApiException) {
                val isPermanentClientError = err.statusCode in 400..499 &&
                    err.statusCode != 401 &&
                    err.statusCode != 408 &&
                    err.statusCode != 429
                if (!isPermanentClientError && tokenStore.get() != null) {
                    runCatching { offlineStore.enqueuePendingPlay(trackId, listenedSec) }
                }
            } catch (_: IOException) {
                if (tokenStore.get() != null) {
                    runCatching { offlineStore.enqueuePendingPlay(trackId, listenedSec) }
                }
            }
        }
    }

    private fun mapPlaybackError(error: PlaybackException): String = when (error.errorCode) {
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ->
            "Network error while streaming audio"
        PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS ->
            "Server returned an error for this track"
        PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND ->
            "Audio file could not be found"
        PlaybackException.ERROR_CODE_DECODING_FAILED,
        PlaybackException.ERROR_CODE_DECODER_INIT_FAILED ->
            "Unable to decode this audio format"
        PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED,
        PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED ->
            "Audio output error"
        else -> error.message?.takeIf { it.isNotBlank() } ?: "Playback failed"
    }

    private fun TrackDto.matchesId(targetId: String): Boolean =
        id == targetId || resolvedId == targetId

    private fun RepeatMode.toPlayerRepeatMode(): Int = when (this) {
        RepeatMode.OFF -> Player.REPEAT_MODE_OFF
        RepeatMode.ALL -> Player.REPEAT_MODE_ALL
        RepeatMode.ONE -> Player.REPEAT_MODE_ONE
    }

    private fun Int.toAppRepeatMode(): RepeatMode = when (this) {
        Player.REPEAT_MODE_ALL -> RepeatMode.ALL
        Player.REPEAT_MODE_ONE -> RepeatMode.ONE
        else -> RepeatMode.OFF
    }

    private fun runOnMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
        } else {
            mainScope.launch { block() }
        }
    }

    private companion object {
        const val POSITION_POLL_INTERVAL_MS = 250L
        const val SLEEP_TIMER_TICK_MS = 1_000L
        const val POLL_WRAP_SUPPRESS_MS = 1_500L
    }
}
