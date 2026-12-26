package com.mwl.music.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mwl.music.data.TrackDto
import com.mwl.music.ui.components.EmptyState
import com.mwl.music.ui.components.ErrorState
import com.mwl.music.ui.components.LoadingState
import com.mwl.music.ui.components.MediaCard
import com.mwl.music.ui.components.SectionHeader
import com.mwl.music.ui.components.TrackArtwork
import com.mwl.music.ui.components.TrackListItem
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.theme.MwlThemeTokens
import com.mwl.music.ui.viewmodel.DetailRoute
import com.mwl.music.ui.viewmodel.MainViewModel
import java.util.Calendar

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val extendedColors = MwlThemeTokens.extendedColors

    val homeState by viewModel.homeState.collectAsStateWithLifecycle()
    val playbackState by viewModel.playbackState.collectAsStateWithLifecycle()
    val isOffline by viewModel.isOfflineMode.collectAsStateWithLifecycle()
    val pinnedIds by viewModel.pinnedTrackIds.collectAsStateWithLifecycle()
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    val session by viewModel.session.collectAsStateWithLifecycle()

    val greeting = remember(strings) {
        when (Calendar.getInstance().get(Calendar.HOUR_OF_DAY)) {
            in 5..11 -> strings.homeGreetingMorning
            in 12..17 -> strings.homeGreetingAfternoon
            in 18..22 -> strings.homeGreetingEvening
            else -> strings.homeGreetingNight
        }
    }

    val currentTrackId = playbackState.currentTrack?.resolvedId

    PullToRefreshBox(
        isRefreshing = homeState.isRefreshing,
        onRefresh = { viewModel.loadHome(isRefresh = true) },
        modifier = Modifier.fillMaxSize()
    ) {
        val data = homeState.data
        when {
            homeState.isLoading && data == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(contentPadding),
                    contentAlignment = Alignment.Center
                ) {
                    LoadingState(message = strings.loading)
                }
            }
            homeState.error != null && data == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(contentPadding),
                    contentAlignment = Alignment.Center
                ) {
                    ErrorState(
                        message = homeState.error.orEmpty(),
                        onRetry = { viewModel.loadHome(isRefresh = false) }
                    )
                }
            }
            else -> {
                val discoverOnlineTracks = remember(data?.discoverOnline, settings.includeExternalRecs) {
                    if (settings.includeExternalRecs) {
                        data?.discoverOnline?.map { it.toTrackDto() }.orEmpty()
                    } else {
                        emptyList()
                    }
                }
                val isFeedEmpty = data == null || (
                    data.quickPicks.isEmpty() &&
                        data.recentlyPlayed.isEmpty() &&
                        data.madeForYou.isEmpty() &&
                        data.recommendedTracks.isEmpty() &&
                        (data.becauseYouListenedTo?.tracks.isNullOrEmpty()) &&
                        data.topArtists.isEmpty() &&
                        discoverOnlineTracks.isEmpty()
                    )

                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = contentPadding
                ) {
                    item(key = "home_header") {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 8.dp)
                        ) {
                            Text(
                                text = greeting,
                                style = MaterialTheme.typography.headlineLarge,
                                color = colorScheme.onBackground,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            val username = session?.username?.takeIf { it.isNotBlank() }
                            if (username != null) {
                                Spacer(modifier = Modifier.height(2.dp))
                                Text(
                                    text = username,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }

                    if (isOffline) {
                        item(key = "offline_banner") {
                            Surface(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 8.dp),
                                shape = RoundedCornerShape(14.dp),
                                color = extendedColors.warningBg
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.CloudOff,
                                        contentDescription = null,
                                        tint = extendedColors.warningContent,
                                        modifier = Modifier.size(20.dp)
                                    )
                                    Spacer(modifier = Modifier.width(12.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = strings.offlineModeBanner,
                                            style = MaterialTheme.typography.titleSmall.copy(
                                                fontWeight = FontWeight.SemiBold
                                            ),
                                            color = extendedColors.warningContent
                                        )
                                        Text(
                                            text = strings.offlineModeSubtitle,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = extendedColors.warningContent.copy(alpha = 0.88f)
                                        )
                                    }
                                    TextButton(
                                        onClick = { viewModel.loadHome(isRefresh = true) },
                                        modifier = Modifier.heightIn(min = 48.dp)
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.Refresh,
                                            contentDescription = strings.retry,
                                            tint = extendedColors.warningContent,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }

                    if (data == null || isFeedEmpty) {
                        item(key = "home_empty") {
                            EmptyState(
                                icon = Icons.Rounded.MusicNote,
                                title = strings.homeEmptyTitle,
                                subtitle = strings.homeEmptySubtitle,
                                actionLabel = strings.refresh,
                                onAction = { viewModel.loadHome(isRefresh = true) }
                            )
                        }
                    } else {
                        // Quick Picks compact 2-column grid
                        if (data.quickPicks.isNotEmpty()) {
                            item(key = "header_quick_picks") {
                                SectionHeader(title = strings.quickPicks)
                            }
                            val quickRows = data.quickPicks.take(8).chunked(2)
                            itemsIndexed(
                                items = quickRows,
                                key = { idx, row -> "quick_row_${idx}_${row.firstOrNull()?.resolvedId.orEmpty()}" }
                            ) { rowIndex, row ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 16.dp, vertical = 4.dp),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    row.forEachIndexed { colIndex, track ->
                                        val globalIndex = rowIndex * 2 + colIndex
                                        QuickPickTile(
                                            track = track,
                                            imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                            isCurrent = track.resolvedId == currentTrackId,
                                            onClick = {
                                                viewModel.playTracks(data.quickPicks, globalIndex, "quick_picks")
                                            },
                                            modifier = Modifier.weight(1f)
                                        )
                                    }
                                    if (row.size == 1) {
                                        Spacer(modifier = Modifier.weight(1f))
                                    }
                                }
                            }
                        }

                        // Made For You mixes
                        if (data.madeForYou.isNotEmpty()) {
                            item(key = "header_made_for_you") {
                                SectionHeader(title = strings.madeForYou)
                            }
                            item(key = "row_made_for_you") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    items(items = data.madeForYou, key = { "mix_${it.id}" }) { mix ->
                                        MediaCard(
                                            title = mix.title,
                                            subtitle = mix.subtitle.ifBlank { strings.tracksCount(mix.trackIds.size.coerceAtLeast(mix.tracks.size)) },
                                            imageUrl = viewModel.resolveMixCoverUrl(mix),
                                            onClick = { viewModel.openRoute(DetailRoute.MixDetail(mix)) },
                                            modifier = Modifier.width(156.dp)
                                        )
                                    }
                                }
                            }
                        }

                        // Recently Played
                        if (data.recentlyPlayed.isNotEmpty()) {
                            item(key = "header_recent") {
                                SectionHeader(title = strings.recentlyPlayed)
                            }
                            item(key = "row_recent") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    itemsIndexed(
                                        items = data.recentlyPlayed,
                                        key = { index, track -> "recent_${index}_${track.resolvedId}" }
                                    ) { index, track ->
                                        MediaCard(
                                            title = track.title.ifBlank { strings.untitledTrack },
                                            subtitle = track.artistName.ifBlank { strings.unknownArtist },
                                            imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                            badge = if (track.isPreview) strings.previewBadge else null,
                                            onClick = {
                                                viewModel.playTracks(data.recentlyPlayed, index, "recently_played")
                                            },
                                            modifier = Modifier.width(148.dp)
                                        )
                                    }
                                }
                            }
                        }

                        // Because You Listened To
                        val bylt = data.becauseYouListenedTo
                        if (bylt != null && bylt.tracks.isNotEmpty()) {
                            val seedName = bylt.seedArtist?.name?.takeIf { it.isNotBlank() }
                                ?: bylt.seedTrack?.title?.takeIf { it.isNotBlank() }
                                ?: ""
                            if (seedName.isNotEmpty()) {
                                item(key = "header_bylt") {
                                    SectionHeader(
                                        title = strings.becauseYouListenedTitle(seedName),
                                        actionLabel = if (bylt.seedArtist != null) strings.goToArtist else null,
                                        onAction = if (bylt.seedArtist != null) {
                                            { viewModel.openRoute(DetailRoute.ArtistDetail(bylt.seedArtist.id)) }
                                        } else {
                                            null
                                        }
                                    )
                                }
                                itemsIndexed(
                                    items = bylt.tracks.take(8),
                                    key = { index, track -> "bylt_${index}_${track.resolvedId}" }
                                ) { index, track ->
                                    TrackListItem(
                                        track = track,
                                        imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                        isCurrent = track.resolvedId == currentTrackId,
                                        isPlaying = playbackState.isPlaying,
                                        isPinned = pinnedIds.contains(track.resolvedId),
                                        onClick = { viewModel.playTracks(bylt.tracks, index, "because_you_listened") },
                                        onToggleLike = { viewModel.toggleLike(track) },
                                        onMoreClick = { viewModel.openTrackActions(track) }
                                    )
                                }
                            }
                        }

                        // Top Artists
                        if (data.topArtists.isNotEmpty()) {
                            item(key = "header_top_artists") {
                                SectionHeader(title = strings.topArtists)
                            }
                            item(key = "row_top_artists") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    items(items = data.topArtists, key = { "artist_${it.id}" }) { artist ->
                                        MediaCard(
                                            title = artist.name,
                                            subtitle = if (artist.albumCount > 0) strings.albumsCount(artist.albumCount) else null,
                                            imageUrl = viewModel.resolveArtistCoverUrl(artist, "thumb"),
                                            isCircular = true,
                                            onClick = { viewModel.openRoute(DetailRoute.ArtistDetail(artist.id)) },
                                            modifier = Modifier.width(128.dp)
                                        )
                                    }
                                }
                            }
                        }

                        // Recommended Tracks
                        if (data.recommendedTracks.isNotEmpty()) {
                            item(key = "header_recommended") {
                                SectionHeader(title = strings.recommendedTracks)
                            }
                            itemsIndexed(
                                items = data.recommendedTracks.take(15),
                                key = { index, track -> "rec_${index}_${track.resolvedId}" }
                            ) { index, track ->
                                TrackListItem(
                                    track = track,
                                    imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                    isCurrent = track.resolvedId == currentTrackId,
                                    isPlaying = playbackState.isPlaying,
                                    isPinned = pinnedIds.contains(track.resolvedId),
                                    onClick = { viewModel.playTracks(data.recommendedTracks, index, "recommended") },
                                    onToggleLike = { viewModel.toggleLike(track) },
                                    onMoreClick = { viewModel.openTrackActions(track) }
                                )
                            }
                        }

                        // Discover Online
                        if (discoverOnlineTracks.isNotEmpty()) {
                            item(key = "header_discover_online") {
                                SectionHeader(title = strings.discoverOnline)
                            }
                            item(key = "row_discover_online") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    itemsIndexed(
                                        items = discoverOnlineTracks,
                                        key = { index, track -> "disc_${index}_${track.resolvedId}" }
                                    ) { index, track ->
                                        MediaCard(
                                            title = track.title.ifBlank { strings.untitledTrack },
                                            subtitle = track.artistName.ifBlank { strings.unknownArtist },
                                            imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                            badge = when {
                                                track.inLibrary -> strings.inLibraryBadge
                                                track.isPreview -> strings.previewBadge
                                                else -> strings.onlineBadge
                                            },
                                            onClick = {
                                                viewModel.playTracks(discoverOnlineTracks, index, "discover_online")
                                            },
                                            modifier = Modifier.width(148.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }

                    item(key = "home_bottom_spacer") {
                        Spacer(modifier = Modifier.height(16.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun QuickPickTile(
    track: TrackDto,
    imageUrl: String?,
    isCurrent: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme

    Surface(
        modifier = modifier
            .heightIn(min = 56.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(10.dp),
        color = if (isCurrent) {
            colorScheme.primaryContainer.copy(alpha = 0.5f)
        } else {
            colorScheme.surfaceContainerHigh
        }
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(end = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            TrackArtwork(
                imageUrl = imageUrl,
                title = track.title.ifBlank { strings.untitledTrack },
                size = 56.dp,
                cornerRadius = 0.dp
            )
            Spacer(modifier = Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = track.title.ifBlank { strings.untitledTrack },
                    style = MaterialTheme.typography.titleSmall,
                    color = if (isCurrent) colorScheme.primary else colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = track.artistName.ifBlank { strings.unknownArtist },
                    style = MaterialTheme.typography.bodySmall,
                    color = colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}
