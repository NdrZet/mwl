package com.mwl.music.ui

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color as AndroidColor
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.LibraryMusic
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.viewmodel.compose.viewModel
import com.mwl.music.MwlApplication
import com.mwl.music.data.MwlApiClient
import com.mwl.music.ui.components.CreateEditPlaylistDialog
import com.mwl.music.ui.components.PlaylistPickerSheet
import com.mwl.music.ui.components.TrackActionsBottomSheet
import com.mwl.music.ui.i18n.LocalStrings
import com.mwl.music.ui.i18n.MwlStrings
import com.mwl.music.ui.screens.AlbumDetailScreen
import com.mwl.music.ui.screens.ArtistDetailScreen
import com.mwl.music.ui.screens.AuthScreen
import com.mwl.music.ui.screens.HomeScreen
import com.mwl.music.ui.screens.LibraryScreen
import com.mwl.music.ui.screens.MiniPlayerBar
import com.mwl.music.ui.screens.MixDetailScreen
import com.mwl.music.ui.screens.NowPlayingSheet
import com.mwl.music.ui.screens.PlaylistDetailScreen
import com.mwl.music.ui.screens.QueueBottomSheet
import com.mwl.music.ui.screens.SearchScreen
import com.mwl.music.ui.screens.SettingsScreen
import com.mwl.music.ui.screens.SleepTimerSheet
import com.mwl.music.ui.screens.StatsScreen
import com.mwl.music.ui.theme.MwlTheme
import com.mwl.music.ui.theme.isDarkTheme
import com.mwl.music.ui.viewmodel.DetailRoute
import com.mwl.music.ui.viewmodel.MainViewModel
import com.mwl.music.ui.viewmodel.TopLevelTab

private const val UI_PREFS_NAME = "mwl_ui_prefs"
private const val KEY_NOTIF_PERMISSION_ASKED = "post_notifications_requested"

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val app = application as MwlApplication
        setContent {
            val viewModel: MainViewModel = viewModel()
            val settings by viewModel.settings.collectAsState()
            val session by viewModel.session.collectAsState()
            val isNowPlayingVisible by viewModel.isNowPlayingVisible.collectAsState()

            val systemDark = isSystemInDarkTheme()
            val useDark = isDarkTheme(settings.themeMode, systemDark)
            val useLightSystemIcons = useDark || (session != null && isNowPlayingVisible)

            DisposableEffect(useLightSystemIcons) {
                val style = if (useLightSystemIcons) {
                    SystemBarStyle.dark(AndroidColor.TRANSPARENT)
                } else {
                    SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                }
                enableEdgeToEdge(
                    statusBarStyle = style,
                    navigationBarStyle = style
                )
                onDispose {}
            }

            MwlTheme(
                themeMode = settings.themeMode,
                dynamicColor = settings.dynamicColor,
                language = settings.language
            ) {
                if (session == null) {
                    AuthScreen(
                        initialUrl = app.apiClient.baseUrl.trimEnd('/'),
                        onSubmit = { url, user, pass, invite, isRegister ->
                            app.apiClient.baseUrl = MwlApiClient.normalizeBaseUrl(url)
                            val device = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
                            if (isRegister) {
                                app.apiClient.registerWithInvite(
                                    inviteCode = invite.orEmpty(),
                                    username = user,
                                    password = pass,
                                    deviceName = device
                                )
                            } else {
                                app.apiClient.login(
                                    username = user,
                                    password = pass,
                                    deviceName = device
                                )
                            }
                        }
                    )
                } else {
                    MwlSignedInShell(viewModel = viewModel)
                }
            }
        }
    }
}

private fun TopLevelTab.icon(): ImageVector = when (this) {
    TopLevelTab.HOME -> Icons.Rounded.Home
    TopLevelTab.SEARCH -> Icons.Rounded.Search
    TopLevelTab.LIBRARY -> Icons.Rounded.LibraryMusic
    TopLevelTab.SETTINGS -> Icons.Rounded.Settings
}

private fun TopLevelTab.label(strings: MwlStrings): String = when (this) {
    TopLevelTab.HOME -> strings.navHome
    TopLevelTab.SEARCH -> strings.navSearch
    TopLevelTab.LIBRARY -> strings.navLibrary
    TopLevelTab.SETTINGS -> strings.navSettings
}

@Composable
private fun MwlSignedInShell(viewModel: MainViewModel) {
    val strings = LocalStrings.current
    val context = LocalContext.current
    val app = viewModel.app

    val playbackState by viewModel.playbackState.collectAsState()
    val activeTab by viewModel.activeTab.collectAsState()
    val backStack by viewModel.backStack.collectAsState()
    val isNowPlayingVisible by viewModel.isNowPlayingVisible.collectAsState()
    val pinnedTrackIds by viewModel.pinnedTrackIds.collectAsState()
    val pinningTrackIds by viewModel.pinningTrackIds.collectAsState()
    val playlists by viewModel.playlists.collectAsState()
    val activeTrackForActions by viewModel.activeTrackForActions.collectAsState()
    val trackPendingPlaylistAdd by viewModel.trackPendingPlaylistAdd.collectAsState()
    val isQueueSheetVisible by viewModel.isQueueSheetVisible.collectAsState()
    val isSleepTimerSheetVisible by viewModel.isSleepTimerSheetVisible.collectAsState()
    val showSaveQueueDialog by viewModel.showSaveQueueDialog.collectAsState()

    var showCreatePlaylistFromPicker by remember { mutableStateOf(false) }

    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(viewModel) {
        viewModel.snackbarEvents.collect { message ->
            snackbarHostState.showSnackbar(message)
        }
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val prefs = remember(context) {
            context.getSharedPreferences(UI_PREFS_NAME, Context.MODE_PRIVATE)
        }
        val permissionLauncher = rememberLauncherForActivityResult(
            contract = ActivityResultContracts.RequestPermission(),
            onResult = {}
        )
        LaunchedEffect(Unit) {
            if (!prefs.getBoolean(KEY_NOTIF_PERMISSION_ASKED, false)) {
                val granted = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
                prefs.edit().putBoolean(KEY_NOTIF_PERMISSION_ASKED, true).apply()
                if (!granted) {
                    permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
            }
        }
    }

    BackHandler(
        enabled = isNowPlayingVisible || backStack.isNotEmpty() || activeTab != TopLevelTab.HOME
    ) {
        viewModel.handleBack()
    }

    val currentTrack = playbackState.currentTrack
    val hasMiniPlayer = currentTrack != null
    val miniCoverUrl = remember(currentTrack?.resolvedId, currentTrack?.coverHash, currentTrack?.coverUrl) {
        currentTrack?.let { app.apiClient.resolveCoverUrl(it, size = "thumb") }
    }
    val currentRoute = backStack.lastOrNull()

    Box(modifier = Modifier.fillMaxSize()) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val isExpanded = maxWidth >= 600.dp

            if (!isExpanded) {
                Scaffold(
                    containerColor = MaterialTheme.colorScheme.background,
                    contentWindowInsets = WindowInsets.systemBars,
                    snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
                    bottomBar = {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            if (hasMiniPlayer) {
                                MiniPlayerBar(
                                    playbackState = playbackState,
                                    coverUrl = miniCoverUrl,
                                    onOpenNowPlaying = { viewModel.showNowPlaying(true) },
                                    onToggleLike = { currentTrack?.let(viewModel::toggleLike) },
                                    onTogglePlayPause = { app.playbackManager.togglePlayPause() },
                                    onNext = { app.playbackManager.seekToNext() },
                                    onPrevious = { app.playbackManager.seekToPrevious() },
                                    isDockedWide = false
                                )
                            }
                            NavigationBar {
                                TopLevelTab.entries.forEach { tab ->
                                    val selected = currentRoute == null && activeTab == tab
                                    val label = tab.label(strings)
                                    NavigationBarItem(
                                        selected = selected,
                                        onClick = { viewModel.selectTab(tab) },
                                        icon = {
                                            Icon(
                                                imageVector = tab.icon(),
                                                contentDescription = label
                                            )
                                        },
                                        label = {
                                            Text(
                                                text = label,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                    )
                                }
                            }
                        }
                    }
                ) { innerPadding ->
                    MwlDestinationHost(
                        currentRoute = currentRoute,
                        activeTab = activeTab,
                        viewModel = viewModel,
                        contentPadding = innerPadding
                    )
                }
            } else {
                val layoutDirection = LocalLayoutDirection.current
                val statusTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
                val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
                val endInset = WindowInsets.safeDrawing
                    .only(WindowInsetsSides.End)
                    .asPaddingValues()
                    .calculateRightPadding(layoutDirection)
                val wideContentPadding = PaddingValues(
                    start = 0.dp,
                    top = statusTop,
                    end = endInset,
                    bottom = navBottom + if (hasMiniPlayer) 88.dp else 0.dp
                )

                Row(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(MaterialTheme.colorScheme.background)
                ) {
                    NavigationRail(
                        windowInsets = WindowInsets.safeDrawing.only(
                            WindowInsetsSides.Start + WindowInsetsSides.Vertical
                        )
                    ) {
                        TopLevelTab.entries.forEach { tab ->
                            val selected = currentRoute == null && activeTab == tab
                            val label = tab.label(strings)
                            NavigationRailItem(
                                selected = selected,
                                onClick = { viewModel.selectTab(tab) },
                                icon = {
                                    Icon(
                                        imageVector = tab.icon(),
                                        contentDescription = label
                                    )
                                },
                                label = {
                                    Text(
                                        text = label,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                            )
                        }
                    }

                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight()
                    ) {
                        MwlDestinationHost(
                            currentRoute = currentRoute,
                            activeTab = activeTab,
                            viewModel = viewModel,
                            contentPadding = wideContentPadding
                        )

                        if (hasMiniPlayer) {
                            MiniPlayerBar(
                                playbackState = playbackState,
                                coverUrl = miniCoverUrl,
                                onOpenNowPlaying = { viewModel.showNowPlaying(true) },
                                onToggleLike = { currentTrack?.let(viewModel::toggleLike) },
                                onTogglePlayPause = { app.playbackManager.togglePlayPause() },
                                onNext = { app.playbackManager.seekToNext() },
                                onPrevious = { app.playbackManager.seekToPrevious() },
                                isDockedWide = true,
                                modifier = Modifier
                                    .align(Alignment.BottomCenter)
                                    .navigationBarsPadding()
                                    .windowInsetsPadding(
                                        WindowInsets.displayCutout.only(WindowInsetsSides.End)
                                    )
                                    .padding(horizontal = 16.dp, vertical = 10.dp)
                                    .widthIn(max = 680.dp)
                            )
                        }

                        SnackbarHost(
                            hostState = snackbarHostState,
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .navigationBarsPadding()
                                .padding(
                                    start = 16.dp,
                                    end = 16.dp,
                                    bottom = if (hasMiniPlayer) 86.dp else 12.dp
                                )
                        )
                    }
                }
            }
        }

        NowPlayingSheet(
            visible = isNowPlayingVisible,
            viewModel = viewModel,
            onDismiss = { viewModel.showNowPlaying(false) }
        )

        if (isQueueSheetVisible) {
            QueueBottomSheet(
                playbackState = playbackState,
                resolveCoverUrl = { track -> app.apiClient.resolveCoverUrl(track, size = "thumb") },
                onDismiss = { viewModel.showQueueSheet(false) },
                onSkipToIndex = { index -> app.playbackManager.skipToIndex(index) },
                onMoveItem = { from, to -> app.playbackManager.moveQueueItem(from, to) },
                onRemoveItem = { index -> app.playbackManager.removeFromQueue(index) },
                onClearQueue = { app.playbackManager.clearQueue() },
                onSaveQueueAsPlaylist = {
                    viewModel.showQueueSheet(false)
                    viewModel.showSaveQueueAsPlaylistDialog(true)
                }
            )
        }

        if (isSleepTimerSheetVisible) {
            SleepTimerSheet(
                currentMode = playbackState.sleepTimerMode,
                remainingMs = playbackState.sleepTimerRemainingMs,
                onDismiss = { viewModel.showSleepTimerSheet(false) },
                onSelectMode = { mode -> app.playbackManager.setSleepTimer(mode) }
            )
        }

        activeTrackForActions?.let { track ->
            TrackActionsBottomSheet(
                track = track,
                imageUrl = app.apiClient.resolveCoverUrl(track, size = "thumb"),
                isPinned = pinnedTrackIds.contains(track.resolvedId),
                isPinning = pinningTrackIds.containsKey(track.resolvedId),
                onDismiss = { viewModel.openTrackActions(null) },
                onPlayNext = {
                    viewModel.playTrackNext(track)
                    viewModel.openTrackActions(null)
                },
                onAddToQueue = {
                    viewModel.addToQueue(track)
                    viewModel.openTrackActions(null)
                },
                onAddToPlaylist = {
                    viewModel.openTrackActions(null)
                    viewModel.openPlaylistPicker(track)
                },
                onToggleLike = {
                    viewModel.toggleLike(track)
                    viewModel.openTrackActions(null)
                },
                onTogglePin = if (!track.isExternal) {
                    {
                        viewModel.togglePinTrack(track)
                        viewModel.openTrackActions(null)
                    }
                } else {
                    null
                },
                onStartRadio = {
                    viewModel.startRadio(
                        trackId = track.resolvedId.takeIf { it.isNotBlank() },
                        artistId = track.artistId.takeIf { it.isNotBlank() }
                    )
                    viewModel.openTrackActions(null)
                },
                onGoToAlbum = if (!track.isExternal && track.albumId.isNotBlank()) {
                    {
                        viewModel.openTrackActions(null)
                        viewModel.showNowPlaying(false)
                        viewModel.openRoute(DetailRoute.AlbumDetail(track.albumId))
                    }
                } else {
                    null
                },
                onGoToArtist = if (!track.isExternal && track.artistId.isNotBlank()) {
                    {
                        viewModel.openTrackActions(null)
                        viewModel.showNowPlaying(false)
                        viewModel.openRoute(DetailRoute.ArtistDetail(track.artistId))
                    }
                } else {
                    null
                },
                onImport = if (track.isExternal && track.canImport && !track.inLibrary) {
                    {
                        viewModel.importExternalTrack(track)
                        viewModel.openTrackActions(null)
                    }
                } else {
                    null
                }
            )
        }

        trackPendingPlaylistAdd?.let { pendingTrack ->
            PlaylistPickerSheet(
                playlists = playlists,
                onDismiss = { viewModel.openPlaylistPicker(null) },
                onSelectPlaylist = { playlist ->
                    viewModel.addTrackToPlaylist(playlist.id, pendingTrack)
                    viewModel.openPlaylistPicker(null)
                },
                onCreateNew = { showCreatePlaylistFromPicker = true }
            )
        }

        if (showCreatePlaylistFromPicker) {
            CreateEditPlaylistDialog(
                isEdit = false,
                onDismiss = { showCreatePlaylistFromPicker = false },
                onConfirm = { name, description ->
                    viewModel.createPlaylist(name, description)
                    showCreatePlaylistFromPicker = false
                }
            )
        }

        if (showSaveQueueDialog) {
            CreateEditPlaylistDialog(
                isEdit = false,
                onDismiss = { viewModel.showSaveQueueAsPlaylistDialog(false) },
                onConfirm = { name, description ->
                    viewModel.saveQueueAsPlaylist(name, description)
                    viewModel.showSaveQueueAsPlaylistDialog(false)
                }
            )
        }
    }
}

@Composable
private fun MwlDestinationHost(
    currentRoute: DetailRoute?,
    activeTab: TopLevelTab,
    viewModel: MainViewModel,
    contentPadding: PaddingValues
) {
    val destinationKey: Any = currentRoute ?: activeTab
    Crossfade(
        targetState = destinationKey,
        animationSpec = tween(durationMillis = 180),
        label = "destinationCrossfade"
    ) { target ->
        when (target) {
            is DetailRoute.AlbumDetail -> AlbumDetailScreen(
                albumId = target.albumId,
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            is DetailRoute.ArtistDetail -> ArtistDetailScreen(
                artistId = target.artistId,
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            is DetailRoute.PlaylistDetail -> PlaylistDetailScreen(
                playlistId = target.playlistId,
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            is DetailRoute.MixDetail -> MixDetailScreen(
                mix = target.mix,
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            is DetailRoute.Stats -> StatsScreen(
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            TopLevelTab.HOME -> HomeScreen(
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            TopLevelTab.SEARCH -> SearchScreen(
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            TopLevelTab.LIBRARY -> LibraryScreen(
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            TopLevelTab.SETTINGS -> SettingsScreen(
                viewModel = viewModel,
                contentPadding = contentPadding
            )
        }
    }
}
