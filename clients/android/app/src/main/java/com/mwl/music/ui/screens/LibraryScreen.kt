package com.mwl.music.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Album
import androidx.compose.material.icons.rounded.DownloadDone
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mwl.music.data.AudioFormatters
import com.mwl.music.data.PlaylistDto
import com.mwl.music.data.TrackDto
import com.mwl.music.ui.components.CreateEditPlaylistDialog
import com.mwl.music.ui.components.EmptyState
import com.mwl.music.ui.components.ErrorState
import com.mwl.music.ui.components.LoadingState
import com.mwl.music.ui.components.MediaCard
import com.mwl.music.ui.components.TrackListItem
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.theme.TabularTextStyle
import com.mwl.music.ui.viewmodel.DetailRoute
import com.mwl.music.ui.viewmodel.LibrarySubTab
import com.mwl.music.ui.viewmodel.MainViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryScreen(
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val layoutDirection = LocalLayoutDirection.current

    val state by viewModel.libraryState.collectAsStateWithLifecycle()
    val playlists by viewModel.playlists.collectAsStateWithLifecycle()
    val playbackState by viewModel.playbackState.collectAsStateWithLifecycle()
    val pinnedIds by viewModel.pinnedTrackIds.collectAsStateWithLifecycle()

    LaunchedEffect(state.activeSubTab) {
        viewModel.selectLibrarySubTab(state.activeSubTab)
    }

    var showCreatePlaylistDialog by remember { mutableStateOf(false) }

    val listContentPadding = PaddingValues(
        start = contentPadding.calculateStartPadding(layoutDirection),
        end = contentPadding.calculateEndPadding(layoutDirection),
        bottom = contentPadding.calculateBottomPadding() + 16.dp
    )

    val gridContentPadding = PaddingValues(
        start = contentPadding.calculateStartPadding(layoutDirection) + 10.dp,
        end = contentPadding.calculateEndPadding(layoutDirection) + 10.dp,
        top = 8.dp,
        bottom = contentPadding.calculateBottomPadding() + 16.dp
    )

    val subTabs = listOf(
        LibrarySubTab.TRACKS to strings.libraryTabTracks,
        LibrarySubTab.LIKED to strings.libraryTabLiked,
        LibrarySubTab.ALBUMS to strings.libraryTabAlbums,
        LibrarySubTab.ARTISTS to strings.libraryTabArtists,
        LibrarySubTab.PLAYLISTS to strings.libraryTabPlaylists,
        LibrarySubTab.DOWNLOADS to strings.libraryTabDownloads
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(top = contentPadding.calculateTopPadding())
    ) {
        Text(
            text = strings.navLibrary,
            style = MaterialTheme.typography.headlineLarge,
            color = colorScheme.onBackground,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 8.dp)
        )

        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(items = subTabs, key = { it.first.name }) { (tab, label) ->
                FilterChip(
                    selected = state.activeSubTab == tab,
                    onClick = { viewModel.selectLibrarySubTab(tab) },
                    label = { Text(text = label, maxLines = 1) }
                )
            }
        }

        PullToRefreshBox(
            isRefreshing = state.isRefreshing,
            onRefresh = { viewModel.refreshLibraryTab() },
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f)
        ) {
            when (state.activeSubTab) {
                LibrarySubTab.TRACKS -> {
                    val sortOptions = listOf(
                        "title" to strings.sortTitle,
                        "recent" to strings.sortRecent,
                        "added" to strings.sortAdded
                    )
                    PaginatedTrackList(
                        tracks = state.tracks,
                        isLoading = state.isLoadingTracks,
                        isLoadingMore = state.isLoadingMoreTracks,
                        hasMore = !state.tracksNextCursor.isNullOrBlank(),
                        error = state.tracksError,
                        currentTrackId = playbackState.currentTrack?.resolvedId,
                        isPlaying = playbackState.isPlaying,
                        pinnedIds = pinnedIds,
                        sourceContext = "library_tracks",
                        emptyIcon = Icons.Rounded.MusicNote,
                        emptyTitle = strings.emptyTracksTitle,
                        emptySubtitle = strings.emptyTracksSubtitle,
                        sortOptions = sortOptions,
                        activeSort = state.tracksSort,
                        onSelectSort = { viewModel.setTracksSort(it) },
                        onRetry = { viewModel.refreshLibraryTab() },
                        onLoadMore = { viewModel.loadMoreTracks() },
                        viewModel = viewModel,
                        contentPadding = listContentPadding
                    )
                }

                LibrarySubTab.LIKED -> {
                    PaginatedTrackList(
                        tracks = state.likedTracks,
                        isLoading = state.isLoadingLiked,
                        isLoadingMore = state.isLoadingMoreLiked,
                        hasMore = !state.likedNextCursor.isNullOrBlank(),
                        error = state.likedError,
                        currentTrackId = playbackState.currentTrack?.resolvedId,
                        isPlaying = playbackState.isPlaying,
                        pinnedIds = pinnedIds,
                        sourceContext = "library_liked",
                        emptyIcon = Icons.Rounded.FavoriteBorder,
                        emptyTitle = strings.emptyLikedTitle,
                        emptySubtitle = strings.emptyLikedSubtitle,
                        sortOptions = emptyList(),
                        activeSort = "",
                        onSelectSort = {},
                        onRetry = { viewModel.refreshLibraryTab() },
                        onLoadMore = { viewModel.loadMoreLiked() },
                        viewModel = viewModel,
                        contentPadding = listContentPadding
                    )
                }

                LibrarySubTab.ALBUMS -> {
                    val gridState = rememberLazyGridState()
                    val shouldLoadMore by remember {
                        derivedStateOf {
                            val total = gridState.layoutInfo.totalItemsCount
                            val lastVisible = gridState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                            total > 0 && lastVisible >= total - 4
                        }
                    }
                    LaunchedEffect(shouldLoadMore, state.albumsNextCursor, state.isLoadingMoreAlbums) {
                        if (shouldLoadMore && !state.albumsNextCursor.isNullOrBlank() && !state.isLoadingMoreAlbums) {
                            viewModel.loadMoreAlbums()
                        }
                    }

                    val sortOptions = listOf(
                        "title" to strings.sortTitle,
                        "year_desc" to strings.sortYearDesc,
                        "year_asc" to strings.sortYearAsc,
                        "artist" to strings.sortArtist
                    )

                    when {
                        state.isLoadingAlbums && state.albums.isEmpty() -> {
                            LoadingState(message = strings.loading)
                        }
                        state.albumsError != null && state.albums.isEmpty() -> {
                            ErrorState(
                                message = state.albumsError.orEmpty(),
                                onRetry = { viewModel.refreshLibraryTab() }
                            )
                        }
                        state.albums.isEmpty() -> {
                            EmptyState(
                                icon = Icons.Rounded.Album,
                                title = strings.emptyAlbumsTitle,
                                subtitle = strings.emptyAlbumsSubtitle
                            )
                        }
                        else -> {
                            LazyVerticalGrid(
                                columns = GridCells.Adaptive(minSize = 152.dp),
                                state = gridState,
                                contentPadding = gridContentPadding,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.fillMaxSize()
                            ) {
                                item(
                                    key = "albums_sort_header",
                                    span = { GridItemSpan(maxLineSpan) }
                                ) {
                                    SortHeaderBar(
                                        countText = strings.albumsCount(state.albums.size),
                                        sortOptions = sortOptions,
                                        activeSort = state.albumsSort,
                                        onSelectSort = { viewModel.setAlbumsSort(it) }
                                    )
                                }
                                items(
                                    items = state.albums,
                                    key = { "lib_alb_${it.id}" }
                                ) { album ->
                                    MediaCard(
                                        title = album.title,
                                        subtitle = buildList {
                                            if (album.albumArtist.isNotBlank()) add(album.albumArtist)
                                            album.year?.takeIf { it > 0 }?.let { add(it.toString()) }
                                        }.joinToString(" • ").ifBlank { null },
                                        imageUrl = viewModel.resolveAlbumCoverUrl(album.id, album.coverHash, "thumb"),
                                        onClick = { viewModel.openRoute(DetailRoute.AlbumDetail(album.id)) }
                                    )
                                }
                                if (state.isLoadingMoreAlbums || !state.albumsNextCursor.isNullOrBlank()) {
                                    item(
                                        key = "albums_footer_loader",
                                        span = { GridItemSpan(maxLineSpan) }
                                    ) {
                                        LoadMoreFooter(isLoading = state.isLoadingMoreAlbums)
                                    }
                                }
                            }
                        }
                    }
                }

                LibrarySubTab.ARTISTS -> {
                    val gridState = rememberLazyGridState()
                    val shouldLoadMore by remember {
                        derivedStateOf {
                            val total = gridState.layoutInfo.totalItemsCount
                            val lastVisible = gridState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                            total > 0 && lastVisible >= total - 4
                        }
                    }
                    LaunchedEffect(shouldLoadMore, state.artistsNextCursor, state.isLoadingMoreArtists) {
                        if (shouldLoadMore && !state.artistsNextCursor.isNullOrBlank() && !state.isLoadingMoreArtists) {
                            viewModel.loadMoreArtists()
                        }
                    }

                    when {
                        state.isLoadingArtists && state.artists.isEmpty() -> {
                            LoadingState(message = strings.loading)
                        }
                        state.artistsError != null && state.artists.isEmpty() -> {
                            ErrorState(
                                message = state.artistsError.orEmpty(),
                                onRetry = { viewModel.refreshLibraryTab() }
                            )
                        }
                        state.artists.isEmpty() -> {
                            EmptyState(
                                icon = Icons.Rounded.Person,
                                title = strings.emptyArtistsTitle,
                                subtitle = strings.emptyArtistsSubtitle
                            )
                        }
                        else -> {
                            LazyVerticalGrid(
                                columns = GridCells.Adaptive(minSize = 132.dp),
                                state = gridState,
                                contentPadding = gridContentPadding,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.fillMaxSize()
                            ) {
                                items(
                                    items = state.artists,
                                    key = { "lib_art_${it.id}" }
                                ) { artist ->
                                    MediaCard(
                                        title = artist.name,
                                        subtitle = if (artist.albumCount > 0) strings.albumsCount(artist.albumCount) else null,
                                        imageUrl = viewModel.resolveArtistCoverUrl(artist, "thumb"),
                                        isCircular = true,
                                        onClick = { viewModel.openRoute(DetailRoute.ArtistDetail(artist.id)) }
                                    )
                                }
                                if (state.isLoadingMoreArtists || !state.artistsNextCursor.isNullOrBlank()) {
                                    item(
                                        key = "artists_footer_loader",
                                        span = { GridItemSpan(maxLineSpan) }
                                    ) {
                                        LoadMoreFooter(isLoading = state.isLoadingMoreArtists)
                                    }
                                }
                            }
                        }
                    }
                }

                LibrarySubTab.PLAYLISTS -> {
                    when {
                        state.isLoadingPlaylists && playlists.isEmpty() -> {
                            LoadingState(message = strings.loading)
                        }
                        state.playlistsError != null && playlists.isEmpty() -> {
                            ErrorState(
                                message = state.playlistsError.orEmpty(),
                                onRetry = { viewModel.refreshLibraryTab() }
                            )
                        }
                        else -> {
                            LazyColumn(
                                modifier = Modifier.fillMaxSize(),
                                contentPadding = listContentPadding
                            ) {
                                item(key = "pl_new_header") {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 16.dp, vertical = 10.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(
                                            text = strings.tracksCount(playlists.sumOf { it.trackCount }),
                                            style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                                            color = colorScheme.onSurfaceVariant
                                        )
                                        Button(
                                            onClick = { showCreatePlaylistDialog = true },
                                            modifier = Modifier.heightIn(min = 48.dp)
                                        ) {
                                            Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                                            Spacer(modifier = Modifier.width(6.dp))
                                            Text(text = strings.newPlaylist, maxLines = 1)
                                        }
                                    }
                                }

                                if (playlists.isEmpty()) {
                                    item(key = "pl_empty") {
                                        EmptyState(
                                            icon = Icons.AutoMirrored.Rounded.QueueMusic,
                                            title = strings.emptyPlaylistsTitle,
                                            subtitle = strings.emptyPlaylistsSubtitle,
                                            actionLabel = strings.newPlaylist,
                                            onAction = { showCreatePlaylistDialog = true }
                                        )
                                    }
                                } else {
                                    items(
                                        items = playlists,
                                        key = { "lib_pl_${it.id}" }
                                    ) { playlist ->
                                        PlaylistRow(
                                            playlist = playlist,
                                            onClick = { viewModel.openRoute(DetailRoute.PlaylistDetail(playlist.id)) }
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                LibrarySubTab.DOWNLOADS -> {
                    val downloadTracks = remember(state.downloads) { state.downloads.map { it.track } }
                    val totalSizeBytes = remember(state.downloads) { state.downloads.sumOf { it.sizeBytes } }

                    when {
                        state.isLoadingDownloads && state.downloads.isEmpty() -> {
                            LoadingState(message = strings.loading)
                        }
                        downloadTracks.isEmpty() -> {
                            EmptyState(
                                icon = Icons.Rounded.DownloadDone,
                                title = strings.emptyDownloadsTitle,
                                subtitle = strings.emptyDownloadsSubtitle
                            )
                        }
                        else -> {
                            LazyColumn(
                                modifier = Modifier.fillMaxSize(),
                                contentPadding = listContentPadding
                            ) {
                                item(key = "dl_actions_header") {
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 16.dp, vertical = 10.dp),
                                        verticalArrangement = Arrangement.spacedBy(10.dp)
                                    ) {
                                        Text(
                                            text = "${strings.tracksCount(downloadTracks.size)} • ${AudioFormatters.formatBytes(totalSizeBytes)}",
                                            style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                                            color = colorScheme.onSurfaceVariant
                                        )
                                        PlayShuffleBar(
                                            onPlayAll = { viewModel.playTracks(downloadTracks, 0, "downloads") },
                                            onShuffleAll = { viewModel.playTracks(downloadTracks.shuffled(), 0, "downloads") }
                                        )
                                    }
                                }
                                itemsIndexed(
                                    items = downloadTracks,
                                    key = { index, track -> "lib_dl_${index}_${track.resolvedId}" }
                                ) { index, track ->
                                    TrackListItem(
                                        track = track,
                                        imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                        isCurrent = track.resolvedId == playbackState.currentTrack?.resolvedId,
                                        isPlaying = playbackState.isPlaying,
                                        isPinned = true,
                                        onClick = { viewModel.playTracks(downloadTracks, index, "downloads") },
                                        onToggleLike = { viewModel.toggleLike(track) },
                                        onMoreClick = { viewModel.openTrackActions(track) }
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showCreatePlaylistDialog) {
        CreateEditPlaylistDialog(
            onDismiss = { showCreatePlaylistDialog = false },
            onConfirm = { name, description ->
                showCreatePlaylistDialog = false
                viewModel.createPlaylist(name, description)
            }
        )
    }
}

@Composable
private fun PaginatedTrackList(
    tracks: List<TrackDto>,
    isLoading: Boolean,
    isLoadingMore: Boolean,
    hasMore: Boolean,
    error: String?,
    currentTrackId: String?,
    isPlaying: Boolean,
    pinnedIds: Set<String>,
    sourceContext: String,
    emptyIcon: androidx.compose.ui.graphics.vector.ImageVector,
    emptyTitle: String,
    emptySubtitle: String,
    sortOptions: List<Pair<String, String>>,
    activeSort: String,
    onSelectSort: (String) -> Unit,
    onRetry: () -> Unit,
    onLoadMore: () -> Unit,
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val listState = rememberLazyListState()
    val shouldLoadMore by remember {
        derivedStateOf {
            val total = listState.layoutInfo.totalItemsCount
            val lastVisible = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            total > 0 && lastVisible >= total - 5
        }
    }
    LaunchedEffect(shouldLoadMore, hasMore, isLoadingMore) {
        if (shouldLoadMore && hasMore && !isLoadingMore) {
            onLoadMore()
        }
    }

    when {
        isLoading && tracks.isEmpty() -> {
            LoadingState(message = LocalStrings.current.loading)
        }
        error != null && tracks.isEmpty() -> {
            ErrorState(message = error, onRetry = onRetry)
        }
        tracks.isEmpty() -> {
            EmptyState(icon = emptyIcon, title = emptyTitle, subtitle = emptySubtitle)
        }
        else -> {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = contentPadding
            ) {
                item(key = "${sourceContext}_header") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        if (sortOptions.isNotEmpty()) {
                            SortHeaderBar(
                                countText = LocalStrings.current.tracksCount(tracks.size),
                                sortOptions = sortOptions,
                                activeSort = activeSort,
                                onSelectSort = onSelectSort,
                                applyHorizontalPadding = false
                            )
                        }
                        PlayShuffleBar(
                            onPlayAll = { viewModel.playTracks(tracks, 0, sourceContext) },
                            onShuffleAll = { viewModel.playTracks(tracks.shuffled(), 0, sourceContext) }
                        )
                    }
                }
                itemsIndexed(
                    items = tracks,
                    key = { index, track -> "${sourceContext}_${index}_${track.resolvedId}" }
                ) { index, track ->
                    TrackListItem(
                        track = track,
                        imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                        isCurrent = track.resolvedId == currentTrackId,
                        isPlaying = isPlaying,
                        isPinned = pinnedIds.contains(track.resolvedId),
                        onClick = { viewModel.playTracks(tracks, index, sourceContext) },
                        onToggleLike = { viewModel.toggleLike(track) },
                        onMoreClick = { viewModel.openTrackActions(track) }
                    )
                }
                if (isLoadingMore || hasMore) {
                    item(key = "${sourceContext}_loader") {
                        LoadMoreFooter(isLoading = isLoadingMore)
                    }
                }
            }
        }
    }
}

@Composable
private fun PlayShuffleBar(
    onPlayAll: () -> Unit,
    onShuffleAll: () -> Unit
) {
    val strings = LocalStrings.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Button(
            onClick = onPlayAll,
            modifier = Modifier
                .weight(1f)
                .heightIn(min = 48.dp)
        ) {
            Icon(Icons.Rounded.PlayArrow, contentDescription = null, modifier = Modifier.size(20.dp))
            Spacer(modifier = Modifier.width(6.dp))
            Text(text = strings.playAll, maxLines = 1)
        }
        FilledTonalButton(
            onClick = onShuffleAll,
            modifier = Modifier
                .weight(1f)
                .heightIn(min = 48.dp)
        ) {
            Icon(Icons.Rounded.Shuffle, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(modifier = Modifier.width(6.dp))
            Text(text = strings.shuffleAll, maxLines = 1)
        }
    }
}

@Composable
private fun SortHeaderBar(
    countText: String,
    sortOptions: List<Pair<String, String>>,
    activeSort: String,
    onSelectSort: (String) -> Unit,
    applyHorizontalPadding: Boolean = true
) {
    val strings = LocalStrings.current
    var expanded by remember { mutableStateOf(false) }
    val activeLabel = sortOptions.firstOrNull { it.first == activeSort }?.second ?: strings.sortBy

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = if (applyHorizontalPadding) 6.dp else 0.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = countText,
            style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        Box {
            TextButton(
                onClick = { expanded = true },
                modifier = Modifier.heightIn(min = 48.dp)
            ) {
                Icon(Icons.Rounded.SwapVert, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(modifier = Modifier.width(4.dp))
                Text(text = activeLabel, maxLines = 1)
            }
            DropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false }
            ) {
                sortOptions.forEach { (key, label) ->
                    DropdownMenuItem(
                        text = { Text(text = label) },
                        onClick = {
                            expanded = false
                            onSelectSort(key)
                        }
                    )
                }
            }
        }
    }
}

@Composable
private fun PlaylistRow(
    playlist: PlaylistDto,
    onClick: () -> Unit
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        color = colorScheme.surface.copy(alpha = 0f)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 68.dp)
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(50.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colorScheme.surfaceContainerHigh),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.QueueMusic,
                    contentDescription = null,
                    tint = colorScheme.primary,
                    modifier = Modifier.size(26.dp)
                )
            }
            Spacer(modifier = Modifier.width(14.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = playlist.name,
                    style = MaterialTheme.typography.titleMedium,
                    color = colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = strings.tracksCount(playlist.trackCount),
                    style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                    color = colorScheme.onSurfaceVariant,
                    maxLines = 1
                )
            }
            Icon(
                imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                contentDescription = null,
                tint = colorScheme.onSurfaceVariant
            )
        }
    }
}

@Composable
private fun LoadMoreFooter(isLoading: Boolean) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 18.dp),
        contentAlignment = Alignment.Center
    ) {
        if (isLoading) {
            CircularProgressIndicator(
                modifier = Modifier.size(26.dp),
                strokeWidth = 2.5.dp
            )
        } else {
            Spacer(modifier = Modifier.height(26.dp))
        }
    }
}
