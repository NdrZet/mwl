package com.mwl.music.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.displayCutoutPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.QueueMusic
import androidx.compose.material.icons.rounded.Bedtime
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Lyrics
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.OpenInFull
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Radio
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Repeat
import androidx.compose.material.icons.rounded.RepeatOne
import androidx.compose.material.icons.rounded.Shuffle
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SkipPrevious
import androidx.compose.material.icons.rounded.Translate
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mwl.music.data.AudioFormatters
import com.mwl.music.data.LrcParser
import com.mwl.music.data.TrackDto
import com.mwl.music.player.PlaybackUiState
import com.mwl.music.player.RepeatMode
import com.mwl.music.player.SleepTimerMode
import com.mwl.music.ui.components.AlbumArtwork
import com.mwl.music.ui.components.BadgeChip
import com.mwl.music.ui.components.TrackArtwork
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.i18n.MwlStrings
import com.mwl.music.ui.theme.TabularTextStyle
import com.mwl.music.ui.viewmodel.DetailRoute
import com.mwl.music.ui.viewmodel.LyricsUiState
import com.mwl.music.ui.viewmodel.MainViewModel
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.abs

private val PlayerTextPrimary = Color(0xFFF5F7FA)
private val PlayerTextSecondary = Color(0xFFB8C2D1)
private val PlayerSurfaceSubtle = Color(0x24FFFFFF)
private val PlayerErrorBg = Color(0xB84C1414)
private val PlayerErrorContent = Color(0xFFFECACA)
private val PlayerFallbackAccent = Color(0xFF1ED760)
private const val LYRICS_AUTO_SCROLL_PAUSE_MS = 4_000L

private fun formatSourceContext(
    sourceContext: String?,
    track: TrackDto,
    strings: MwlStrings
): String? {
    val ctx = sourceContext?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return when {
        ctx == "quick_picks" -> strings.quickPicks
        ctx == "recently_played" -> strings.recentlyPlayed
        ctx == "recommended" -> strings.recommendedTracks
        ctx == "because_you_listened" -> strings.becauseYouListenedTo
        ctx == "trending" -> strings.trendingTitle
        ctx == "library_liked" -> strings.libraryTabLiked
        ctx == "downloads" -> strings.libraryTabDownloads
        ctx == "search" -> strings.navSearch
        ctx == "radio" -> strings.radio
        ctx == "stats" -> strings.statsTitle
        ctx.startsWith("album:") -> track.albumTitle.ifBlank { strings.albumLabel }
        ctx.startsWith("artist:") -> track.artistName.ifBlank { strings.artistLabel }
        ctx.startsWith("playlist:") -> strings.playlistLabel
        ctx.startsWith("mix:") -> strings.mixLabel
        else -> null
    }
}

@Composable
fun NowPlayingSheet(
    visible: Boolean,
    viewModel: MainViewModel,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    val playbackState by viewModel.playbackState.collectAsState()
    val lyricsState by viewModel.lyricsState.collectAsState()
    val pinnedIds by viewModel.pinnedTrackIds.collectAsState()
    val track = playbackState.currentTrack

    BackHandler(enabled = visible && track != null) {
        onDismiss()
    }

    AnimatedVisibility(
        visible = visible && track != null,
        enter = slideInVertically(
            initialOffsetY = { fullHeight -> fullHeight },
            animationSpec = tween(durationMillis = 320)
        ) + fadeIn(animationSpec = tween(durationMillis = 220)),
        exit = slideOutVertically(
            targetOffsetY = { fullHeight -> fullHeight },
            animationSpec = tween(durationMillis = 260)
        ) + fadeOut(animationSpec = tween(durationMillis = 180)),
        modifier = modifier.fillMaxSize()
    ) {
        val currentTrack = track ?: return@AnimatedVisibility
        NowPlayingSheetContent(
            track = currentTrack,
            playbackState = playbackState,
            lyricsState = lyricsState,
            isPinned = pinnedIds.contains(currentTrack.resolvedId),
            viewModel = viewModel,
            onDismiss = onDismiss
        )
    }
}

@Composable
private fun NowPlayingSheetContent(
    track: TrackDto,
    playbackState: PlaybackUiState,
    lyricsState: LyricsUiState,
    isPinned: Boolean,
    viewModel: MainViewModel,
    onDismiss: () -> Unit
) {
    val strings = LocalStrings.current
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val latestOnDismiss by rememberUpdatedState(onDismiss)

    val coverUrl = remember(track.resolvedId, track.coverHash, track.coverUrl) {
        viewModel.app.apiClient.resolveCoverUrl(track, size = "full")
    }

    // Ensure crisp accent contrast on the dark-scrimmed player regardless of app theme.
    val themePrimary = MaterialTheme.colorScheme.primary
    val accentColor = remember(themePrimary) {
        if (themePrimary.luminance() >= 0.35f) themePrimary else PlayerFallbackAccent
    }

    var backdropColors by remember { mutableStateOf(viewModel.app.coverPaletteExtractor.defaultColors) }
    LaunchedEffect(track.resolvedId, coverUrl) {
        backdropColors = viewModel.app.coverPaletteExtractor.extractFromUrl(
            key = coverUrl ?: track.resolvedId,
            imageUrl = coverUrl
        )
    }

    val animatedPrimary by animateColorAsState(
        targetValue = Color(backdropColors.primary),
        animationSpec = tween(durationMillis = 520),
        label = "nowPlayingPrimaryBackdrop"
    )
    val animatedSecondary by animateColorAsState(
        targetValue = Color(backdropColors.secondary),
        animationSpec = tween(durationMillis = 520),
        label = "nowPlayingSecondaryBackdrop"
    )

    val dismissThresholdPx = remember(density) { with(density) { 120.dp.toPx() } }
    val dragOffsetY = remember { Animatable(0f) }
    LaunchedEffect(track.resolvedId) {
        if (dragOffsetY.value != 0f) {
            dragOffsetY.snapTo(0f)
        }
    }

    var showFullScreenLyrics by rememberSaveable { mutableStateOf(false) }
    val settings by viewModel.settings.collectAsState()

    // Innermost BackHandler exits full-screen lyrics back to Now Playing first.
    BackHandler(enabled = showFullScreenLyrics) {
        showFullScreenLyrics = false
    }

    val openAlbumAction: (() -> Unit)? = if (!track.isExternal && track.albumId.isNotBlank()) {
        {
            showFullScreenLyrics = false
            viewModel.openRoute(DetailRoute.AlbumDetail(track.albumId))
            onDismiss()
        }
    } else {
        null
    }

    val openArtistAction: (() -> Unit)? = if (!track.isExternal && track.artistId.isNotBlank()) {
        {
            showFullScreenLyrics = false
            viewModel.openRoute(DetailRoute.ArtistDetail(track.artistId))
            onDismiss()
        }
    } else {
        null
    }

    val startRadioAction: () -> Unit = {
        viewModel.startRadio(
            trackId = track.resolvedId.takeIf { it.isNotBlank() },
            artistId = track.artistId.takeIf { it.isNotBlank() }
        )
    }

    val swallowInteraction = remember { MutableInteractionSource() }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .graphicsLayer { translationY = if (showFullScreenLyrics) 0f else dragOffsetY.value }
            .background(
                brush = Brush.verticalGradient(
                    colors = listOf(animatedPrimary, animatedSecondary, Color(0xFF0A0C10))
                )
            )
            .background(
                brush = Brush.verticalGradient(
                    colors = listOf(
                        Color(if (showFullScreenLyrics) 0x70000000 else 0x52000000),
                        Color(if (showFullScreenLyrics) 0x94000000 else 0x78000000),
                        Color(if (showFullScreenLyrics) 0xDC06080C else 0xCC06080C)
                    )
                )
            )
            .clickable(
                interactionSource = swallowInteraction,
                indication = null,
                onClick = {}
            )
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .displayCutoutPadding()
        ) {
            val isWide = maxWidth >= 600.dp

            AnimatedVisibility(
                visible = !showFullScreenLyrics,
                enter = fadeIn(animationSpec = tween(durationMillis = 200)),
                exit = fadeOut(animationSpec = tween(durationMillis = 160)),
                modifier = Modifier.fillMaxSize()
            ) {
                Column(modifier = Modifier.fillMaxSize()) {
                    NowPlayingHeader(
                        contextSubtitle = formatSourceContext(playbackState.sourceContext, track, strings),
                        showLyricsActive = showFullScreenLyrics,
                        showLyricsToggle = true,
                        onCollapse = onDismiss,
                        onToggleLyrics = { showFullScreenLyrics = true },
                        onOpenQueue = { viewModel.showQueueSheet(true) },
                        onOpenMore = { viewModel.openTrackActions(track) },
                        modifier = Modifier.pointerInput(Unit) {
                            detectVerticalDragGestures(
                                onDragEnd = {
                                    if (dragOffsetY.value >= dismissThresholdPx) {
                                        latestOnDismiss()
                                    } else {
                                        scope.launch {
                                            dragOffsetY.animateTo(
                                                targetValue = 0f,
                                                animationSpec = spring(stiffness = Spring.StiffnessMedium)
                                            )
                                        }
                                    }
                                },
                                onDragCancel = {
                                    scope.launch {
                                        dragOffsetY.animateTo(0f, spring(stiffness = Spring.StiffnessMedium))
                                    }
                                },
                                onVerticalDrag = { change, dragAmount ->
                                    val next = (dragOffsetY.value + dragAmount).coerceAtLeast(0f)
                                    if (next > 0f || dragAmount > 0f) {
                                        change.consume()
                                        scope.launch { dragOffsetY.snapTo(next) }
                                    }
                                }
                            )
                        }
                    )

                    val errorMsg = playbackState.errorMessage
                    if (!errorMsg.isNullOrBlank()) {
                        PlayerErrorBanner(
                            message = errorMsg,
                            onDismiss = { viewModel.app.playbackManager.clearError() },
                            modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
                        )
                    }

                    if (isWide) {
                        WideNowPlayingBody(
                            track = track,
                            coverUrl = coverUrl,
                            playbackState = playbackState,
                            lyricsState = lyricsState,
                            isPinned = isPinned,
                            accentColor = accentColor,
                            onToggleLike = { viewModel.toggleLike(track) },
                            onOpenAlbum = openAlbumAction,
                            onOpenArtist = openArtistAction,
                            onSeekTo = { viewModel.app.playbackManager.seekTo(it) },
                            onToggleShuffle = { viewModel.app.playbackManager.toggleShuffle() },
                            onPrevious = { viewModel.app.playbackManager.seekToPrevious() },
                            onTogglePlayPause = { viewModel.app.playbackManager.togglePlayPause() },
                            onNext = { viewModel.app.playbackManager.seekToNext() },
                            onCycleRepeat = { viewModel.app.playbackManager.cycleRepeatMode() },
                            onOpenSleepTimer = { viewModel.showSleepTimerSheet(true) },
                            onOpenQueue = { viewModel.showQueueSheet(true) },
                            onStartRadio = startRadioAction,
                            onExpandLyrics = { showFullScreenLyrics = true },
                            onRetryLyrics = { viewModel.loadLyricsForTrack(track, forceRefresh = true) },
                            onToggleTranslate = { viewModel.toggleTranslateLyrics() },
                            onToggleRomanize = { viewModel.toggleRomanizeLyrics() },
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth()
                        )
                    } else {
                        CompactNowPlayingBody(
                            track = track,
                            coverUrl = coverUrl,
                            playbackState = playbackState,
                            isPinned = isPinned,
                            accentColor = accentColor,
                            onToggleLike = { viewModel.toggleLike(track) },
                            onOpenAlbum = openAlbumAction,
                            onOpenArtist = openArtistAction,
                            onSeekTo = { viewModel.app.playbackManager.seekTo(it) },
                            onToggleShuffle = { viewModel.app.playbackManager.toggleShuffle() },
                            onPrevious = { viewModel.app.playbackManager.seekToPrevious() },
                            onTogglePlayPause = { viewModel.app.playbackManager.togglePlayPause() },
                            onNext = { viewModel.app.playbackManager.seekToNext() },
                            onCycleRepeat = { viewModel.app.playbackManager.cycleRepeatMode() },
                            onOpenSleepTimer = { viewModel.showSleepTimerSheet(true) },
                            onOpenFullScreenLyrics = { showFullScreenLyrics = true },
                            onOpenQueue = { viewModel.showQueueSheet(true) },
                            onStartRadio = startRadioAction,
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth()
                        )
                    }
                }
            }

            AnimatedVisibility(
                visible = showFullScreenLyrics,
                enter = fadeIn(animationSpec = tween(durationMillis = 240)) +
                    slideInVertically(
                        initialOffsetY = { it / 10 },
                        animationSpec = tween(durationMillis = 280)
                    ),
                exit = fadeOut(animationSpec = tween(durationMillis = 190)) +
                    slideOutVertically(
                        targetOffsetY = { it / 10 },
                        animationSpec = tween(durationMillis = 220)
                    ),
                modifier = Modifier.fillMaxSize()
            ) {
                FullScreenLyricsOverlay(
                    track = track,
                    coverUrl = coverUrl,
                    playbackState = playbackState,
                    lyricsState = lyricsState,
                    translateTargetLang = settings.translateTargetLang,
                    isWide = isWide,
                    accentColor = accentColor,
                    onClose = { showFullScreenLyrics = false },
                    onSeekTo = { viewModel.app.playbackManager.seekTo(it) },
                    onPrevious = { viewModel.app.playbackManager.seekToPrevious() },
                    onTogglePlayPause = { viewModel.app.playbackManager.togglePlayPause() },
                    onNext = { viewModel.app.playbackManager.seekToNext() },
                    onRetryLyrics = { viewModel.loadLyricsForTrack(track, forceRefresh = true) },
                    onToggleTranslate = { viewModel.toggleTranslateLyrics() },
                    onToggleRomanize = { viewModel.toggleRomanizeLyrics() },
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
    }
}

@Composable
private fun NowPlayingHeader(
    contextSubtitle: String?,
    showLyricsActive: Boolean,
    showLyricsToggle: Boolean,
    onCollapse: () -> Unit,
    onToggleLyrics: () -> Unit,
    onOpenQueue: () -> Unit,
    onOpenMore: () -> Unit,
    modifier: Modifier = Modifier
) {
    val strings = LocalStrings.current

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(top = 6.dp, bottom = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Box(
            modifier = Modifier
                .width(38.dp)
                .height(4.dp)
                .clip(RoundedCornerShape(2.dp))
                .background(PlayerTextSecondary.copy(alpha = 0.45f))
        )
        Spacer(modifier = Modifier.height(4.dp))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(
                onClick = onCollapse,
                modifier = Modifier.size(48.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.KeyboardArrowDown,
                    contentDescription = strings.collapsePlayer,
                    tint = PlayerTextPrimary,
                    modifier = Modifier.size(30.dp)
                )
            }

            Column(
                modifier = Modifier.weight(1f),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text(
                    text = strings.nowPlaying.uppercase(),
                    style = MaterialTheme.typography.labelSmall.copy(
                        letterSpacing = 1.1.sp,
                        fontWeight = FontWeight.SemiBold
                    ),
                    color = PlayerTextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (!contextSubtitle.isNullOrBlank()) {
                    Text(
                        text = contextSubtitle,
                        style = MaterialTheme.typography.labelMedium,
                        color = PlayerTextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }

            if (showLyricsToggle) {
                IconButton(
                    onClick = onToggleLyrics,
                    modifier = Modifier.size(48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Lyrics,
                        contentDescription = strings.lyrics,
                        tint = if (showLyricsActive) PlayerTextPrimary else PlayerTextSecondary,
                        modifier = Modifier.size(22.dp)
                    )
                }
            }

            IconButton(
                onClick = onOpenQueue,
                modifier = Modifier.size(48.dp)
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.QueueMusic,
                    contentDescription = strings.queue,
                    tint = PlayerTextSecondary,
                    modifier = Modifier.size(24.dp)
                )
            }

            IconButton(
                onClick = onOpenMore,
                modifier = Modifier.size(48.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.MoreVert,
                    contentDescription = strings.moreActions,
                    tint = PlayerTextPrimary,
                    modifier = Modifier.size(24.dp)
                )
            }
        }
    }
}

@Composable
private fun CompactNowPlayingBody(
    track: TrackDto,
    coverUrl: String?,
    playbackState: PlaybackUiState,
    isPinned: Boolean,
    accentColor: Color,
    onToggleLike: () -> Unit,
    onOpenAlbum: (() -> Unit)?,
    onOpenArtist: (() -> Unit)?,
    onSeekTo: (Long) -> Unit,
    onToggleShuffle: () -> Unit,
    onPrevious: () -> Unit,
    onTogglePlayPause: () -> Unit,
    onNext: () -> Unit,
    onCycleRepeat: () -> Unit,
    onOpenSleepTimer: () -> Unit,
    onOpenFullScreenLyrics: () -> Unit,
    onOpenQueue: () -> Unit,
    onStartRadio: () -> Unit,
    modifier: Modifier = Modifier
) {
    Column(
        modifier = modifier
            .padding(horizontal = 24.dp)
            .padding(bottom = 12.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        BoxWithConstraints(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(vertical = 12.dp),
            contentAlignment = Alignment.Center
        ) {
            val artworkSize = minOf(maxWidth, maxHeight).coerceIn(140.dp, 380.dp)
            AlbumArtwork(
                imageUrl = coverUrl,
                title = track.title,
                cornerRadius = 18.dp,
                modifier = Modifier
                    .size(artworkSize)
                    .shadow(
                        elevation = 24.dp,
                        shape = RoundedCornerShape(18.dp),
                        ambientColor = Color.Black.copy(alpha = 0.6f),
                        spotColor = Color.Black.copy(alpha = 0.6f)
                    )
            )
        }

        Spacer(modifier = Modifier.height(10.dp))
        TrackMetadataSection(
            track = track,
            isPinned = isPinned,
            accentColor = accentColor,
            onToggleLike = onToggleLike,
            onOpenAlbum = onOpenAlbum,
            onOpenArtist = onOpenArtist
        )

        Spacer(modifier = Modifier.height(12.dp))
        SeekBarSection(
            track = track,
            playbackState = playbackState,
            accentColor = accentColor,
            onSeekTo = onSeekTo
        )

        Spacer(modifier = Modifier.height(8.dp))
        TransportControlsRow(
            playbackState = playbackState,
            accentColor = accentColor,
            onToggleShuffle = onToggleShuffle,
            onPrevious = onPrevious,
            onTogglePlayPause = onTogglePlayPause,
            onNext = onNext,
            onCycleRepeat = onCycleRepeat
        )

        Spacer(modifier = Modifier.height(10.dp))
        BottomUtilityBar(
            sleepTimerMode = playbackState.sleepTimerMode,
            sleepTimerRemainingMs = playbackState.sleepTimerRemainingMs,
            showLyricsActive = false,
            showLyricsButton = true,
            accentColor = accentColor,
            onOpenSleepTimer = onOpenSleepTimer,
            onToggleLyrics = onOpenFullScreenLyrics,
            onOpenQueue = onOpenQueue,
            onStartRadio = onStartRadio
        )
    }
}

@Composable
private fun WideNowPlayingBody(
    track: TrackDto,
    coverUrl: String?,
    playbackState: PlaybackUiState,
    lyricsState: LyricsUiState,
    isPinned: Boolean,
    accentColor: Color,
    onToggleLike: () -> Unit,
    onOpenAlbum: (() -> Unit)?,
    onOpenArtist: (() -> Unit)?,
    onSeekTo: (Long) -> Unit,
    onToggleShuffle: () -> Unit,
    onPrevious: () -> Unit,
    onTogglePlayPause: () -> Unit,
    onNext: () -> Unit,
    onCycleRepeat: () -> Unit,
    onOpenSleepTimer: () -> Unit,
    onOpenQueue: () -> Unit,
    onStartRadio: () -> Unit,
    onExpandLyrics: () -> Unit,
    onRetryLyrics: () -> Unit,
    onToggleTranslate: () -> Unit,
    onToggleRomanize: () -> Unit,
    modifier: Modifier = Modifier
) {
    BoxWithConstraints(
        modifier = modifier
            .padding(horizontal = 24.dp)
            .padding(bottom = 12.dp)
    ) {
        val compactHeight = maxHeight < 460.dp
        val maxArtworkSize = minOf(maxWidth * 0.38f, maxHeight - 290.dp).coerceIn(160.dp, 320.dp)

        Row(
            modifier = Modifier.fillMaxSize(),
            horizontalArrangement = Arrangement.spacedBy(28.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center
            ) {
                if (compactHeight) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        AlbumArtwork(
                            imageUrl = coverUrl,
                            title = track.title,
                            cornerRadius = 10.dp,
                            modifier = Modifier
                                .size(68.dp)
                                .shadow(
                                    elevation = 12.dp,
                                    shape = RoundedCornerShape(10.dp),
                                    ambientColor = Color.Black.copy(alpha = 0.5f),
                                    spotColor = Color.Black.copy(alpha = 0.5f)
                                )
                        )
                        Spacer(modifier = Modifier.width(12.dp))
                        Box(modifier = Modifier.weight(1f)) {
                            TrackMetadataSection(
                                track = track,
                                isPinned = isPinned,
                                accentColor = accentColor,
                                onToggleLike = onToggleLike,
                                onOpenAlbum = onOpenAlbum,
                                onOpenArtist = onOpenArtist
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                } else {
                    AlbumArtwork(
                        imageUrl = coverUrl,
                        title = track.title,
                        cornerRadius = 16.dp,
                        modifier = Modifier
                            .size(maxArtworkSize)
                            .shadow(
                                elevation = 20.dp,
                                shape = RoundedCornerShape(16.dp),
                                ambientColor = Color.Black.copy(alpha = 0.55f),
                                spotColor = Color.Black.copy(alpha = 0.55f)
                            )
                    )
                    Spacer(modifier = Modifier.height(18.dp))
                    TrackMetadataSection(
                        track = track,
                        isPinned = isPinned,
                        accentColor = accentColor,
                        onToggleLike = onToggleLike,
                        onOpenAlbum = onOpenAlbum,
                        onOpenArtist = onOpenArtist
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                }
                SeekBarSection(
                    track = track,
                    playbackState = playbackState,
                    accentColor = accentColor,
                    onSeekTo = onSeekTo
                )
                Spacer(modifier = Modifier.height(if (compactHeight) 2.dp else 8.dp))
                TransportControlsRow(
                    playbackState = playbackState,
                    accentColor = accentColor,
                    isCompact = compactHeight,
                    onToggleShuffle = onToggleShuffle,
                    onPrevious = onPrevious,
                    onTogglePlayPause = onTogglePlayPause,
                    onNext = onNext,
                    onCycleRepeat = onCycleRepeat
                )
                Spacer(modifier = Modifier.height(if (compactHeight) 2.dp else 6.dp))
                BottomUtilityBar(
                    sleepTimerMode = playbackState.sleepTimerMode,
                    sleepTimerRemainingMs = playbackState.sleepTimerRemainingMs,
                    showLyricsActive = true,
                    showLyricsButton = false,
                    accentColor = accentColor,
                    onOpenSleepTimer = onOpenSleepTimer,
                    onToggleLyrics = {},
                    onOpenQueue = onOpenQueue,
                    onStartRadio = onStartRadio
                )
            }

            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(18.dp))
                    .background(Color(0x28000000))
                    .padding(horizontal = 16.dp, vertical = 10.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = LocalStrings.current.lyrics,
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = PlayerTextSecondary
                    )
                    IconButton(
                        onClick = onExpandLyrics,
                        modifier = Modifier.size(48.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.OpenInFull,
                            contentDescription = LocalStrings.current.expandLyrics,
                            tint = PlayerTextSecondary,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }
                LyricsView(
                    lyricsState = lyricsState,
                    positionMs = playbackState.positionMs,
                    accentColor = accentColor,
                    isFullScreen = false,
                    onSeekTo = onSeekTo,
                    onRetry = onRetryLyrics,
                    onToggleTranslate = onToggleTranslate,
                    onToggleRomanize = onToggleRomanize,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                )
            }
        }
    }
}

@Composable
private fun TrackMetadataSection(
    track: TrackDto,
    isPinned: Boolean,
    accentColor: Color,
    onToggleLike: () -> Unit,
    onOpenAlbum: (() -> Unit)?,
    onOpenArtist: (() -> Unit)?
) {
    val strings = LocalStrings.current
    val title = track.title.ifBlank { strings.untitledTrack }
    val artist = track.artistName.ifBlank { strings.unknownArtist }
    val album = track.albumTitle.takeIf { it.isNotBlank() }
    val qualityBadge = AudioFormatters.formatQualityBadge(track)
    val isLossless = AudioFormatters.isLossless(track)

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold),
                    color = PlayerTextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(modifier = Modifier.height(2.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = artist,
                        style = MaterialTheme.typography.bodyLarge,
                        color = PlayerTextSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .weight(1f, fill = false)
                            .then(
                                if (onOpenArtist != null) {
                                    Modifier.clickable(onClick = onOpenArtist)
                                } else {
                                    Modifier
                                }
                            )
                    )
                    if (album != null) {
                        Text(
                            text = " · ",
                            style = MaterialTheme.typography.bodyLarge,
                            color = PlayerTextSecondary.copy(alpha = 0.7f)
                        )
                        Text(
                            text = album,
                            style = MaterialTheme.typography.bodyLarge,
                            color = PlayerTextSecondary.copy(alpha = 0.85f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .weight(1f, fill = false)
                                .then(
                                    if (onOpenAlbum != null) {
                                        Modifier.clickable(onClick = onOpenAlbum)
                                    } else {
                                        Modifier
                                    }
                                )
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.width(8.dp))
            IconButton(
                onClick = onToggleLike,
                modifier = Modifier.size(48.dp)
            ) {
                Icon(
                    imageVector = if (track.isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                    contentDescription = if (track.isLiked) strings.unlike else strings.like,
                    tint = if (track.isLiked) accentColor else PlayerTextPrimary,
                    modifier = Modifier.size(26.dp)
                )
            }
        }

        if (isPinned || qualityBadge != null) {
            Spacer(modifier = Modifier.height(6.dp))
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (isPinned) {
                    BadgeChip(
                        text = strings.offlineBadge,
                        backgroundColor = Color(0x991A3826),
                        contentColor = Color(0xFF86EFAC)
                    )
                }
                if (qualityBadge != null) {
                    BadgeChip(
                        text = qualityBadge,
                        backgroundColor = if (isLossless) Color(0x990C354A) else PlayerSurfaceSubtle,
                        contentColor = if (isLossless) Color(0xFF7DD3FC) else PlayerTextSecondary
                    )
                }
            }
        }
    }
}

@Composable
private fun SeekBarSection(
    track: TrackDto,
    playbackState: PlaybackUiState,
    accentColor: Color,
    onSeekTo: (Long) -> Unit
) {
    val strings = LocalStrings.current
    val effectiveDurationMs = playbackState.durationMs.takeIf { it > 0L }
        ?: (track.durationSec * 1000.0).toLong().coerceAtLeast(0L)

    var isDragging by remember(track.resolvedId) { mutableStateOf(false) }
    var dragValueMs by remember(track.resolvedId) { mutableLongStateOf(0L) }

    val displayedPositionMs = if (isDragging) {
        dragValueMs
    } else {
        playbackState.positionMs.coerceIn(0L, effectiveDurationMs.coerceAtLeast(0L))
    }

    val sliderFraction = if (effectiveDurationMs > 0L) {
        (displayedPositionMs.toFloat() / effectiveDurationMs.toFloat()).coerceIn(0f, 1f)
    } else {
        0f
    }

    Column(modifier = Modifier.fillMaxWidth()) {
        Slider(
            value = sliderFraction,
            onValueChange = { fraction ->
                if (effectiveDurationMs > 0L) {
                    isDragging = true
                    dragValueMs = (fraction * effectiveDurationMs).toLong()
                        .coerceIn(0L, effectiveDurationMs)
                }
            },
            onValueChangeFinished = {
                if (isDragging) {
                    val commitPosition = dragValueMs
                    isDragging = false
                    onSeekTo(commitPosition)
                }
            },
            enabled = effectiveDurationMs > 0L,
            colors = SliderDefaults.colors(
                thumbColor = PlayerTextPrimary,
                activeTrackColor = PlayerTextPrimary,
                inactiveTrackColor = PlayerTextSecondary.copy(alpha = 0.28f),
                disabledThumbColor = PlayerTextSecondary.copy(alpha = 0.4f),
                disabledActiveTrackColor = accentColor.copy(alpha = 0.35f),
                disabledInactiveTrackColor = PlayerTextSecondary.copy(alpha = 0.2f)
            ),
            modifier = Modifier
                .fillMaxWidth()
                .semantics { contentDescription = strings.seekSlider }
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 2.dp),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = AudioFormatters.formatDurationMs(displayedPositionMs),
                style = MaterialTheme.typography.labelSmall.merge(TabularTextStyle),
                color = PlayerTextSecondary
            )
            Text(
                text = AudioFormatters.formatDurationMs(effectiveDurationMs),
                style = MaterialTheme.typography.labelSmall.merge(TabularTextStyle),
                color = PlayerTextSecondary
            )
        }
    }
}

@Composable
private fun TransportControlsRow(
    playbackState: PlaybackUiState,
    accentColor: Color,
    isCompact: Boolean = false,
    onToggleShuffle: () -> Unit,
    onPrevious: () -> Unit,
    onTogglePlayPause: () -> Unit,
    onNext: () -> Unit,
    onCycleRepeat: () -> Unit
) {
    val strings = LocalStrings.current
    val repeatIcon = when (playbackState.repeatMode) {
        RepeatMode.ONE -> Icons.Rounded.RepeatOne
        RepeatMode.OFF, RepeatMode.ALL -> Icons.Rounded.Repeat
    }
    val repeatContentDescription = when (playbackState.repeatMode) {
        RepeatMode.OFF -> strings.repeatOff
        RepeatMode.ALL -> strings.repeatAll
        RepeatMode.ONE -> strings.repeatOne
    }
    val skipButtonSize = if (isCompact) 48.dp else 56.dp
    val skipIconSize = if (isCompact) 32.dp else 38.dp
    val playButtonSize = if (isCompact) 56.dp else 68.dp
    val playIconSize = if (isCompact) 32.dp else 38.dp

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        IconButton(
            onClick = onToggleShuffle,
            modifier = Modifier.size(48.dp)
        ) {
            Icon(
                imageVector = Icons.Rounded.Shuffle,
                contentDescription = if (playbackState.shuffleEnabled) strings.shuffleOn else strings.shuffleOff,
                tint = if (playbackState.shuffleEnabled) accentColor else PlayerTextSecondary,
                modifier = Modifier.size(24.dp)
            )
        }

        IconButton(
            onClick = onPrevious,
            modifier = Modifier.size(skipButtonSize)
        ) {
            Icon(
                imageVector = Icons.Rounded.SkipPrevious,
                contentDescription = strings.previousTrack,
                tint = PlayerTextPrimary,
                modifier = Modifier.size(skipIconSize)
            )
        }

        Surface(
            onClick = onTogglePlayPause,
            shape = CircleShape,
            color = PlayerTextPrimary,
            contentColor = Color(0xFF0D0F14),
            modifier = Modifier.size(playButtonSize)
        ) {
            Box(contentAlignment = Alignment.Center) {
                if (playbackState.isBuffering) {
                    CircularProgressIndicator(
                        modifier = Modifier
                            .size(if (isCompact) 24.dp else 28.dp)
                            .semantics { contentDescription = strings.buffering },
                        color = Color(0xFF0D0F14),
                        strokeWidth = 3.dp
                    )
                } else {
                    Icon(
                        imageVector = if (playbackState.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                        contentDescription = if (playbackState.isPlaying) strings.pause else strings.play,
                        tint = Color(0xFF0D0F14),
                        modifier = Modifier.size(playIconSize)
                    )
                }
            }
        }

        IconButton(
            onClick = onNext,
            modifier = Modifier.size(skipButtonSize)
        ) {
            Icon(
                imageVector = Icons.Rounded.SkipNext,
                contentDescription = strings.nextTrack,
                tint = PlayerTextPrimary,
                modifier = Modifier.size(skipIconSize)
            )
        }

        IconButton(
            onClick = onCycleRepeat,
            modifier = Modifier.size(48.dp)
        ) {
            Icon(
                imageVector = repeatIcon,
                contentDescription = repeatContentDescription,
                tint = if (playbackState.repeatMode != RepeatMode.OFF) accentColor else PlayerTextSecondary,
                modifier = Modifier.size(24.dp)
            )
        }
    }
}

@Composable
private fun BottomUtilityBar(
    sleepTimerMode: SleepTimerMode,
    sleepTimerRemainingMs: Long?,
    showLyricsActive: Boolean,
    showLyricsButton: Boolean,
    accentColor: Color,
    onOpenSleepTimer: () -> Unit,
    onToggleLyrics: () -> Unit,
    onOpenQueue: () -> Unit,
    onStartRadio: () -> Unit
) {
    val strings = LocalStrings.current
    val timerActive = sleepTimerMode != SleepTimerMode.OFF

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceEvenly,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Surface(
            onClick = onOpenSleepTimer,
            shape = RoundedCornerShape(24.dp),
            color = if (timerActive) accentColor.copy(alpha = 0.2f) else Color.Transparent,
            modifier = Modifier.semantics { contentDescription = strings.sleepTimer }
        ) {
            Row(
                modifier = Modifier
                    .height(48.dp)
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.Bedtime,
                    contentDescription = null,
                    tint = if (timerActive) accentColor else PlayerTextSecondary,
                    modifier = Modifier.size(20.dp)
                )
                if (timerActive) {
                    val label = when {
                        sleepTimerMode == SleepTimerMode.END_OF_TRACK -> strings.sleepTimerEndOfTrack
                        sleepTimerRemainingMs != null && sleepTimerRemainingMs > 0L ->
                            formatSleepCountdown(sleepTimerRemainingMs)
                        else -> strings.sleepTimerActive
                    }
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelSmall.merge(TabularTextStyle),
                        color = accentColor,
                        maxLines = 1
                    )
                }
            }
        }

        if (showLyricsButton) {
            IconButton(
                onClick = onToggleLyrics,
                modifier = Modifier.size(48.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.Lyrics,
                    contentDescription = strings.lyrics,
                    tint = if (showLyricsActive) accentColor else PlayerTextSecondary,
                    modifier = Modifier.size(22.dp)
                )
            }
        }

        IconButton(
            onClick = onOpenQueue,
            modifier = Modifier.size(48.dp)
        ) {
            Icon(
                imageVector = Icons.AutoMirrored.Rounded.QueueMusic,
                contentDescription = strings.queue,
                tint = PlayerTextSecondary,
                modifier = Modifier.size(24.dp)
            )
        }

        IconButton(
            onClick = onStartRadio,
            modifier = Modifier.size(48.dp)
        ) {
            Icon(
                imageVector = Icons.Rounded.Radio,
                contentDescription = strings.radio,
                tint = PlayerTextSecondary,
                modifier = Modifier.size(22.dp)
            )
        }
    }
}

@Composable
private fun PlayerErrorBanner(
    message: String,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    val strings = LocalStrings.current

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        color = PlayerErrorBg
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = Icons.Rounded.ErrorOutline,
                contentDescription = null,
                tint = PlayerErrorContent,
                modifier = Modifier.size(18.dp)
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = PlayerErrorContent,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            IconButton(
                onClick = onDismiss,
                modifier = Modifier.size(48.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = strings.close,
                    tint = PlayerErrorContent,
                    modifier = Modifier.size(18.dp)
                )
            }
        }
    }
}

@Composable
private fun FullScreenLyricsOverlay(
    track: TrackDto,
    coverUrl: String?,
    playbackState: PlaybackUiState,
    lyricsState: LyricsUiState,
    translateTargetLang: String,
    isWide: Boolean,
    accentColor: Color,
    onClose: () -> Unit,
    onSeekTo: (Long) -> Unit,
    onPrevious: () -> Unit,
    onTogglePlayPause: () -> Unit,
    onNext: () -> Unit,
    onRetryLyrics: () -> Unit,
    onToggleTranslate: () -> Unit,
    onToggleRomanize: () -> Unit,
    modifier: Modifier = Modifier
) {
    val strings = LocalStrings.current
    val hasLines = lyricsState.parsedLyrics?.lines?.isNotEmpty() == true
    val title = track.title.ifBlank { strings.untitledTrack }
    val artist = track.artistName.ifBlank { strings.unknownArtist }

    Column(
        modifier = modifier
            .fillMaxSize()
            .padding(horizontal = if (isWide) 32.dp else 12.dp)
            .padding(top = 4.dp, bottom = 10.dp)
    ) {
        // Minimal top bar: Back, mini artwork + title/artist, Translate & Romanize toggles
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(
                onClick = onClose,
                modifier = Modifier.size(48.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.KeyboardArrowDown,
                    contentDescription = strings.closeLyrics,
                    tint = PlayerTextPrimary,
                    modifier = Modifier.size(30.dp)
                )
            }

            TrackArtwork(
                imageUrl = coverUrl,
                title = title,
                size = 34.dp,
                cornerRadius = 6.dp
            )
            Spacer(modifier = Modifier.width(10.dp))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = PlayerTextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = artist,
                    style = MaterialTheme.typography.bodySmall,
                    color = PlayerTextSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }

            if (hasLines) {
                IconButton(
                    onClick = onToggleTranslate,
                    enabled = !lyricsState.isTranslating,
                    modifier = Modifier.size(48.dp)
                ) {
                    if (lyricsState.isTranslating) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(18.dp),
                            color = PlayerTextPrimary,
                            strokeWidth = 2.dp
                        )
                    } else {
                        Icon(
                            imageVector = Icons.Rounded.Translate,
                            contentDescription = if (lyricsState.showTranslation) {
                                strings.hideTranslation
                            } else {
                                strings.translate
                            },
                            tint = if (lyricsState.showTranslation) accentColor else PlayerTextSecondary,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                }

                if (lyricsState.needsRomanization) {
                    Surface(
                        onClick = onToggleRomanize,
                        enabled = !lyricsState.isRomanizing,
                        shape = RoundedCornerShape(10.dp),
                        color = if (lyricsState.showRomanization) {
                            accentColor.copy(alpha = 0.25f)
                        } else {
                            PlayerSurfaceSubtle
                        },
                        modifier = Modifier
                            .padding(end = 4.dp)
                            .semantics {
                                contentDescription = if (lyricsState.showRomanization) {
                                    strings.hideRomanization
                                } else {
                                    strings.romanize
                                }
                            }
                    ) {
                        Box(
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            if (lyricsState.isRomanizing) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(14.dp),
                                    color = PlayerTextPrimary,
                                    strokeWidth = 2.dp
                                )
                            } else {
                                Text(
                                    text = "Aa",
                                    style = MaterialTheme.typography.labelMedium.copy(
                                        fontWeight = FontWeight.Bold
                                    ),
                                    color = if (lyricsState.showRomanization) accentColor else PlayerTextPrimary
                                )
                            }
                        }
                    }
                }
            }
        }

        // Compact status strip when translation / romanization is active or loading
        val showStatusRow = hasLines && (
            lyricsState.isTranslating ||
                lyricsState.showTranslation ||
                lyricsState.isRomanizing ||
                lyricsState.showRomanization
            )
        if (showStatusRow) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (lyricsState.isTranslating) {
                    BadgeChip(
                        text = strings.translating,
                        backgroundColor = accentColor.copy(alpha = 0.22f),
                        contentColor = PlayerTextPrimary
                    )
                } else if (lyricsState.showTranslation) {
                    val lang = translateTargetLang.ifBlank { "ru" }.uppercase(Locale.US)
                    BadgeChip(
                        text = "${strings.translate} · $lang",
                        backgroundColor = accentColor.copy(alpha = 0.22f),
                        contentColor = PlayerTextPrimary
                    )
                }
                if (lyricsState.isRomanizing) {
                    BadgeChip(
                        text = strings.romanizing,
                        backgroundColor = PlayerSurfaceSubtle,
                        contentColor = PlayerTextPrimary
                    )
                } else if (lyricsState.showRomanization) {
                    BadgeChip(
                        text = strings.romanize,
                        backgroundColor = PlayerSurfaceSubtle,
                        contentColor = PlayerTextPrimary
                    )
                }
                val source = lyricsState.source?.takeIf { it.isNotBlank() && it != "none" }
                if (source != null) {
                    BadgeChip(
                        text = source.uppercase(Locale.US),
                        backgroundColor = PlayerSurfaceSubtle,
                        contentColor = PlayerTextSecondary
                    )
                }
            }
        }

        // Hero edge-to-edge centered lyrics canvas
        LyricsView(
            lyricsState = lyricsState,
            positionMs = playbackState.positionMs,
            accentColor = accentColor,
            isFullScreen = true,
            isWide = isWide,
            onSeekTo = onSeekTo,
            onRetry = onRetryLyrics,
            onToggleTranslate = onToggleTranslate,
            onToggleRomanize = onToggleRomanize,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        )

        // Minimal compact bottom playback strip
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = if (isWide) 64.dp else 12.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            SeekBarSection(
                track = track,
                playbackState = playbackState,
                accentColor = accentColor,
                onSeekTo = onSeekTo
            )
            Spacer(modifier = Modifier.height(2.dp))
            Row(
                horizontalArrangement = Arrangement.spacedBy(24.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(
                    onClick = onPrevious,
                    modifier = Modifier.size(48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.SkipPrevious,
                        contentDescription = strings.previousTrack,
                        tint = PlayerTextPrimary,
                        modifier = Modifier.size(30.dp)
                    )
                }
                Surface(
                    onClick = onTogglePlayPause,
                    shape = CircleShape,
                    color = PlayerTextPrimary,
                    contentColor = Color(0xFF0D0F14),
                    modifier = Modifier.size(52.dp)
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        if (playbackState.isBuffering) {
                            CircularProgressIndicator(
                                modifier = Modifier
                                    .size(22.dp)
                                    .semantics { contentDescription = strings.buffering },
                                color = Color(0xFF0D0F14),
                                strokeWidth = 2.5.dp
                            )
                        } else {
                            Icon(
                                imageVector = if (playbackState.isPlaying) {
                                    Icons.Rounded.Pause
                                } else {
                                    Icons.Rounded.PlayArrow
                                },
                                contentDescription = if (playbackState.isPlaying) {
                                    strings.pause
                                } else {
                                    strings.play
                                },
                                tint = Color(0xFF0D0F14),
                                modifier = Modifier.size(30.dp)
                            )
                        }
                    }
                }
                IconButton(
                    onClick = onNext,
                    modifier = Modifier.size(48.dp)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.SkipNext,
                        contentDescription = strings.nextTrack,
                        tint = PlayerTextPrimary,
                        modifier = Modifier.size(30.dp)
                    )
                }
            }
        }
    }
}

@Composable
private fun LyricsView(
    lyricsState: LyricsUiState,
    positionMs: Long,
    accentColor: Color,
    isFullScreen: Boolean,
    isWide: Boolean = false,
    onSeekTo: (Long) -> Unit,
    onRetry: () -> Unit,
    onToggleTranslate: () -> Unit,
    onToggleRomanize: () -> Unit,
    modifier: Modifier = Modifier
) {
    val strings = LocalStrings.current
    val parsed = lyricsState.parsedLyrics
    val hasLines = parsed != null && parsed.lines.isNotEmpty()
    val listState = rememberLazyListState()
    var lastUserDragMs by remember(lyricsState.trackId) { mutableLongStateOf(0L) }

    // Detect real user drag interactions without conflating programmatic animateScrollToItem calls.
    LaunchedEffect(listState, lyricsState.trackId) {
        listState.interactionSource.interactions.collect { interaction ->
            if (interaction is DragInteraction.Start) {
                lastUserDragMs = System.currentTimeMillis()
            }
        }
    }

    val activeIndex = remember(parsed, positionMs) {
        if (parsed != null && parsed.isSynced) {
            LrcParser.findActiveIndex(parsed, positionMs)
        } else {
            -1
        }
    }

    LaunchedEffect(activeIndex, parsed?.isSynced, lyricsState.trackId, isFullScreen) {
        if (parsed?.isSynced == true && activeIndex >= 0) {
            val elapsedSinceDrag = System.currentTimeMillis() - lastUserDragMs
            if (lastUserDragMs == 0L || elapsedSinceDrag > LYRICS_AUTO_SCROLL_PAUSE_MS) {
                val viewportHeight = listState.layoutInfo.viewportSize.height
                val offset = -(viewportHeight / 3)
                listState.animateScrollToItem(index = activeIndex, scrollOffset = offset)
            }
        }
    }

    Column(modifier = modifier) {
        // Inline chips only in wide split pane; full-screen uses its top bar controls.
        if (hasLines && !isFullScreen) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                FilterChip(
                    selected = lyricsState.showTranslation,
                    onClick = onToggleTranslate,
                    enabled = !lyricsState.isTranslating,
                    leadingIcon = {
                        if (lyricsState.isTranslating) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(14.dp),
                                color = PlayerTextPrimary,
                                strokeWidth = 2.dp
                            )
                        } else {
                            Icon(
                                imageVector = Icons.Rounded.Translate,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                        }
                    },
                    label = {
                        Text(
                            text = when {
                                lyricsState.isTranslating -> strings.translating
                                lyricsState.showTranslation -> strings.hideTranslation
                                else -> strings.translate
                            },
                            maxLines = 1
                        )
                    },
                    colors = FilterChipDefaults.filterChipColors(
                        containerColor = PlayerSurfaceSubtle,
                        labelColor = PlayerTextPrimary,
                        iconColor = PlayerTextSecondary,
                        selectedContainerColor = accentColor.copy(alpha = 0.25f),
                        selectedLabelColor = PlayerTextPrimary,
                        selectedLeadingIconColor = accentColor,
                        disabledContainerColor = PlayerSurfaceSubtle.copy(alpha = 0.6f),
                        disabledLabelColor = PlayerTextSecondary,
                        disabledLeadingIconColor = PlayerTextSecondary
                    ),
                    border = null
                )

                if (lyricsState.needsRomanization) {
                    FilterChip(
                        selected = lyricsState.showRomanization,
                        onClick = onToggleRomanize,
                        enabled = !lyricsState.isRomanizing,
                        leadingIcon = if (lyricsState.isRomanizing) {
                            {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(14.dp),
                                    color = PlayerTextPrimary,
                                    strokeWidth = 2.dp
                                )
                            }
                        } else {
                            null
                        },
                        label = {
                            Text(
                                text = when {
                                    lyricsState.isRomanizing -> strings.romanizing
                                    lyricsState.showRomanization -> strings.hideRomanization
                                    else -> strings.romanize
                                },
                                maxLines = 1
                            )
                        },
                        colors = FilterChipDefaults.filterChipColors(
                            containerColor = PlayerSurfaceSubtle,
                            labelColor = PlayerTextPrimary,
                            selectedContainerColor = accentColor.copy(alpha = 0.25f),
                            selectedLabelColor = PlayerTextPrimary,
                            disabledContainerColor = PlayerSurfaceSubtle.copy(alpha = 0.6f),
                            disabledLabelColor = PlayerTextSecondary
                        ),
                        border = null
                    )
                }

                val source = lyricsState.source?.takeIf { it.isNotBlank() && it != "none" }
                if (source != null) {
                    BadgeChip(
                        text = source.uppercase(Locale.US),
                        backgroundColor = PlayerSurfaceSubtle,
                        contentColor = PlayerTextSecondary
                    )
                }
            }
        }

        when {
            lyricsState.isLoading -> {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    contentAlignment = Alignment.Center
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(
                            color = PlayerTextPrimary,
                            strokeWidth = 2.5.dp,
                            modifier = Modifier.size(32.dp)
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        Text(
                            text = strings.loading,
                            style = MaterialTheme.typography.bodyMedium,
                            color = PlayerTextSecondary
                        )
                    }
                }
            }

            !lyricsState.error.isNullOrBlank() -> {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    contentAlignment = Alignment.Center
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.padding(horizontal = 24.dp)
                    ) {
                        Text(
                            text = strings.lyricsError,
                            style = MaterialTheme.typography.titleMedium,
                            color = PlayerTextPrimary,
                            textAlign = TextAlign.Center
                        )
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            text = lyricsState.error,
                            style = MaterialTheme.typography.bodySmall,
                            color = PlayerTextSecondary,
                            textAlign = TextAlign.Center
                        )
                        Spacer(modifier = Modifier.height(14.dp))
                        TextButton(
                            onClick = onRetry,
                            colors = ButtonDefaults.textButtonColors(contentColor = accentColor)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Refresh,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(text = strings.retry)
                        }
                    }
                }
            }

            parsed == null || parsed.lines.isEmpty() -> {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    contentAlignment = Alignment.Center
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Icon(
                            imageVector = Icons.Rounded.Lyrics,
                            contentDescription = null,
                            tint = PlayerTextSecondary.copy(alpha = 0.65f),
                            modifier = Modifier.size(40.dp)
                        )
                        Spacer(modifier = Modifier.height(12.dp))
                        Text(
                            text = strings.noLyricsFound,
                            style = MaterialTheme.typography.bodyLarge,
                            color = PlayerTextSecondary,
                            textAlign = TextAlign.Center
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        TextButton(
                            onClick = onRetry,
                            colors = ButtonDefaults.textButtonColors(contentColor = PlayerTextPrimary)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Refresh,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(text = strings.refresh)
                        }
                    }
                }
            }

            else -> {
                val fadeBrush = remember {
                    Brush.verticalGradient(
                        0f to Color.Transparent,
                        0.08f to Color.Black,
                        0.90f to Color.Black,
                        1f to Color.Transparent
                    )
                }
                LazyColumn(
                    state = listState,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                        .drawWithContent {
                            drawContent()
                            drawRect(brush = fadeBrush, blendMode = BlendMode.DstIn)
                        },
                    contentPadding = PaddingValues(
                        start = if (isFullScreen) 20.dp else 4.dp,
                        end = if (isFullScreen) 20.dp else 4.dp,
                        top = if (isFullScreen) 64.dp else 24.dp,
                        bottom = if (isFullScreen) 96.dp else 72.dp
                    ),
                    horizontalAlignment = if (isFullScreen) Alignment.CenterHorizontally else Alignment.Start,
                    verticalArrangement = Arrangement.spacedBy(if (isFullScreen) 18.dp else 12.dp)
                ) {
                    itemsIndexed(
                        items = parsed.lines,
                        key = { index, line ->
                            "${lyricsState.trackId.orEmpty()}_${index}_${line.timeMs}"
                        }
                    ) { index, line ->
                        if (line.text.isBlank()) {
                            Spacer(modifier = Modifier.height(if (isFullScreen) 16.dp else 12.dp))
                            return@itemsIndexed
                        }

                        val distance = if (!parsed.isSynced || activeIndex < 0) {
                            -1
                        } else {
                            abs(index - activeIndex)
                        }
                        val isActive = parsed.isSynced && distance == 0
                        val targetAlpha = when {
                            !parsed.isSynced -> 0.92f
                            distance < 0 -> 0.56f
                            distance == 0 -> 1.0f
                            distance == 1 -> 0.58f
                            distance == 2 -> 0.38f
                            else -> 0.24f
                        }
                        val lineAlpha by animateFloatAsState(
                            targetValue = targetAlpha,
                            animationSpec = tween(durationMillis = 260),
                            label = "lyricLineAlpha"
                        )
                        val lineScale by animateFloatAsState(
                            targetValue = if (isFullScreen && isActive) 1.04f else 1.0f,
                            animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
                            label = "lyricLineScale"
                        )

                        val romanizedLine = if (lyricsState.showRomanization) {
                            lyricsState.romanizedLines?.getOrNull(index)
                                ?.takeIf { it.isNotBlank() && it != line.text }
                        } else {
                            null
                        }
                        val translatedLine = if (lyricsState.showTranslation) {
                            lyricsState.translatedLines?.getOrNull(index)
                                ?.takeIf { it.isNotBlank() }
                        } else {
                            null
                        }

                        val mainFontSize = when {
                            isFullScreen && isWide && isActive -> 30.sp
                            isFullScreen && isWide -> 24.sp
                            isFullScreen && isActive -> 26.sp
                            isFullScreen -> 21.sp
                            isActive -> 22.sp
                            else -> 19.sp
                        }
                        val mainLineHeight = when {
                            isFullScreen && isWide && isActive -> 38.sp
                            isFullScreen && isWide -> 32.sp
                            isFullScreen && isActive -> 34.sp
                            isFullScreen -> 28.sp
                            isActive -> 28.sp
                            else -> 25.sp
                        }
                        val textAlign = if (isFullScreen) TextAlign.Center else TextAlign.Start

                        Column(
                            horizontalAlignment = if (isFullScreen) Alignment.CenterHorizontally else Alignment.Start,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .then(
                                    if (parsed.isSynced) {
                                        Modifier.clickable {
                                            lastUserDragMs = 0L
                                            onSeekTo(line.timeMs)
                                        }
                                    } else {
                                        Modifier
                                    }
                                )
                                .padding(horizontal = 8.dp, vertical = if (isFullScreen) 6.dp else 4.dp)
                                .graphicsLayer {
                                    alpha = lineAlpha
                                    scaleX = lineScale
                                    scaleY = lineScale
                                }
                        ) {
                            Text(
                                text = line.text,
                                style = MaterialTheme.typography.titleLarge.copy(
                                    fontSize = mainFontSize,
                                    lineHeight = mainLineHeight,
                                    fontWeight = if (isActive) FontWeight.Bold else FontWeight.Medium
                                ),
                                color = PlayerTextPrimary,
                                textAlign = textAlign
                            )
                            if (romanizedLine != null) {
                                Spacer(modifier = Modifier.height(3.dp))
                                Text(
                                    text = romanizedLine,
                                    style = MaterialTheme.typography.bodyMedium.copy(
                                        fontSize = if (isFullScreen) 15.sp else 14.sp,
                                        lineHeight = if (isFullScreen) 20.sp else 19.sp
                                    ),
                                    color = PlayerTextSecondary,
                                    textAlign = textAlign
                                )
                            }
                            if (translatedLine != null) {
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = translatedLine,
                                    style = MaterialTheme.typography.bodyMedium.copy(
                                        fontSize = if (isFullScreen) 16.sp else 15.sp,
                                        lineHeight = if (isFullScreen) 22.sp else 20.sp,
                                        fontWeight = if (isActive) FontWeight.Medium else FontWeight.Normal
                                    ),
                                    color = accentColor.copy(alpha = 0.94f),
                                    textAlign = textAlign
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
