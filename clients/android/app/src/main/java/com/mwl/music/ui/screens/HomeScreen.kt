package com.mwl.music.ui.screens

import androidx.compose.foundation.background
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.LibraryAdd
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mwl.music.data.MixCardDto
import com.mwl.music.data.TrackDto
import com.mwl.music.ui.components.BadgeChip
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

private enum class HomeFilter {
    ALL,
    MUSIC,
    MIXES,
    ONLINE
}

private sealed interface QuickAccessItem {
    data object Liked : QuickAccessItem
    data class Mix(val mix: MixCardDto) : QuickAccessItem
    data class Track(val track: TrackDto, val playIndex: Int) : QuickAccessItem
}

private val LikedTileGradientColors = listOf(
    Color(0xFF450AF5),
    Color(0xFF8E8EE5),
    Color(0xFFC4EFD9)
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    viewModel: MainViewModel,
    contentPadding: PaddingValues,
    onOpenAccountDrawer: () -> Unit = {},
    showAccountAvatar: Boolean = true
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
    val searchState by viewModel.searchState.collectAsStateWithLifecycle()

    var selectedFilter by rememberSaveable { mutableStateOf(HomeFilter.ALL) }
    val currentTrackId = playbackState.currentTrack?.resolvedId

    val data = homeState.data
    val discoverOnlineTracks = remember(data?.discoverOnline, settings.includeExternalRecs) {
        if (settings.includeExternalRecs) {
            data?.discoverOnline?.map { it.toTrackDto() }.orEmpty()
        } else {
            emptyList()
        }
    }
    val showOnlineChip = settings.includeExternalRecs && discoverOnlineTracks.isNotEmpty()
    val activeFilter = if (selectedFilter == HomeFilter.ONLINE && !showOnlineChip) {
        HomeFilter.ALL
    } else {
        selectedFilter
    }

    val username = session?.username.orEmpty()
    val avatarInitial = remember(username) {
        username.trim().firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "M"
    }

    PullToRefreshBox(
        isRefreshing = homeState.isRefreshing,
        onRefresh = { viewModel.loadHome(isRefresh = true) },
        modifier = Modifier.fillMaxSize()
    ) {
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
                val isFeedEmpty = data == null || (
                    data.quickPicks.isEmpty() &&
                        data.recentlyPlayed.isEmpty() &&
                        data.madeForYou.isEmpty() &&
                        data.recommendedTracks.isEmpty() &&
                        data.becauseYouListenedTo?.tracks.isNullOrEmpty() &&
                        data.topArtists.isEmpty() &&
                        discoverOnlineTracks.isEmpty()
                    )

                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = contentPadding
                ) {
                    // Spotify-style top bar: optional Avatar button + filter pills
                    item(key = "home_top_bar") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(
                                    start = if (showAccountAvatar) 8.dp else 0.dp,
                                    end = 0.dp,
                                    top = 8.dp,
                                    bottom = 8.dp
                                ),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (showAccountAvatar) {
                                Box(
                                    modifier = Modifier
                                        .size(48.dp)
                                        .clip(CircleShape)
                                        .clickable(
                                            role = Role.Button,
                                            onClickLabel = strings.openAccountMenu,
                                            onClick = onOpenAccountDrawer
                                        ),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(36.dp)
                                            .clip(CircleShape)
                                            .background(
                                                Brush.linearGradient(
                                                    colors = listOf(
                                                        colorScheme.primary,
                                                        colorScheme.secondary
                                                    ),
                                                    start = Offset.Zero,
                                                    end = Offset(100f, 100f)
                                                )
                                            ),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Text(
                                            text = avatarInitial,
                                            style = MaterialTheme.typography.titleSmall.copy(
                                                fontWeight = FontWeight.Bold
                                            ),
                                            color = colorScheme.onPrimary
                                        )
                                    }
                                }
                            }

                            val pills = buildList {
                                add(HomeFilter.ALL to strings.homeFilterAll)
                                add(HomeFilter.MUSIC to strings.homeFilterMusic)
                                add(HomeFilter.MIXES to strings.homeFilterMixes)
                                if (showOnlineChip) {
                                    add(HomeFilter.ONLINE to strings.homeFilterOnline)
                                }
                            }

                            LazyRow(
                                modifier = Modifier.weight(1f),
                                contentPadding = PaddingValues(
                                    start = if (showAccountAvatar) 4.dp else 16.dp,
                                    end = 16.dp
                                ),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                items(items = pills, key = { it.first.name }) { (filter, label) ->
                                    FilterPill(
                                        label = label,
                                        selected = activeFilter == filter,
                                        onClick = { selectedFilter = filter }
                                    )
                                }
                            }
                        }
                    }

                    if (isOffline) {
                        item(key = "offline_banner") {
                            Surface(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 6.dp),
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
                        // 2-Column Quick-Access Grid (ALL, MUSIC, MIXES)
                        if (activeFilter != HomeFilter.ONLINE) {
                            val quickItems = buildList<QuickAccessItem> {
                                if (activeFilter != HomeFilter.MIXES) {
                                    add(QuickAccessItem.Liked)
                                }
                                if (activeFilter == HomeFilter.ALL || activeFilter == HomeFilter.MIXES) {
                                    data.madeForYou.forEach { mix ->
                                        add(QuickAccessItem.Mix(mix))
                                    }
                                }
                                if (activeFilter != HomeFilter.MIXES) {
                                    data.quickPicks.forEachIndexed { idx, track ->
                                        add(QuickAccessItem.Track(track, idx))
                                    }
                                }
                            }.take(8)

                            if (quickItems.isNotEmpty()) {
                                val quickRows = quickItems.chunked(2)
                                itemsIndexed(
                                    items = quickRows,
                                    key = { idx, _ -> "quick_row_${activeFilter.name}_$idx" }
                                ) { _, row ->
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 16.dp, vertical = 4.dp),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                                    ) {
                                        row.forEach { item ->
                                            when (item) {
                                                QuickAccessItem.Liked -> LikedQuickTile(
                                                    title = strings.libraryTabLiked,
                                                    onClick = { viewModel.openLikedFromHome() },
                                                    modifier = Modifier.weight(1f)
                                                )
                                                is QuickAccessItem.Mix -> MixQuickTile(
                                                    mix = item.mix,
                                                    imageUrl = viewModel.resolveMixCoverUrl(item.mix),
                                                    onClick = { viewModel.openRoute(DetailRoute.MixDetail(item.mix)) },
                                                    modifier = Modifier.weight(1f)
                                                )
                                                is QuickAccessItem.Track -> QuickPickTile(
                                                    track = item.track,
                                                    imageUrl = viewModel.resolveTrackCoverUrl(item.track, "thumb"),
                                                    isCurrent = item.track.resolvedId == currentTrackId,
                                                    onClick = {
                                                        viewModel.playTracks(data.quickPicks, item.playIndex, "quick_picks")
                                                    },
                                                    modifier = Modifier.weight(1f)
                                                )
                                            }
                                        }
                                        if (row.size == 1) {
                                            Spacer(modifier = Modifier.weight(1f))
                                        }
                                    }
                                }
                            }
                        }

                        when (activeFilter) {
                            HomeFilter.ALL -> {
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
                                                    subtitle = mix.subtitle.ifBlank {
                                                        strings.tracksCount(mix.trackIds.size.coerceAtLeast(mix.tracks.size))
                                                    },
                                                    imageUrl = viewModel.resolveMixCoverUrl(mix),
                                                    onClick = { viewModel.openRoute(DetailRoute.MixDetail(mix)) },
                                                    modifier = Modifier.width(156.dp)
                                                )
                                            }
                                        }
                                    }
                                }

                                if (data.recentlyPlayed.isNotEmpty()) {
                                    item(key = "header_recent") {
                                        SectionHeader(
                                            title = strings.recentlyPlayed,
                                            actionLabel = strings.seeAll,
                                            onAction = { viewModel.openRoute(DetailRoute.RecentlyPlayed) }
                                        )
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
                                                    modifier = Modifier.width(156.dp)
                                                )
                                            }
                                        }
                                    }
                                }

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

                                if (discoverOnlineTracks.isNotEmpty()) {
                                    item(key = "header_discover_online") {
                                        SectionHeader(
                                            title = strings.discoverOnline,
                                            actionLabel = strings.seeAll,
                                            onAction = { selectedFilter = HomeFilter.ONLINE }
                                        )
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
                                                    modifier = Modifier.width(156.dp)
                                                )
                                            }
                                        }
                                    }
                                }
                            }

                            HomeFilter.MUSIC -> {
                                if (data.recentlyPlayed.isNotEmpty()) {
                                    item(key = "m_header_recent") {
                                        SectionHeader(
                                            title = strings.recentlyPlayed,
                                            actionLabel = strings.seeAll,
                                            onAction = { viewModel.openRoute(DetailRoute.RecentlyPlayed) }
                                        )
                                    }
                                    item(key = "m_row_recent") {
                                        LazyRow(
                                            contentPadding = PaddingValues(horizontal = 10.dp),
                                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                                        ) {
                                            itemsIndexed(
                                                items = data.recentlyPlayed,
                                                key = { index, track -> "m_recent_${index}_${track.resolvedId}" }
                                            ) { index, track ->
                                                MediaCard(
                                                    title = track.title.ifBlank { strings.untitledTrack },
                                                    subtitle = track.artistName.ifBlank { strings.unknownArtist },
                                                    imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                                    badge = if (track.isPreview) strings.previewBadge else null,
                                                    onClick = {
                                                        viewModel.playTracks(data.recentlyPlayed, index, "recently_played")
                                                    },
                                                    modifier = Modifier.width(156.dp)
                                                )
                                            }
                                        }
                                    }
                                }

                                val bylt = data.becauseYouListenedTo
                                if (bylt != null && bylt.tracks.isNotEmpty()) {
                                    val seedName = bylt.seedArtist?.name?.takeIf { it.isNotBlank() }
                                        ?: bylt.seedTrack?.title?.takeIf { it.isNotBlank() }
                                        ?: ""
                                    if (seedName.isNotEmpty()) {
                                        item(key = "m_header_bylt") {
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
                                            items = bylt.tracks.take(10),
                                            key = { index, track -> "m_bylt_${index}_${track.resolvedId}" }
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

                                if (data.topArtists.isNotEmpty()) {
                                    item(key = "m_header_top_artists") {
                                        SectionHeader(title = strings.topArtists)
                                    }
                                    item(key = "m_row_top_artists") {
                                        LazyRow(
                                            contentPadding = PaddingValues(horizontal = 10.dp),
                                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                                        ) {
                                            items(items = data.topArtists, key = { "m_artist_${it.id}" }) { artist ->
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

                                if (data.recommendedTracks.isNotEmpty()) {
                                    item(key = "m_header_recommended") {
                                        SectionHeader(title = strings.recommendedTracks)
                                    }
                                    itemsIndexed(
                                        items = data.recommendedTracks,
                                        key = { index, track -> "m_rec_${index}_${track.resolvedId}" }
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
                            }

                            HomeFilter.MIXES -> {
                                if (data.madeForYou.isNotEmpty()) {
                                    item(key = "mx_header_made_for_you") {
                                        SectionHeader(title = strings.madeForYou)
                                    }
                                    val mixRows = data.madeForYou.chunked(2)
                                    itemsIndexed(
                                        items = mixRows,
                                        key = { idx, _ -> "mx_grid_row_$idx" }
                                    ) { _, row ->
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(horizontal = 10.dp, vertical = 4.dp),
                                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                                        ) {
                                            row.forEach { mix ->
                                                MediaCard(
                                                    title = mix.title,
                                                    subtitle = mix.subtitle.ifBlank {
                                                        strings.tracksCount(mix.trackIds.size.coerceAtLeast(mix.tracks.size))
                                                    },
                                                    imageUrl = viewModel.resolveMixCoverUrl(mix),
                                                    onClick = { viewModel.openRoute(DetailRoute.MixDetail(mix)) },
                                                    modifier = Modifier.weight(1f)
                                                )
                                            }
                                            if (row.size == 1) {
                                                Spacer(modifier = Modifier.weight(1f))
                                            }
                                        }
                                    }
                                }

                                val bylt = data.becauseYouListenedTo
                                if (bylt != null && bylt.tracks.isNotEmpty()) {
                                    val seedName = bylt.seedArtist?.name?.takeIf { it.isNotBlank() }
                                        ?: bylt.seedTrack?.title?.takeIf { it.isNotBlank() }
                                        ?: ""
                                    if (seedName.isNotEmpty()) {
                                        item(key = "mx_header_bylt") {
                                            SectionHeader(title = strings.becauseYouListenedTitle(seedName))
                                        }
                                        itemsIndexed(
                                            items = bylt.tracks.take(12),
                                            key = { index, track -> "mx_bylt_${index}_${track.resolvedId}" }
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

                                if (data.madeForYou.isEmpty() && data.becauseYouListenedTo?.tracks.isNullOrEmpty()) {
                                    item(key = "mx_empty") {
                                        EmptyState(
                                            icon = Icons.Rounded.MusicNote,
                                            title = strings.homeEmptyTitle,
                                            subtitle = strings.homeEmptySubtitle
                                        )
                                    }
                                }
                            }

                            HomeFilter.ONLINE -> {
                                item(key = "on_header_discover") {
                                    SectionHeader(title = strings.discoverOnline)
                                }
                                itemsIndexed(
                                    items = discoverOnlineTracks,
                                    key = { index, track -> "on_disc_${index}_${track.resolvedId}" }
                                ) { index, track ->
                                    val canImport = searchState.capabilities?.canImport != false && track.canImport
                                    TrackListItem(
                                        track = track,
                                        imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                        isCurrent = track.resolvedId == currentTrackId,
                                        isPlaying = playbackState.isPlaying,
                                        onClick = {
                                            viewModel.playTracks(discoverOnlineTracks, index, "discover_online")
                                        },
                                        onMoreClick = { viewModel.openTrackActions(track) },
                                        trailingContent = {
                                            when {
                                                track.inLibrary -> {
                                                    BadgeChip(
                                                        text = strings.inLibraryBadge,
                                                        backgroundColor = extendedColors.offlineBadgeBg,
                                                        contentColor = extendedColors.offlineBadgeContent,
                                                        modifier = Modifier.padding(end = 4.dp)
                                                    )
                                                }
                                                canImport -> {
                                                    IconButton(onClick = { viewModel.importExternalTrack(track) }) {
                                                        Icon(
                                                            imageVector = Icons.Rounded.LibraryAdd,
                                                            contentDescription = strings.importToLibrary,
                                                            tint = colorScheme.primary,
                                                            modifier = Modifier.size(22.dp)
                                                        )
                                                    }
                                                }
                                            }
                                        }
                                    )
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
private fun FilterPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit
) {
    val colorScheme = MaterialTheme.colorScheme
    Surface(
        modifier = Modifier
            .heightIn(min = 36.dp)
            .clip(RoundedCornerShape(50))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(50),
        color = if (selected) colorScheme.primary else colorScheme.surfaceContainerHigh
    ) {
        Box(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge.copy(
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                ),
                color = if (selected) colorScheme.onPrimary else colorScheme.onSurface,
                maxLines = 1
            )
        }
    }
}

@Composable
private fun LikedQuickTile(
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colorScheme = MaterialTheme.colorScheme
    Surface(
        modifier = modifier
            .heightIn(min = 56.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(10.dp),
        color = colorScheme.surfaceContainerHigh
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(end = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(56.dp)
                    .background(
                        Brush.linearGradient(
                            colors = LikedTileGradientColors,
                            start = Offset.Zero,
                            end = Offset(140f, 140f)
                        )
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Rounded.Favorite,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(24.dp)
                )
            }
            Spacer(modifier = Modifier.width(10.dp))
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun MixQuickTile(
    mix: MixCardDto,
    imageUrl: String?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colorScheme = MaterialTheme.colorScheme
    Surface(
        modifier = modifier
            .heightIn(min = 56.dp)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(10.dp),
        color = colorScheme.surfaceContainerHigh
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(end = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            TrackArtwork(
                imageUrl = imageUrl,
                title = mix.title,
                size = 56.dp,
                cornerRadius = 0.dp
            )
            Spacer(modifier = Modifier.width(10.dp))
            Text(
                text = mix.title,
                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                color = colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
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
