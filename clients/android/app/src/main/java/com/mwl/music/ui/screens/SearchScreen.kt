package com.mwl.music.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.HighQuality
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.SearchOff
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mwl.music.ui.components.EmptyState
import com.mwl.music.ui.components.ErrorState
import com.mwl.music.ui.components.LoadingState
import com.mwl.music.ui.components.MediaCard
import com.mwl.music.ui.components.SectionHeader
import com.mwl.music.ui.components.TrackListItem
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.viewmodel.DetailRoute
import com.mwl.music.ui.viewmodel.MainViewModel

@Composable
fun SearchScreen(
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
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
            verticalArrangement = Arrangement.spacedBy(10.dp)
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
                placeholder = {
                    Text(
                        text = strings.searchHint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                },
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

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                FilterChip(
                    selected = searchState.flacOnly,
                    onClick = { viewModel.toggleFlacOnlySearch() },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.HighQuality,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                    },
                    label = { Text(text = strings.flacOnlyLabel, maxLines = 1) }
                )
            }

            if (searchState.flacOnly && searchState.meta?.losslessExternalAvailable == false) {
                Text(
                    text = strings.flacExternalUnavailableHint,
                    style = MaterialTheme.typography.bodySmall,
                    color = colorScheme.onSurfaceVariant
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

                queryBlank -> {
                    when {
                        searchState.isLoadingTrending && searchState.trendingTracks.isEmpty() -> {
                            item(key = "trending_loading") {
                                LoadingState(message = strings.loading)
                            }
                        }
                        searchState.trendingTracks.isNotEmpty() -> {
                            item(key = "header_trending") {
                                SectionHeader(title = strings.trendingTitle)
                            }
                            itemsIndexed(
                                items = searchState.trendingTracks,
                                key = { index, track -> "trend_${index}_${track.resolvedId}" }
                            ) { index, track ->
                                TrackListItem(
                                    track = track,
                                    imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                    isCurrent = track.resolvedId == currentTrackId,
                                    isPlaying = playbackState.isPlaying,
                                    isPinned = pinnedIds.contains(track.resolvedId),
                                    onClick = {
                                        viewModel.playTracks(searchState.trendingTracks, index, "trending")
                                    },
                                    onToggleLike = { viewModel.toggleLike(track) },
                                    onMoreClick = { viewModel.openTrackActions(track) }
                                )
                            }
                        }
                        else -> {
                            item(key = "search_prompt") {
                                EmptyState(
                                    icon = Icons.Rounded.Search,
                                    title = strings.searchEmptyPromptTitle,
                                    subtitle = strings.searchEmptyPromptSubtitle
                                )
                            }
                        }
                    }
                }

                else -> {
                    val hasAny = searchState.tracks.isNotEmpty() ||
                        searchState.albums.isNotEmpty() ||
                        searchState.artists.isNotEmpty()

                    if (!hasAny) {
                        item(key = "search_no_results") {
                            EmptyState(
                                icon = Icons.Rounded.SearchOff,
                                title = strings.searchNoResultsTitle,
                                subtitle = strings.searchNoResultsSubtitle
                            )
                        }
                    } else {
                        if (searchState.artists.isNotEmpty()) {
                            item(key = "header_search_artists") {
                                SectionHeader(title = strings.sectionArtists)
                            }
                            item(key = "row_search_artists") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    items(
                                        items = searchState.artists,
                                        key = { "s_artist_${it.id}" }
                                    ) { artist ->
                                        MediaCard(
                                            title = artist.name,
                                            subtitle = artist.genre?.takeIf { it.isNotBlank() }
                                                ?: if (artist.albumCount > 0) strings.albumsCount(artist.albumCount) else null,
                                            imageUrl = viewModel.resolveArtistCoverUrl(artist, "thumb"),
                                            isCircular = true,
                                            onClick = {
                                                val targetId = artist.localArtistId?.takeIf { it.isNotBlank() }
                                                    ?: artist.id.takeIf { it.isNotBlank() }
                                                if (targetId != null) {
                                                    viewModel.openRoute(DetailRoute.ArtistDetail(targetId))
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

                        if (searchState.albums.isNotEmpty()) {
                            item(key = "header_search_albums") {
                                SectionHeader(title = strings.sectionAlbums)
                            }
                            item(key = "row_search_albums") {
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                                ) {
                                    items(
                                        items = searchState.albums,
                                        key = { "s_album_${it.id}" }
                                    ) { album ->
                                        val cover = if (!album.coverUrl.isNullOrBlank()) {
                                            viewModel.resolveExternalCoverUrl(album.coverUrl)
                                        } else {
                                            viewModel.resolveAlbumCoverUrl(album.id, album.coverHash, "thumb")
                                        }
                                        MediaCard(
                                            title = album.title,
                                            subtitle = album.albumArtist.ifBlank { album.year?.toString() },
                                            imageUrl = cover,
                                            onClick = {
                                                val targetId = album.localAlbumId?.takeIf { it.isNotBlank() }
                                                    ?: album.id.takeIf { it.isNotBlank() }
                                                if (targetId != null) {
                                                    viewModel.openRoute(DetailRoute.AlbumDetail(targetId))
                                                } else {
                                                    viewModel.updateSearchQuery(
                                                        listOfNotNull(
                                                            album.albumArtist.takeIf { it.isNotBlank() },
                                                            album.title.takeIf { it.isNotBlank() }
                                                        ).joinToString(" ")
                                                    )
                                                }
                                            },
                                            modifier = Modifier.width(148.dp)
                                        )
                                    }
                                }
                            }
                        }

                        if (searchState.tracks.isNotEmpty()) {
                            item(key = "header_search_tracks") {
                                SectionHeader(title = strings.sectionTracks)
                            }
                            itemsIndexed(
                                items = searchState.tracks,
                                key = { index, track -> "s_track_${index}_${track.resolvedId}" }
                            ) { index, track ->
                                TrackListItem(
                                    track = track,
                                    imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                    isCurrent = track.resolvedId == currentTrackId,
                                    isPlaying = playbackState.isPlaying,
                                    isPinned = pinnedIds.contains(track.resolvedId),
                                    onClick = {
                                        viewModel.playTracks(searchState.tracks, index, "search")
                                    },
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
