package com.mwl.music.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.GraphicEq
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.OfflinePin
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.mwl.music.data.AudioFormatters
import com.mwl.music.data.TrackDto
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.theme.LocalExtendedColors
import com.mwl.music.ui.theme.TabularTextStyle

@Composable
fun TrackListItem(
    track: TrackDto,
    imageUrl: String?,
    isCurrent: Boolean,
    isPlaying: Boolean,
    isPinned: Boolean = false,
    trackNumber: Int? = null,
    onClick: () -> Unit,
    onToggleLike: (() -> Unit)? = null,
    onMoreClick: (() -> Unit)? = null,
    trailingContent: (@Composable RowScope.() -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    val strings = LocalStrings.current
    val extendedColors = LocalExtendedColors.current
    val colorScheme = MaterialTheme.colorScheme
    val isPlayable = track.isAvailable || track.isExternal || isPinned
    val qualityBadge = AudioFormatters.formatQualityBadge(track)
    val isLossless = AudioFormatters.isLossless(track)
    val hasTrailingIcons = onToggleLike != null || onMoreClick != null || trailingContent != null

    val rowBackground = if (isCurrent) {
        colorScheme.primaryContainer.copy(alpha = 0.28f)
    } else {
        colorScheme.surface.copy(alpha = 0f)
    }

    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .background(rowBackground)
            .clickable(onClick = onClick)
            .padding(
                start = 16.dp,
                end = if (hasTrailingIcons) 4.dp else 16.dp,
                top = 8.dp,
                bottom = 8.dp
            )
            .alpha(if (isPlayable) 1f else 0.55f),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (trackNumber != null) {
            Box(
                modifier = Modifier.width(32.dp),
                contentAlignment = Alignment.Center
            ) {
                if (isCurrent) {
                    Icon(
                        imageVector = Icons.Rounded.GraphicEq,
                        contentDescription = if (isPlaying) strings.nowPlaying else strings.pause,
                        tint = colorScheme.primary,
                        modifier = Modifier
                            .size(20.dp)
                            .alpha(if (isPlaying) 1f else 0.72f)
                    )
                } else {
                    Text(
                        text = trackNumber.toString(),
                        style = MaterialTheme.typography.bodyMedium.merge(TabularTextStyle),
                        color = colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                        maxLines = 1
                    )
                }
            }
            Spacer(modifier = Modifier.width(12.dp))
        } else {
            Box(
                modifier = Modifier
                    .size(48.dp)
                    .clip(RoundedCornerShape(8.dp)),
                contentAlignment = Alignment.Center
            ) {
                TrackArtwork(
                    imageUrl = imageUrl,
                    title = track.title.ifBlank { strings.untitledTrack },
                    size = 48.dp,
                    cornerRadius = 8.dp
                )
                if (isCurrent) {
                    Box(
                        modifier = Modifier
                            .matchParentSize()
                            .background(extendedColors.scrim.copy(alpha = 0.58f)),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.GraphicEq,
                            contentDescription = if (isPlaying) strings.nowPlaying else strings.pause,
                            tint = colorScheme.primary,
                            modifier = Modifier
                                .size(22.dp)
                                .alpha(if (isPlaying) 1f else 0.75f)
                        )
                    }
                }
            }
            Spacer(modifier = Modifier.width(12.dp))
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.Center
        ) {
            Text(
                text = track.title.ifBlank { strings.untitledTrack },
                style = MaterialTheme.typography.bodyLarge.copy(
                    fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Medium
                ),
                color = if (isCurrent) colorScheme.primary else colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(modifier = Modifier.height(2.dp))
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                if (isPinned) {
                    Icon(
                        imageVector = Icons.Rounded.OfflinePin,
                        contentDescription = strings.offlineBadge,
                        tint = extendedColors.offlineBadgeContent,
                        modifier = Modifier.size(14.dp)
                    )
                }
                if (qualityBadge != null) {
                    BadgeChip(
                        text = qualityBadge,
                        backgroundColor = if (isLossless) {
                            extendedColors.losslessBadgeBg
                        } else {
                            colorScheme.surfaceContainerHighest
                        },
                        contentColor = if (isLossless) {
                            extendedColors.losslessBadgeContent
                        } else {
                            colorScheme.onSurfaceVariant
                        }
                    )
                }
                Text(
                    text = track.artistName.ifBlank { strings.unknownArtist },
                    style = MaterialTheme.typography.bodySmall,
                    color = colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
            }
        }

        if (track.durationSec > 0.0) {
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = AudioFormatters.formatDuration(track.durationSec),
                style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                color = colorScheme.onSurfaceVariant,
                maxLines = 1
            )
        }

        if (onToggleLike != null) {
            IconButton(onClick = onToggleLike) {
                Icon(
                    imageVector = if (track.isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                    contentDescription = if (track.isLiked) strings.unlike else strings.like,
                    tint = if (track.isLiked) colorScheme.primary else colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(22.dp)
                )
            }
        }

        if (trailingContent != null) {
            trailingContent()
        }

        if (onMoreClick != null) {
            IconButton(onClick = onMoreClick) {
                Icon(
                    imageVector = Icons.Rounded.MoreVert,
                    contentDescription = strings.moreActions,
                    tint = colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(22.dp)
                )
            }
        }
    }
}
