package com.mwl.music.ui.screens

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.mwl.music.player.PlaybackUiState
import com.mwl.music.ui.components.BadgeChip
import com.mwl.music.ui.components.TrackArtwork
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.theme.LocalExtendedColors
import kotlinx.coroutines.launch

@Composable
fun MiniPlayerBar(
    playbackState: PlaybackUiState,
    coverUrl: String?,
    onOpenNowPlaying: () -> Unit,
    onToggleLike: () -> Unit,
    onTogglePlayPause: () -> Unit,
    onNext: () -> Unit,
    onPrevious: () -> Unit,
    isDockedWide: Boolean = false,
    modifier: Modifier = Modifier
) {
    val track = playbackState.currentTrack ?: return
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val extendedColors = LocalExtendedColors.current
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current

    val swipeThresholdPx = remember(density) { with(density) { 64.dp.toPx() } }
    val maxDragPx = remember(density) { with(density) { 96.dp.toPx() } }
    val dragOffsetX = remember(track.resolvedId) { Animatable(0f) }

    val latestOnNext by rememberUpdatedState(onNext)
    val latestOnPrevious by rememberUpdatedState(onPrevious)

    val effectiveDurationMs = playbackState.durationMs.takeIf { it > 0L }
        ?: (track.durationSec * 1000.0).toLong().coerceAtLeast(0L)
    val progress = if (effectiveDurationMs > 0L) {
        (playbackState.positionMs.toFloat() / effectiveDurationMs.toFloat()).coerceIn(0f, 1f)
    } else {
        0f
    }

    val shape = RoundedCornerShape(14.dp)
    val outerPadding = if (isDockedWide) 0.dp else 8.dp
    val title = track.title.ifBlank { strings.untitledTrack }
    val artist = track.artistName.ifBlank { strings.unknownArtist }
    val hasError = !playbackState.errorMessage.isNullOrBlank()

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = outerPadding, vertical = if (isDockedWide) 0.dp else 4.dp),
        shape = shape,
        color = colorScheme.surfaceContainerHigh,
        tonalElevation = 3.dp,
        shadowElevation = 6.dp
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            LinearProgressIndicator(
                progress = { progress },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(2.5.dp),
                color = if (hasError) colorScheme.error else colorScheme.primary,
                trackColor = colorScheme.surfaceContainerHighest,
                gapSize = 0.dp,
                drawStopIndicator = {}
            )

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(bottomStart = 14.dp, bottomEnd = 14.dp))
                    .pointerInput(track.resolvedId) {
                        detectHorizontalDragGestures(
                            onDragEnd = {
                                val finalOffset = dragOffsetX.value
                                when {
                                    finalOffset <= -swipeThresholdPx -> latestOnNext()
                                    finalOffset >= swipeThresholdPx -> latestOnPrevious()
                                }
                                scope.launch {
                                    dragOffsetX.animateTo(
                                        targetValue = 0f,
                                        animationSpec = spring(
                                            dampingRatio = Spring.DampingRatioMediumBouncy,
                                            stiffness = Spring.StiffnessMedium
                                        )
                                    )
                                }
                            },
                            onDragCancel = {
                                scope.launch {
                                    dragOffsetX.animateTo(0f, spring(stiffness = Spring.StiffnessMedium))
                                }
                            },
                            onHorizontalDrag = { change, dragAmount ->
                                change.consume()
                                val next = (dragOffsetX.value + dragAmount).coerceIn(-maxDragPx, maxDragPx)
                                scope.launch {
                                    dragOffsetX.snapTo(next)
                                }
                            }
                        )
                    }
                    .clickable(onClick = onOpenNowPlaying)
                    .semantics { contentDescription = strings.openPlayer }
                    .padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .graphicsLayer { translationX = dragOffsetX.value },
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    TrackArtwork(
                        imageUrl = coverUrl,
                        title = title,
                        size = 44.dp,
                        cornerRadius = 8.dp
                    )
                    Spacer(modifier = Modifier.width(12.dp))
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.Center
                    ) {
                        Text(
                            text = title,
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            if (hasError) {
                                Box(
                                    modifier = Modifier
                                        .size(7.dp)
                                        .clip(CircleShape)
                                        .background(colorScheme.error)
                                )
                            }
                            if (track.isPreview) {
                                BadgeChip(
                                    text = strings.previewBadge,
                                    backgroundColor = extendedColors.previewBadgeBg,
                                    contentColor = extendedColors.previewBadgeContent
                                )
                            }
                            Text(
                                text = artist,
                                style = MaterialTheme.typography.bodySmall,
                                color = if (hasError) colorScheme.error else colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                        }
                    }
                }

                IconButton(
                    onClick = onToggleLike,
                    modifier = Modifier.size(48.dp)
                ) {
                    Icon(
                        imageVector = if (track.isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                        contentDescription = if (track.isLiked) strings.unlike else strings.like,
                        tint = if (track.isLiked) colorScheme.primary else colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(22.dp)
                    )
                }

                IconButton(
                    onClick = onTogglePlayPause,
                    modifier = Modifier.size(48.dp)
                ) {
                    if (playbackState.isBuffering) {
                        CircularProgressIndicator(
                            modifier = Modifier
                                .size(22.dp)
                                .semantics { contentDescription = strings.buffering },
                            color = colorScheme.primary,
                            strokeWidth = 2.5.dp
                        )
                    } else {
                        Icon(
                            imageVector = if (playbackState.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                            contentDescription = if (playbackState.isPlaying) strings.pause else strings.play,
                            tint = colorScheme.onSurface,
                            modifier = Modifier.size(28.dp)
                        )
                    }
                }

                IconButton(
                    onClick = onNext,
                    modifier = Modifier.size(48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.SkipNext,
                        contentDescription = strings.nextTrack,
                        tint = colorScheme.onSurface,
                        modifier = Modifier.size(26.dp)
                    )
                }
            }
        }
    }
}
