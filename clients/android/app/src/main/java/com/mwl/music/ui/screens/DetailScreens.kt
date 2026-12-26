package com.mwl.music.ui.screens

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.BarChart
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Radio
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material.icons.rounded.SwapVert
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import com.mwl.music.data.AudioFormatters
import com.mwl.music.data.MixCardDto
import com.mwl.music.data.TopArtistStatDto
import com.mwl.music.data.TopTrackStatDto
import com.mwl.music.data.TrackDto
import com.mwl.music.ui.components.AlbumArtwork
import com.mwl.music.ui.components.ArtistAvatar
import com.mwl.music.ui.components.ConfirmDialog
import com.mwl.music.ui.components.CreateEditPlaylistDialog
import com.mwl.music.ui.components.EmptyState
import com.mwl.music.ui.components.ErrorState
import com.mwl.music.ui.components.LoadingState
import com.mwl.music.ui.components.MediaCard
import com.mwl.music.ui.components.SectionHeader
import com.mwl.music.ui.components.TrackArtwork
import com.mwl.music.ui.components.TrackListItem
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.theme.TabularTextStyle
import com.mwl.music.ui.viewmodel.DetailRoute
import com.mwl.music.ui.viewmodel.MainViewModel

@Composable
private fun detailListPadding(contentPadding: PaddingValues): PaddingValues {
    val ld = LocalLayoutDirection.current
    return PaddingValues(
        start = contentPadding.calculateStartPadding(ld),
        end = contentPadding.calculateEndPadding(ld),
        bottom = contentPadding.calculateBottomPadding() + 16.dp
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DetailTopBar(
    title: String,
    topPadding: PaddingValues,
    onBack: () -> Unit,
    actions: @Composable () -> Unit = {}
) {
    val strings = LocalStrings.current
    TopAppBar(
        title = {
            Text(
                text = title,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        navigationIcon = {
            IconButton(onClick = onBack) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = strings.back
                )
            }
        },
        actions = { actions() },
        windowInsets = WindowInsets(0, 0, 0, 0),
        colors = TopAppBarDefaults.topAppBarColors(
            containerColor = MaterialTheme.colorScheme.background,
            titleContentColor = MaterialTheme.colorScheme.onBackground
        ),
        modifier = Modifier.padding(top = topPadding.calculateTopPadding())
    )
}

// --- Album Detail ---

@Composable
fun AlbumDetailScreen(
    albumId: String,
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val detailState by viewModel.detailState.collectAsStateWithLifecycle()
    val playbackState by viewModel.playbackState.collectAsStateWithLifecycle()
    val pinnedIds by viewModel.pinnedTrackIds.collectAsStateWithLifecycle()

    LaunchedEffect(albumId) {
        if (detailState.albumId != albumId || detailState.albumDetail == null) {
            viewModel.loadAlbumDetail(albumId)
        }
    }

    val album = detailState.albumDetail?.takeIf { it.id == albumId }
    val currentTrackId = playbackState.currentTrack?.resolvedId

    Column(modifier = Modifier.fillMaxSize()) {
        DetailTopBar(
            title = album?.title ?: strings.albumLabel,
            topPadding = contentPadding,
            onBack = { viewModel.popBackStack() }
        )

        when {
            detailState.isLoadingAlbum && album == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    LoadingState(message = strings.loading)
                }
            }
            detailState.albumError != null && album == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    ErrorState(
                        message = detailState.albumError.orEmpty(),
                        onRetry = { viewModel.loadAlbumDetail(albumId) }
                    )
                }
            }
            album != null -> {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentPadding = detailListPadding(contentPadding)
                ) {
                    item(key = "album_hero") {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 24.dp, vertical = 12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            AlbumArtwork(
                                imageUrl = viewModel.resolveAlbumCoverUrl(album.id, album.coverHash, "full"),
                                title = album.title,
                                cornerRadius = 16.dp,
                                modifier = Modifier.width(216.dp)
                            )
                            Spacer(modifier = Modifier.height(18.dp))
                            Text(
                                text = album.title,
                                style = MaterialTheme.typography.headlineMedium,
                                color = colorScheme.onBackground,
                                textAlign = TextAlign.Center
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            val artistId = album.albumArtistId?.takeIf { it.isNotBlank() }
                            Text(
                                text = album.albumArtist.ifBlank { strings.unknownArtist },
                                style = MaterialTheme.typography.titleMedium,
                                color = if (artistId != null) colorScheme.primary else colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center,
                                modifier = if (artistId != null) {
                                    Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { viewModel.openRoute(DetailRoute.ArtistDetail(artistId)) }
                                        .padding(horizontal = 8.dp, vertical = 4.dp)
                                } else {
                                    Modifier
                                }
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            val metaParts = buildList {
                                album.year?.takeIf { it > 0 }?.let { add(it.toString()) }
                                add(strings.tracksCount(album.tracks.size.coerceAtLeast(album.trackCount)))
                                if (album.totalDurationSec > 0.0) {
                                    add(AudioFormatters.formatDuration(album.totalDurationSec))
                                }
                            }
                            Text(
                                text = metaParts.joinToString(" • "),
                                style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                                color = colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center
                            )
                            Spacer(modifier = Modifier.height(18.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                Button(
                                    onClick = {
                                        viewModel.playTracks(album.tracks, 0, "album:${album.id}")
                                    },
                                    enabled = album.tracks.isNotEmpty(),
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                ) {
                                    Icon(Icons.Rounded.PlayArrow, contentDescription = null, modifier = Modifier.size(20.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(text = strings.playAll, maxLines = 1)
                                }
                                FilledTonalButton(
                                    onClick = {
                                        val shuffled = album.tracks.shuffled()
                                        viewModel.playTracks(shuffled, 0, "album:${album.id}")
                                    },
                                    enabled = album.tracks.isNotEmpty(),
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
                    }

                    itemsIndexed(
                        items = album.tracks,
                        key = { index, track -> "alb_t_${index}_${track.resolvedId}" }
                    ) { index, track ->
                        TrackListItem(
                            track = track,
                            imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                            isCurrent = track.resolvedId == currentTrackId,
                            isPlaying = playbackState.isPlaying,
                            isPinned = pinnedIds.contains(track.resolvedId),
                            trackNumber = track.trackNumber ?: (index + 1),
                            onClick = {
                                viewModel.playTracks(album.tracks, index, "album:${album.id}")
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

// --- Artist Detail ---

@Composable
fun ArtistDetailScreen(
    artistId: String,
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val detailState by viewModel.detailState.collectAsStateWithLifecycle()
    val playbackState by viewModel.playbackState.collectAsStateWithLifecycle()
    val pinnedIds by viewModel.pinnedTrackIds.collectAsStateWithLifecycle()
    val settings by viewModel.settings.collectAsStateWithLifecycle()

    LaunchedEffect(artistId) {
        if (detailState.artistId != artistId || detailState.artistDetail == null) {
            viewModel.loadArtistDetail(artistId)
        }
    }

    val artist = detailState.artistDetail?.takeIf { it.id == artistId }
    val similar = detailState.similarArtists?.takeIf { detailState.artistId == artistId }
    val currentTrackId = playbackState.currentTrack?.resolvedId
    var bioExpanded by rememberSaveable(artistId) { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize()) {
        DetailTopBar(
            title = artist?.name ?: strings.artistLabel,
            topPadding = contentPadding,
            onBack = { viewModel.popBackStack() }
        )

        when {
            detailState.isLoadingArtist && artist == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    LoadingState(message = strings.loading)
                }
            }
            detailState.artistError != null && artist == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    ErrorState(
                        message = detailState.artistError.orEmpty(),
                        onRetry = { viewModel.loadArtistDetail(artistId) }
                    )
                }
            }
            artist != null -> {
                val bannerUrl = viewModel.resolveArtistBannerUrl(artist)
                val bio = remember(artist, strings.isRussian, settings.language) {
                    if (strings.isRussian) {
                        artist.bioRu?.takeIf { it.isNotBlank() } ?: artist.bioEn
                    } else {
                        artist.bioEn?.takeIf { it.isNotBlank() } ?: artist.bioRu
                    }
                }

                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentPadding = detailListPadding(contentPadding)
                ) {
                    item(key = "artist_hero") {
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(190.dp)
                                    .background(colorScheme.surfaceContainer)
                            ) {
                                if (!bannerUrl.isNullOrBlank()) {
                                    AsyncImage(
                                        model = bannerUrl,
                                        contentDescription = artist.name,
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.fillMaxSize()
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(
                                            Brush.verticalGradient(
                                                colors = listOf(
                                                    Color.Transparent,
                                                    colorScheme.background.copy(alpha = 0.85f),
                                                    colorScheme.background
                                                )
                                            )
                                        )
                                )
                                Column(
                                    modifier = Modifier
                                        .align(Alignment.BottomCenter)
                                        .padding(horizontal = 16.dp, vertical = 8.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally
                                ) {
                                    ArtistAvatar(
                                        imageUrl = bannerUrl,
                                        name = artist.name,
                                        size = 92.dp
                                    )
                                    Spacer(modifier = Modifier.height(10.dp))
                                    Text(
                                        text = artist.name,
                                        style = MaterialTheme.typography.headlineMedium,
                                        color = colorScheme.onBackground,
                                        textAlign = TextAlign.Center,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    val genre = artist.genre?.takeIf { it.isNotBlank() }
                                    if (genre != null) {
                                        Text(
                                            text = genre,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colorScheme.onSurfaceVariant,
                                            maxLines = 1
                                        )
                                    }
                                }
                            }

                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                Button(
                                    onClick = {
                                        viewModel.playTracks(artist.tracks, 0, "artist:${artist.id}")
                                    },
                                    enabled = artist.tracks.isNotEmpty(),
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                ) {
                                    Icon(Icons.Rounded.PlayArrow, contentDescription = null, modifier = Modifier.size(20.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(text = strings.playAll, maxLines = 1)
                                }
                                FilledTonalButton(
                                    onClick = { viewModel.startRadio(artistId = artist.id) },
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                ) {
                                    Icon(Icons.Rounded.Radio, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(text = strings.startRadio, maxLines = 1)
                                }
                            }
                        }
                    }

                    if (!bio.isNullOrBlank()) {
                        item(key = "artist_bio") {
                            Surface(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 6.dp)
                                    .animateContentSize(),
                                shape = RoundedCornerShape(14.dp),
                                color = colorScheme.surfaceContainerLow
                            ) {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(14.dp)
                                ) {
                                    Text(
                                        text = strings.artistBio,
                                        style = MaterialTheme.typography.titleSmall,
                                        color = colorScheme.onSurface
                                    )
                                    Spacer(modifier = Modifier.height(6.dp))
                                    Text(
                                        text = bio,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = colorScheme.onSurfaceVariant,
                                        maxLines = if (bioExpanded) Int.MAX_VALUE else 3,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    if (bio.length > 140) {
                                        TextButton(
                                            onClick = { bioExpanded = !bioExpanded },
                                            modifier = Modifier
                                                .align(Alignment.End)
                                                .heightIn(min = 48.dp)
                                        ) {
                                            Text(text = if (bioExpanded) strings.showLess else strings.showMore)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if (artist.albums.isNotEmpty()) {
                        item(key = "header_artist_albums") {
                            SectionHeader(title = strings.artistAlbums)
                        }
                        item(key = "row_artist_albums") {
                            LazyRow(
                                contentPadding = PaddingValues(horizontal = 10.dp),
                                horizontalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                items(
                                    items = artist.albums,
                                    key = { "art_alb_${it.id}" }
                                ) { album ->
                                    MediaCard(
                                        title = album.title,
                                        subtitle = album.year?.toString() ?: strings.tracksCount(album.trackCount),
                                        imageUrl = viewModel.resolveAlbumCoverUrl(album.id, album.coverHash, "thumb"),
                                        onClick = { viewModel.openRoute(DetailRoute.AlbumDetail(album.id)) },
                                        modifier = Modifier.width(148.dp)
                                    )
                                }
                            }
                        }
                    }

                    if (artist.tracks.isNotEmpty()) {
                        item(key = "header_artist_tracks") {
                            SectionHeader(title = strings.artistTopTracks)
                        }
                        itemsIndexed(
                            items = artist.tracks,
                            key = { index, track -> "art_t_${index}_${track.resolvedId}" }
                        ) { index, track ->
                            TrackListItem(
                                track = track,
                                imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                isCurrent = track.resolvedId == currentTrackId,
                                isPlaying = playbackState.isPlaying,
                                isPinned = pinnedIds.contains(track.resolvedId),
                                onClick = {
                                    viewModel.playTracks(artist.tracks, index, "artist:${artist.id}")
                                },
                                onToggleLike = { viewModel.toggleLike(track) },
                                onMoreClick = { viewModel.openTrackActions(track) }
                            )
                        }
                    }

                    val localSimilar = similar?.local.orEmpty()
                    val externalSimilar = similar?.external.orEmpty()
                    if (localSimilar.isNotEmpty() || externalSimilar.isNotEmpty()) {
                        item(key = "header_similar_artists") {
                            SectionHeader(title = strings.similarArtists)
                        }
                        item(key = "row_similar_artists") {
                            LazyRow(
                                contentPadding = PaddingValues(horizontal = 10.dp),
                                horizontalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                items(
                                    items = localSimilar,
                                    key = { "sim_loc_${it.id}" }
                                ) { simArtist ->
                                    MediaCard(
                                        title = simArtist.name,
                                        subtitle = null,
                                        imageUrl = viewModel.resolveArtistCoverUrl(simArtist, "thumb"),
                                        isCircular = true,
                                        onClick = { viewModel.openRoute(DetailRoute.ArtistDetail(simArtist.id)) },
                                        modifier = Modifier.width(116.dp)
                                    )
                                }
                                items(
                                    items = externalSimilar,
                                    key = { "sim_ext_${it.provider}_${it.externalId}" }
                                ) { extArtist ->
                                    MediaCard(
                                        title = extArtist.name,
                                        subtitle = strings.onlineBadge,
                                        imageUrl = viewModel.resolveExternalCoverUrl(extArtist.imageUrl),
                                        isCircular = true,
                                        onClick = {
                                            val localId = extArtist.localArtistId
                                            if (!localId.isNullOrBlank()) {
                                                viewModel.openRoute(DetailRoute.ArtistDetail(localId))
                                            }
                                        },
                                        modifier = Modifier.width(116.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

// --- Playlist Detail ---

@Composable
fun PlaylistDetailScreen(
    playlistId: String,
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val detailState by viewModel.detailState.collectAsStateWithLifecycle()
    val playbackState by viewModel.playbackState.collectAsStateWithLifecycle()
    val pinnedIds by viewModel.pinnedTrackIds.collectAsStateWithLifecycle()

    LaunchedEffect(playlistId) {
        if (detailState.playlistId != playlistId || detailState.playlistDetail == null) {
            viewModel.loadPlaylistDetail(playlistId)
        }
    }

    val playlist = detailState.playlistDetail?.takeIf { it.id == playlistId }
    val currentTrackId = playbackState.currentTrack?.resolvedId
    var menuExpanded by remember { mutableStateOf(false) }
    var showEditDialog by remember { mutableStateOf(false) }
    var showDeleteDialog by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize()) {
        DetailTopBar(
            title = playlist?.name ?: strings.playlistLabel,
            topPadding = contentPadding,
            onBack = { viewModel.popBackStack() },
            actions = {
                if (playlist != null) {
                    Box {
                        IconButton(onClick = { menuExpanded = true }) {
                            Icon(
                                imageVector = Icons.Rounded.MoreVert,
                                contentDescription = strings.moreActions
                            )
                        }
                        DropdownMenu(
                            expanded = menuExpanded,
                            onDismissRequest = { menuExpanded = false }
                        ) {
                            DropdownMenuItem(
                                text = { Text(text = strings.editPlaylist) },
                                leadingIcon = { Icon(Icons.Rounded.Edit, contentDescription = null) },
                                onClick = {
                                    menuExpanded = false
                                    showEditDialog = true
                                }
                            )
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        text = strings.deletePlaylist,
                                        color = colorScheme.error
                                    )
                                },
                                leadingIcon = {
                                    Icon(
                                        Icons.Rounded.DeleteOutline,
                                        contentDescription = null,
                                        tint = colorScheme.error
                                    )
                                },
                                onClick = {
                                    menuExpanded = false
                                    showDeleteDialog = true
                                }
                            )
                        }
                    }
                }
            }
        )

        when {
            detailState.isLoadingPlaylist && playlist == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    LoadingState(message = strings.loading)
                }
            }
            detailState.playlistError != null && playlist == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    ErrorState(
                        message = detailState.playlistError.orEmpty(),
                        onRetry = { viewModel.loadPlaylistDetail(playlistId) }
                    )
                }
            }
            playlist != null -> {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentPadding = detailListPadding(contentPadding)
                ) {
                    item(key = "pl_hero") {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 24.dp, vertical = 12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            val coverTrack = playlist.tracks.firstOrNull()
                            val coverUrl = coverTrack?.let { viewModel.resolveTrackCoverUrl(it, "full") }
                            if (coverUrl != null) {
                                AlbumArtwork(
                                    imageUrl = coverUrl,
                                    title = playlist.name,
                                    cornerRadius = 16.dp,
                                    modifier = Modifier.width(180.dp)
                                )
                            } else {
                                Box(
                                    modifier = Modifier
                                        .size(160.dp)
                                        .clip(RoundedCornerShape(16.dp))
                                        .background(colorScheme.surfaceContainerHigh),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = Icons.AutoMirrored.Rounded.QueueMusic,
                                        contentDescription = null,
                                        tint = colorScheme.onSurfaceVariant,
                                        modifier = Modifier.size(56.dp)
                                    )
                                }
                            }
                            Spacer(modifier = Modifier.height(16.dp))
                            Text(
                                text = playlist.name,
                                style = MaterialTheme.typography.headlineMedium,
                                color = colorScheme.onBackground,
                                textAlign = TextAlign.Center
                            )
                            if (playlist.description.isNotBlank()) {
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = playlist.description,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colorScheme.onSurfaceVariant,
                                    textAlign = TextAlign.Center
                                )
                            }
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = strings.tracksCount(playlist.tracks.size),
                                style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                                color = colorScheme.onSurfaceVariant
                            )
                            Spacer(modifier = Modifier.height(16.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                Button(
                                    onClick = {
                                        viewModel.playTracks(playlist.tracks, 0, "playlist:${playlist.id}")
                                    },
                                    enabled = playlist.tracks.isNotEmpty(),
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp)
                                ) {
                                    Icon(Icons.Rounded.PlayArrow, contentDescription = null, modifier = Modifier.size(20.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(text = strings.playAll, maxLines = 1)
                                }
                                FilledTonalButton(
                                    onClick = {
                                        viewModel.playTracks(playlist.tracks.shuffled(), 0, "playlist:${playlist.id}")
                                    },
                                    enabled = playlist.tracks.isNotEmpty(),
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
                    }

                    if (playlist.tracks.isEmpty()) {
                        item(key = "pl_empty") {
                            EmptyState(
                                icon = Icons.Rounded.MusicNote,
                                title = strings.emptyPlaylistTitle,
                                subtitle = strings.emptyPlaylistSubtitle
                            )
                        }
                    } else {
                        itemsIndexed(
                            items = playlist.tracks,
                            key = { index, track -> "pl_t_${index}_${track.resolvedId}" }
                        ) { index, track ->
                            TrackListItem(
                                track = track,
                                imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                                isCurrent = track.resolvedId == currentTrackId,
                                isPlaying = playbackState.isPlaying,
                                isPinned = pinnedIds.contains(track.resolvedId),
                                onClick = {
                                    viewModel.playTracks(playlist.tracks, index, "playlist:${playlist.id}")
                                },
                                onMoreClick = { viewModel.openTrackActions(track) },
                                trailingContent = {
                                    PlaylistRowControls(
                                        canMoveUp = index > 0,
                                        canMoveDown = index < playlist.tracks.lastIndex,
                                        onMoveUp = { viewModel.movePlaylistTrack(playlist.id, index, index - 1) },
                                        onMoveDown = { viewModel.movePlaylistTrack(playlist.id, index, index + 1) },
                                        onRemove = { viewModel.removeTrackFromPlaylist(playlist.id, track.resolvedId) }
                                    )
                                }
                            )
                        }
                    }
                }
            }
        }
    }

    if (showEditDialog && playlist != null) {
        CreateEditPlaylistDialog(
            initialName = playlist.name,
            initialDescription = playlist.description,
            isEdit = true,
            onDismiss = { showEditDialog = false },
            onConfirm = { name, desc ->
                showEditDialog = false
                viewModel.renamePlaylist(playlist.id, name, desc)
            }
        )
    }

    if (showDeleteDialog && playlist != null) {
        ConfirmDialog(
            title = strings.deletePlaylistConfirmTitle,
            message = strings.deletePlaylistConfirmFor(playlist.name),
            confirmLabel = strings.delete,
            isDestructive = true,
            onDismiss = { showDeleteDialog = false },
            onConfirm = {
                showDeleteDialog = false
                viewModel.deletePlaylist(playlist.id)
            }
        )
    }
}

@Composable
private fun PlaylistRowControls(
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onRemove: () -> Unit
) {
    val strings = LocalStrings.current
    var expanded by remember { mutableStateOf(false) }

    Box {
        IconButton(onClick = { expanded = true }) {
            Icon(
                imageVector = Icons.Rounded.SwapVert,
                contentDescription = strings.edit,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(20.dp)
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false }
        ) {
            DropdownMenuItem(
                text = { Text(text = strings.moveUp) },
                enabled = canMoveUp,
                leadingIcon = { Icon(Icons.Rounded.ArrowUpward, contentDescription = null) },
                onClick = {
                    expanded = false
                    onMoveUp()
                }
            )
            DropdownMenuItem(
                text = { Text(text = strings.moveDown) },
                enabled = canMoveDown,
                leadingIcon = { Icon(Icons.Rounded.ArrowDownward, contentDescription = null) },
                onClick = {
                    expanded = false
                    onMoveDown()
                }
            )
            DropdownMenuItem(
                text = {
                    Text(
                        text = strings.removeFromPlaylist,
                        color = MaterialTheme.colorScheme.error
                    )
                },
                leadingIcon = {
                    Icon(
                        Icons.Rounded.DeleteOutline,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.error
                    )
                },
                onClick = {
                    expanded = false
                    onRemove()
                }
            )
        }
    }
}

// --- Mix Detail ---

@Composable
fun MixDetailScreen(
    mix: MixCardDto,
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val detailState by viewModel.detailState.collectAsStateWithLifecycle()
    val playbackState by viewModel.playbackState.collectAsStateWithLifecycle()
    val pinnedIds by viewModel.pinnedTrackIds.collectAsStateWithLifecycle()

    LaunchedEffect(mix.id) {
        if (detailState.activeMix?.id != mix.id) {
            viewModel.loadMixDetail(mix)
        }
    }

    val tracks: List<TrackDto> = if (detailState.activeMix?.id == mix.id && detailState.mixTracks.isNotEmpty()) {
        detailState.mixTracks
    } else {
        mix.tracks
    }
    val currentTrackId = playbackState.currentTrack?.resolvedId

    Column(modifier = Modifier.fillMaxSize()) {
        DetailTopBar(
            title = mix.title.ifBlank { strings.mixLabel },
            topPadding = contentPadding,
            onBack = { viewModel.popBackStack() }
        )

        if (detailState.isLoadingMix && tracks.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
                contentAlignment = Alignment.Center
            ) {
                LoadingState(message = strings.loading)
            }
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
                contentPadding = detailListPadding(contentPadding)
            ) {
                item(key = "mix_hero") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 24.dp, vertical = 12.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        AlbumArtwork(
                            imageUrl = viewModel.resolveMixCoverUrl(mix),
                            title = mix.title,
                            cornerRadius = 16.dp,
                            modifier = Modifier.width(200.dp)
                        )
                        Spacer(modifier = Modifier.height(16.dp))
                        Text(
                            text = mix.title,
                            style = MaterialTheme.typography.headlineMedium,
                            color = colorScheme.onBackground,
                            textAlign = TextAlign.Center
                        )
                        if (mix.subtitle.isNotBlank()) {
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = mix.subtitle,
                                style = MaterialTheme.typography.bodyMedium,
                                color = colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center
                            )
                        }
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = strings.tracksCount(tracks.size),
                            style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
                            color = colorScheme.onSurfaceVariant
                        )
                        Spacer(modifier = Modifier.height(16.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Button(
                                onClick = { viewModel.playTracks(tracks, 0, "mix:${mix.id}") },
                                enabled = tracks.isNotEmpty(),
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 48.dp)
                            ) {
                                Icon(Icons.Rounded.PlayArrow, contentDescription = null, modifier = Modifier.size(20.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(text = strings.playAll, maxLines = 1)
                            }
                            FilledTonalButton(
                                onClick = { viewModel.playTracks(tracks.shuffled(), 0, "mix:${mix.id}") },
                                enabled = tracks.isNotEmpty(),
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
                }

                if (tracks.isEmpty()) {
                    item(key = "mix_empty") {
                        EmptyState(
                            icon = Icons.Rounded.MusicNote,
                            title = strings.emptyMixTitle,
                            subtitle = strings.emptyMixSubtitle
                        )
                    }
                } else {
                    itemsIndexed(
                        items = tracks,
                        key = { index, track -> "mix_t_${index}_${track.resolvedId}" }
                    ) { index, track ->
                        TrackListItem(
                            track = track,
                            imageUrl = viewModel.resolveTrackCoverUrl(track, "thumb"),
                            isCurrent = track.resolvedId == currentTrackId,
                            isPlaying = playbackState.isPlaying,
                            isPinned = pinnedIds.contains(track.resolvedId),
                            onClick = { viewModel.playTracks(tracks, index, "mix:${mix.id}") },
                            onToggleLike = { viewModel.toggleLike(track) },
                            onMoreClick = { viewModel.openTrackActions(track) }
                        )
                    }
                }
            }
        }
    }
}

// --- Stats Screen ---

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StatsScreen(
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val statsState by viewModel.statsState.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) {
        if (statsState.stats == null && !statsState.isLoading) {
            viewModel.loadStats(statsState.range)
        }
    }

    val ranges = listOf(
        "7d" to strings.statsRange7d,
        "30d" to strings.statsRange30d,
        "all" to strings.statsRangeAll
    )

    Column(modifier = Modifier.fillMaxSize()) {
        DetailTopBar(
            title = strings.statsTitle,
            topPadding = contentPadding,
            onBack = { viewModel.popBackStack() }
        )

        SingleChoiceSegmentedButtonRow(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp)
        ) {
            ranges.forEachIndexed { index, (key, label) ->
                SegmentedButton(
                    selected = statsState.range == key,
                    onClick = { viewModel.setStatsRange(key) },
                    shape = SegmentedButtonDefaults.itemShape(index = index, count = ranges.size),
                    label = { Text(text = label, maxLines = 1) }
                )
            }
        }

        val stats = statsState.stats
        when {
            statsState.isLoading && stats == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    LoadingState(message = strings.loading)
                }
            }
            statsState.error != null && stats == null -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    ErrorState(
                        message = statsState.error.orEmpty(),
                        onRetry = { viewModel.loadStats(statsState.range) }
                    )
                }
            }
            stats == null || (stats.playCount == 0 && stats.topTracks.isEmpty() && stats.topArtists.isEmpty()) -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentAlignment = Alignment.Center
                ) {
                    EmptyState(
                        icon = Icons.Rounded.BarChart,
                        title = strings.emptyStatsTitle,
                        subtitle = strings.emptyStatsSubtitle
                    )
                }
            }
            else -> {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f),
                    contentPadding = detailListPadding(contentPadding)
                ) {
                    item(key = "stats_metrics") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            MetricTile(
                                label = strings.totalPlays,
                                value = stats.playCount.toString(),
                                modifier = Modifier.weight(1f)
                            )
                            MetricTile(
                                label = strings.totalListeningTime,
                                value = formatListeningDuration(stats.totalListenedSec, strings.isRussian),
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }

                    if (stats.topTracks.isNotEmpty()) {
                        item(key = "header_top_tracks_stats") {
                            SectionHeader(title = strings.topTracks)
                        }
                        itemsIndexed(
                            items = stats.topTracks,
                            key = { _, item -> "st_t_${item.id}" }
                        ) { index, item ->
                            TopTrackStatRow(
                                rank = index + 1,
                                stat = item,
                                coverUrl = if (!item.coverHash.isNullOrBlank()) {
                                    runCatching { viewModel.app.apiClient.coverUrl(item.id, "thumb") }.getOrNull()
                                } else {
                                    null
                                },
                                onClick = {
                                    val dto = TrackDto(
                                        id = item.id,
                                        title = item.title,
                                        artistName = item.artistName,
                                        coverHash = item.coverHash
                                    )
                                    viewModel.playTracks(listOf(dto), 0, "stats")
                                }
                            )
                        }
                    }

                    if (stats.topArtists.isNotEmpty()) {
                        item(key = "header_top_artists_stats") {
                            SectionHeader(title = strings.topArtistsStats)
                        }
                        itemsIndexed(
                            items = stats.topArtists,
                            key = { _, item -> "st_a_${item.id}" }
                        ) { index, item ->
                            TopArtistStatRow(
                                rank = index + 1,
                                stat = item,
                                onClick = { viewModel.openRoute(DetailRoute.ArtistDetail(item.id)) }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MetricTile(
    label: String,
    value: String,
    modifier: Modifier = Modifier
) {
    val colorScheme = MaterialTheme.colorScheme
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        color = colorScheme.surfaceContainerHigh
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                color = colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = value,
                style = MaterialTheme.typography.headlineMedium.merge(TabularTextStyle),
                color = colorScheme.onSurface,
                fontWeight = FontWeight.Bold,
                maxLines = 1
            )
        }
    }
}

@Composable
private fun TopTrackStatRow(
    rank: Int,
    stat: TopTrackStatDto,
    coverUrl: String?,
    onClick: () -> Unit
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = rank.toString(),
            style = MaterialTheme.typography.titleSmall.merge(TabularTextStyle),
            color = colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = Modifier.width(28.dp)
        )
        Spacer(modifier = Modifier.width(8.dp))
        TrackArtwork(
            imageUrl = coverUrl,
            title = stat.title,
            size = 44.dp,
            cornerRadius = 8.dp
        )
        Spacer(modifier = Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = stat.title,
                style = MaterialTheme.typography.bodyLarge,
                color = colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = stat.artistName.ifBlank { strings.unknownArtist },
                style = MaterialTheme.typography.bodySmall,
                color = colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = strings.playsCount(stat.playCount),
            style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
            color = colorScheme.onSurfaceVariant,
            maxLines = 1
        )
    }
}

@Composable
private fun TopArtistStatRow(
    rank: Int,
    stat: TopArtistStatDto,
    onClick: () -> Unit
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 60.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = rank.toString(),
            style = MaterialTheme.typography.titleSmall.merge(TabularTextStyle),
            color = colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = Modifier.width(28.dp)
        )
        Spacer(modifier = Modifier.width(8.dp))
        Box(
            modifier = Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(colorScheme.primaryContainer),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = stat.name.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "?",
                style = MaterialTheme.typography.titleMedium,
                color = colorScheme.onPrimaryContainer
            )
        }
        Spacer(modifier = Modifier.width(12.dp))
        Text(
            text = stat.name,
            style = MaterialTheme.typography.bodyLarge,
            color = colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = strings.playsCount(stat.playCount),
            style = MaterialTheme.typography.bodySmall.merge(TabularTextStyle),
            color = colorScheme.onSurfaceVariant,
            maxLines = 1
        )
    }
}

private fun formatListeningDuration(seconds: Double, isRussian: Boolean): String {
    if (!seconds.isFinite() || seconds <= 0.0) {
        return if (isRussian) "0 мин" else "0 min"
    }
    val totalMinutes = (seconds / 60.0).toLong()
    val hours = totalMinutes / 60L
    val mins = totalMinutes % 60L
    return when {
        hours > 0L && isRussian -> "${hours} ч ${mins} мин"
        hours > 0L -> "${hours}h ${mins}m"
        isRussian -> "${totalMinutes.coerceAtLeast(1L)} мин"
        else -> "${totalMinutes.coerceAtLeast(1L)} min"
    }
}
