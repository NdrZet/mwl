package com.mwl.music.ui.screens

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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.LibraryAdd
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.SearchOff
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mwl.music.data.ImportJobDto
import com.mwl.music.data.TrackDto
import com.mwl.music.ui.components.BadgeChip
import com.mwl.music.ui.components.EmptyState
import com.mwl.music.ui.components.ErrorState
import com.mwl.music.ui.components.LoadingState
import com.mwl.music.ui.components.MediaCard
import com.mwl.music.ui.components.SectionHeader
import com.mwl.music.ui.components.TrackListItem
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.theme.MwlThemeTokens
import com.mwl.music.ui.viewmodel.DetailRoute
import com.mwl.music.ui.viewmodel.MainViewModel
import com.mwl.music.ui.viewmodel.SearchMode
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SearchScreen(
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val extendedColors = MwlThemeTokens.extendedColors
    val focusManager = LocalFocusManager.current
    val layoutDirection = LocalLayoutDirection.current

    val searchState by viewModel.searchState.collectAsStateWithLifecycle()
    val playbackState by viewModel.playbackState.collectAsStateWithLifecycle()
    val pinnedIds by viewModel.pinnedTrackIds.collectAsStateWithLifecycle()
    val currentTrackId = playbackState.currentTrack?.resolvedId

    val listBottomPadding = PaddingValues(
        start = contentPadding.calculateStartPadding(layoutDirection),
        end = contentPadding.calculateEndPadding(layoutDirection),
        bottom = contentPadding.calculateBottomPadding() + 16.dp
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(top = contentPadding.calculateTopPadding())
            .imePadding()
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = strings.navSearch,
                style = MaterialTheme.typography.headlineLarge,
                color = colorScheme.onBackground,
                maxLines = 1
            )

            OutlinedTextField(
                value = searchState.query,
                onValueChange = { viewModel.updateSearchQuery(it) },
                placeholder = { Text(text = strings.searchHint, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Rounded.Search,
                        contentDescription = null
                    )
                },
                trailingIcon = {
                    if (searchState.query.isNotEmpty()) {
                        IconButton(onClick = { viewModel.updateSearchQuery("") }) {
                            Icon(
                                imageVector = Icons.Rounded.Close,
                                contentDescription = strings.clearSearch
                            )
                        }
                    }
                },
                singleLine = true,
                shape = RoundedCornerShape(16.dp),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(
                    onSearch = {
                        focusManager.clearFocus()
                        viewModel.executeSearchNow()
                    }
                ),
                modifier = Modifier.fillMaxWidth()
            )

            SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                SegmentedButton(
                    selected = searchState.mode == SearchMode.LOCAL,
                    onClick = { viewModel.setSearchMode(SearchMode.LOCAL) },
                    shape = SegmentedButtonDefaults.itemShape(index = 0, count = 2),
                    label = { Text(text = strings.searchLocalTab, maxLines = 1) }
                )
                SegmentedButton(
                    selected = searchState.mode == SearchMode.ONLINE,
                    onClick = { viewModel.setSearchMode(SearchMode.ONLINE) },
                    shape = SegmentedButtonDefaults.itemShape(index = 1, count = 2),
                    label = { Text(text = strings.searchOnlineTab, maxLines = 1) }
                )
            }
        }

        val queryBlank = searchState.query.trim().isEmpty()

        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            contentPadding = listBottomPadding
        ) {
            // Active / recent import jobs on Online tab
            if (searchState.mode == SearchMode.ONLINE && searchState.importJobs.isNotEmpty()) {
                item(key = "header_import_jobs") {
                    SectionHeader(title = strings.importJobsHeader)
                }
                items(
                    items = searchState.importJobs.take(6),
                    key = { "job_${it.id}" }
                ) { job ->
                    ImportJobRow(
                        job = job,
                        onCancel = { viewModel.cancelImportJob(job.id) },
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)
                    )
                }
            }

            when {
                searchState.isSearching -> {
                    item(key = "search_loading") {
                        LoadingState(message = strings.loading)
                    }
                }

                searchState.error != null && !queryBlank -> {
                    item(key = "search_error") {
                        ErrorState(
                            message = searchState.error.orEmpty(),
                            onRetry = { viewModel.executeSearchNow() }
                        )
                    }
                }

                searchState.mode == SearchMode.LOCAL && queryBlank -> {
                    item(key = "search_prompt") {
                        EmptyState(
                            icon = Icons.Rounded.Search,
                            title = strings.searchEmptyPromptTitle,
                            subtitle = strings.searchEmptyPromptSubtitle
                        )
                    }
                }

                searchState.mode == SearchMode.LOCAL -> {
                    val hasAny = searchState.localTracks.isNotEmpty() ||
                        searchState.localAlbums.isNotEmpty() ||
                        searchState.localArtists.isNotEmpty()

                    if (!hasAny) {
                        item(key = "local_no_results") {
                            EmptyState(
                                icon = Icons.Rounded.SearchOff,
                                title = strings.searchNoResultsTitle,
                                subtitle = strings.searchNoResultsSubtitle,
                                actionLabel = strings.searchOnlineTab,
                                onAction = { viewModel.setSearchMode(SearchMode.ONLINE) }
                            )
                        }
                    } else {
                        if (searchState.localArtists.isNotEmpty()) {
                            item(key = "header_local_artists") {
                                SectionHeader(title = strings.sectionArtists)
                            }
                            item(key = "row_local_artists") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    items(
                                        items = searchState.localArtists,
                                        key = { "s_artist_${it.id}" }
                                    ) { artist ->
                                        MediaCard(
                                            title = artist.name,
                                            subtitle = if (artist.albumCount > 0) strings.albumsCount(artist.albumCount) else null,
                                            imageUrl = viewModel.resolveArtistCoverUrl(artist, "thumb"),
                                            isCircular = true,
                                            onClick = { viewModel.openRoute(DetailRoute.ArtistDetail(artist.id)) },
                                            modifier = Modifier.width(120.dp)
                                        )
                                    }
                                }
                            }
                        }

                        if (searchState.localAlbums.isNotEmpty()) {
                            item(key = "header_local_albums") {
                                SectionHeader(title = strings.sectionAlbums)
                            }
                            item(key = "row_local_albums") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    items(
                                        items = searchState.localAlbums,
                                        key = { "s_album_${it.id}" }
                                    ) { album ->
                                        MediaCard(
                                            title = album.title,
                                            subtitle = album.albumArtist,
                                            imageUrl = viewModel.resolveAlbumCoverUrl(album.id, album.coverHash, "thumb"),
                                            onClick = { viewModel.openRoute(DetailRoute.AlbumDetail(album.id)) },
                                            modifier = Modifier.width(148.dp)
                                        )
                                    }
                                }
                            }
                        }

                        if (searchState.localTracks.isNotEmpty()) {
                            item(key = "header_local_tracks") {
                                SectionHeader(title = strings.sectionTracks)
                            }
                            itemsIndexed(
                                items = searchState.localTracks,
                                key = { index, track -> "s_track_${index}_${track.resolvedId}" }
                            ) { index, track ->
                                TrackListItem(
                                    track = track,
                                    imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                    isCurrent = track.resolvedId == currentTrackId,
                                    isPlaying = playbackState.isPlaying,
                                    isPinned = pinnedIds.contains(track.resolvedId),
                                    onClick = {
                                        viewModel.playTracks(searchState.localTracks, index, "search_local")
                                    },
                                    onToggleLike = { viewModel.toggleLike(track) },
                                    onMoreClick = { viewModel.openTrackActions(track) }
                                )
                            }
                        }
                    }
                }

                // Online tab with blank query -> Trending Online
                searchState.mode == SearchMode.ONLINE && queryBlank -> {
                    item(key = "header_trending") {
                        SectionHeader(title = strings.trendingOnline)
                    }
                    when {
                        searchState.isLoadingTrending && searchState.trendingTracks.isEmpty() -> {
                            item(key = "trending_loading") {
                                LoadingState(message = strings.loading)
                            }
                        }
                        searchState.trendingError != null && searchState.trendingTracks.isEmpty() -> {
                            item(key = "trending_error") {
                                ErrorState(
                                    message = searchState.trendingError.orEmpty(),
                                    onRetry = { viewModel.refreshTrending() }
                                )
                            }
                        }
                        searchState.trendingTracks.isEmpty() -> {
                            item(key = "trending_empty") {
                                EmptyState(
                                    icon = Icons.Rounded.Search,
                                    title = strings.searchEmptyPromptTitle,
                                    subtitle = strings.searchEmptyPromptSubtitle
                                )
                            }
                        }
                        else -> {
                            itemsIndexed(
                                items = searchState.trendingTracks,
                                key = { index, track -> "trend_${index}_${track.resolvedId}" }
                            ) { index, track ->
                                OnlineTrackRow(
                                    track = track,
                                    imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                    isCurrent = track.resolvedId == currentTrackId,
                                    isPlaying = playbackState.isPlaying,
                                    canImport = searchState.capabilities?.canImport != false && track.canImport,
                                    onClick = {
                                        viewModel.playTracks(searchState.trendingTracks, index, "trending_online")
                                    },
                                    onImport = { viewModel.importExternalTrack(track) },
                                    onMoreClick = { viewModel.openTrackActions(track) },
                                    badgeBg = extendedColors.offlineBadgeBg,
                                    badgeContent = extendedColors.offlineBadgeContent
                                )
                            }
                        }
                    }
                }

                // Online tab with non-blank query -> Search Results
                else -> {
                    val hasOnline = searchState.onlineTracks.isNotEmpty() ||
                        searchState.onlineAlbums.isNotEmpty() ||
                        searchState.onlineArtists.isNotEmpty()
                    if (!hasOnline) {
                        item(key = "online_no_results") {
                            EmptyState(
                                icon = Icons.Rounded.SearchOff,
                                title = strings.searchNoResultsTitle,
                                subtitle = strings.searchNoResultsSubtitle
                            )
                        }
                    } else {
                        if (searchState.onlineArtists.isNotEmpty()) {
                            item(key = "header_online_artists") {
                                SectionHeader(title = strings.sectionArtists)
                            }
                            item(key = "row_online_artists") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    items(
                                        items = searchState.onlineArtists,
                                        key = { "ext_artist_${it.provider}_${it.externalId}" }
                                    ) { artist ->
                                        MediaCard(
                                            title = artist.name,
                                            subtitle = if (artist.inLibrary) strings.inLibraryBadge else artist.genre,
                                            imageUrl = viewModel.resolveExternalCoverUrl(artist.imageUrl),
                                            isCircular = true,
                                            onClick = {
                                                val localId = artist.localArtistId
                                                if (!localId.isNullOrBlank()) {
                                                    viewModel.openRoute(DetailRoute.ArtistDetail(localId))
                                                } else {
                                                    viewModel.updateSearchQuery(artist.name)
                                                }
                                            },
                                            modifier = Modifier.width(120.dp)
                                        )
                                    }
                                }
                            }
                        }

                        if (searchState.onlineAlbums.isNotEmpty()) {
                            item(key = "header_online_albums") {
                                SectionHeader(title = strings.sectionAlbums)
                            }
                            item(key = "row_online_albums") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    items(
                                        items = searchState.onlineAlbums,
                                        key = { "ext_album_${it.provider}_${it.externalId}" }
                                    ) { album ->
                                        MediaCard(
                                            title = album.title,
                                            subtitle = album.artistName ?: album.releaseYear?.toString(),
                                            imageUrl = viewModel.resolveExternalCoverUrl(album.coverUrl),
                                            badge = if (album.inLibrary) strings.inLibraryBadge else null,
                                            onClick = {
                                                val localId = album.localAlbumId
                                                if (!localId.isNullOrBlank()) {
                                                    viewModel.openRoute(DetailRoute.AlbumDetail(localId))
                                                } else {
                                                    viewModel.updateSearchQuery(
                                                        listOfNotNull(album.artistName, album.title).joinToString(" ")
                                                    )
                                                }
                                            },
                                            modifier = Modifier.width(148.dp)
                                        )
                                    }
                                }
                            }
                        }

                        if (searchState.onlineTracks.isNotEmpty()) {
                            item(key = "header_online_tracks") {
                                SectionHeader(title = strings.sectionTracks)
                            }
                            itemsIndexed(
                                items = searchState.onlineTracks,
                                key = { index, track -> "ext_track_${index}_${track.resolvedId}" }
                            ) { index, track ->
                                OnlineTrackRow(
                                    track = track,
                                    imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                    isCurrent = track.resolvedId == currentTrackId,
                                    isPlaying = playbackState.isPlaying,
                                    canImport = searchState.capabilities?.canImport != false && track.canImport,
                                    onClick = {
                                        viewModel.playTracks(searchState.onlineTracks, index, "search_online")
                                    },
                                    onImport = { viewModel.importExternalTrack(track) },
                                    onMoreClick = { viewModel.openTrackActions(track) },
                                    badgeBg = extendedColors.offlineBadgeBg,
                                    badgeContent = extendedColors.offlineBadgeContent
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OnlineTrackRow(
    track: TrackDto,
    imageUrl: String?,
    isCurrent: Boolean,
    isPlaying: Boolean,
    canImport: Boolean,
    onClick: () -> Unit,
    onImport: () -> Unit,
    onMoreClick: () -> Unit,
    badgeBg: androidx.compose.ui.graphics.Color,
    badgeContent: androidx.compose.ui.graphics.Color
) {
    val strings = LocalStrings.current
    TrackListItem(
        track = track,
        imageUrl = imageUrl,
        isCurrent = isCurrent,
        isPlaying = isPlaying,
        onClick = onClick,
        onMoreClick = onMoreClick,
        trailingContent = {
            when {
                track.inLibrary -> {
                    BadgeChip(
                        text = strings.inLibraryBadge,
                        backgroundColor = badgeBg,
                        contentColor = badgeContent,
                        modifier = Modifier.padding(end = 4.dp)
                    )
                }
                canImport -> {
                    IconButton(onClick = onImport) {
                        Icon(
                            imageVector = Icons.Rounded.LibraryAdd,
                            contentDescription = strings.importToLibrary,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                }
            }
        }
    )
}

@Composable
private fun ImportJobRow(
    job: ImportJobDto,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val extendedColors = MwlThemeTokens.extendedColors
    val normalizedStatus = job.status.lowercase(Locale.US)
    val isActive = normalizedStatus == "queued" || normalizedStatus == "running"
    val statusLabel = when (normalizedStatus) {
        "queued" -> strings.importQueued
        "running" -> strings.importing
        "completed" -> strings.importCompleted
        "failed" -> strings.importFailed
        "cancelled", "canceled" -> strings.importCancelled
        else -> job.status
    }
    val progressValue = job.progress.toFloat().let { if (it > 1f) it / 100f else it }.coerceIn(0f, 1f)

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        color = colorScheme.surfaceContainerHigh
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 10.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = job.title,
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Medium),
                        color = colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = job.artist,
                            style = MaterialTheme.typography.bodySmall,
                            color = colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false)
                        )
                        val badgeColors = when (normalizedStatus) {
                            "completed" -> extendedColors.offlineBadgeBg to extendedColors.offlineBadgeContent
                            "failed" -> colorScheme.errorContainer to colorScheme.onErrorContainer
                            "queued", "running" -> extendedColors.onlineBadgeBg to extendedColors.onlineBadgeContent
                            else -> colorScheme.surfaceContainerHighest to colorScheme.onSurfaceVariant
                        }
                        BadgeChip(
                            text = statusLabel,
                            backgroundColor = badgeColors.first,
                            contentColor = badgeColors.second
                        )
                    }
                }
                if (normalizedStatus == "completed") {
                    Icon(
                        imageVector = Icons.Rounded.CheckCircle,
                        contentDescription = statusLabel,
                        tint = extendedColors.offlineBadgeContent,
                        modifier = Modifier
                            .padding(horizontal = 12.dp)
                            .size(20.dp)
                    )
                } else {
                    IconButton(
                        onClick = onCancel,
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = strings.cancelJob,
                            tint = colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }
            }
            if (isActive) {
                Spacer(modifier = Modifier.height(6.dp))
                if (normalizedStatus == "running" && progressValue > 0f) {
                    LinearProgressIndicator(
                        progress = { progressValue },
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(end = 8.dp)
                    )
                } else {
                    LinearProgressIndicator(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(end = 8.dp)
                    )
                }
            }
            val err = job.error?.takeIf { it.isNotBlank() && normalizedStatus == "failed" }
            if (err != null) {
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = err,
                    style = MaterialTheme.typography.bodySmall,
                    color = colorScheme.error,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(end = 8.dp)
                )
            }
        }
    }
}
