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
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.PlaylistAdd
import androidx.compose.material.icons.automirrored.rounded.ShowChart
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.DownloadDone
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.LibraryMusic
import androidx.compose.material.icons.rounded.Radio
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberDrawerState
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.viewmodel.compose.viewModel
import com.mwl.music.MwlApplication
import com.mwl.music.data.MwlApiClient
import com.mwl.music.ui.components.CreateEditPlaylistDialog
import com.mwl.music.ui.components.PlaylistPickerSheet
import com.mwl.music.ui.components.TrackActionsBottomSheet
import com.mwl.music.ui.components.TrackArtwork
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
import com.mwl.music.ui.screens.RecentlyPlayedScreen
import com.mwl.music.ui.screens.SearchScreen
import com.mwl.music.ui.screens.SettingsScreen
import com.mwl.music.ui.screens.SleepTimerSheet
import com.mwl.music.ui.screens.StatsScreen
import com.mwl.music.ui.theme.MwlTheme
import com.mwl.music.ui.theme.MwlThemeTokens
import com.mwl.music.ui.theme.isDarkTheme
import com.mwl.music.ui.viewmodel.DetailRoute
import com.mwl.music.ui.viewmodel.MainViewModel
import com.mwl.music.ui.viewmodel.TopLevelTab
import kotlinx.coroutines.launch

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
}

private fun TopLevelTab.label(strings: MwlStrings): String = when (this) {
    TopLevelTab.HOME -> strings.navHome
    TopLevelTab.SEARCH -> strings.navSearch
    TopLevelTab.LIBRARY -> strings.navLibrary
}

@Composable
private fun MwlSignedInShell(viewModel: MainViewModel) {
    val strings = LocalStrings.current
    val context = LocalContext.current
    val app = viewModel.app

    val session by viewModel.session.collectAsState()
    val settingsUiState by viewModel.settingsUiState.collectAsState()
    val homeState by viewModel.homeState.collectAsState()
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
    var showCreateSheet by remember { mutableStateOf(false) }
    var showCreatePlaylistFromSheet by remember { mutableStateOf(false) }

    val drawerState = rememberDrawerState(initialValue = DrawerValue.Closed)
    val drawerScope = rememberCoroutineScope()
    val openAccountDrawer: () -> Unit = {
        drawerScope.launch { drawerState.open() }
    }
    val closeDrawerThen: (() -> Unit) -> Unit = { action ->
        drawerScope.launch {
            drawerState.close()
            action()
        }
    }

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
        enabled = drawerState.isOpen || isNowPlayingVisible || backStack.isNotEmpty() || activeTab != TopLevelTab.HOME
    ) {
        if (drawerState.isOpen) {
            drawerScope.launch { drawerState.close() }
        } else {
            viewModel.handleBack()
        }
    }

    val currentTrack = playbackState.currentTrack
    val hasMiniPlayer = currentTrack != null
    val miniCoverUrl = remember(currentTrack?.resolvedId, currentTrack?.coverHash, currentTrack?.coverUrl) {
        currentTrack?.let { app.apiClient.resolveCoverUrl(it, size = "thumb") }
    }
    val currentRoute = backStack.lastOrNull()
    val allRecentTracks = homeState.data?.recentlyPlayed.orEmpty()
    val drawerServerUrl = session?.serverUrl?.takeIf { it.isNotBlank() } ?: app.apiClient.baseUrl

    Box(modifier = Modifier.fillMaxSize()) {
        ModalNavigationDrawer(
            drawerState = drawerState,
            gesturesEnabled = !isNowPlayingVisible,
            drawerContent = {
                AccountDrawerContent(
                    username = session?.username.orEmpty(),
                    serverUrl = drawerServerUrl,
                    appVersion = settingsUiState.appVersion,
                    isSyncing = settingsUiState.isSyncing,
                    lastSyncAt = settingsUiState.lastSyncAt,
                    recentTracks = allRecentTracks,
                    resolveCoverUrl = { track -> app.apiClient.resolveCoverUrl(track, size = "thumb") },
                    onOpenSettings = { closeDrawerThen { viewModel.openRoute(DetailRoute.Settings) } },
                    onSyncNow = { viewModel.syncLibrary() },
                    onOpenStats = { closeDrawerThen { viewModel.openRoute(DetailRoute.Stats) } },
                    onOpenRecentlyPlayed = { closeDrawerThen { viewModel.openRoute(DetailRoute.RecentlyPlayed) } },
                    onOpenDownloads = { closeDrawerThen { viewModel.openDownloadsFromDrawer() } },
                    onPlayRecent = { index ->
                        closeDrawerThen { viewModel.playTracks(allRecentTracks, index, "recently_played") }
                    }
                )
            }
        ) {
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
                                    NavigationBarItem(
                                        selected = false,
                                        onClick = { showCreateSheet = true },
                                        icon = {
                                            Icon(
                                                imageVector = Icons.Rounded.Add,
                                                contentDescription = strings.navCreate
                                            )
                                        },
                                        label = {
                                            Text(
                                                text = strings.navCreate,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                    )
                                }
                            }
                        }
                    ) { innerPadding ->
                        Box(modifier = Modifier.fillMaxSize()) {
                            MwlDestinationHost(
                                currentRoute = currentRoute,
                                activeTab = activeTab,
                                viewModel = viewModel,
                                contentPadding = innerPadding,
                                showHomeAccountAvatar = true,
                                onOpenAccountDrawer = openAccountDrawer
                            )
                            StatusBarScrim(
                                fadeBelowBar = currentRoute == null,
                                modifier = Modifier.align(Alignment.TopCenter)
                            )
                        }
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
                            ),
                            header = {
                                Box(
                                    modifier = Modifier
                                        .size(48.dp)
                                        .clip(CircleShape)
                                        .clickable(onClick = openAccountDrawer)
                                        .semantics { contentDescription = strings.openAccountMenu },
                                    contentAlignment = Alignment.Center
                                ) {
                                    UserInitialAvatar(
                                        username = session?.username.orEmpty(),
                                        size = 36.dp
                                    )
                                }
                            }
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
                            NavigationRailItem(
                                selected = false,
                                onClick = { showCreateSheet = true },
                                icon = {
                                    Icon(
                                        imageVector = Icons.Rounded.Add,
                                        contentDescription = strings.navCreate
                                    )
                                },
                                label = {
                                    Text(
                                        text = strings.navCreate,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                            )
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
                                contentPadding = wideContentPadding,
                                showHomeAccountAvatar = false,
                                onOpenAccountDrawer = openAccountDrawer
                            )

                            StatusBarScrim(
                                fadeBelowBar = currentRoute == null,
                                modifier = Modifier.align(Alignment.TopCenter)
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

        if (showCreateSheet) {
            CreateActionSheet(
                onDismiss = { showCreateSheet = false },
                onCreatePlaylist = {
                    showCreateSheet = false
                    showCreatePlaylistFromSheet = true
                },
                onStartRadio = {
                    showCreateSheet = false
                    viewModel.startRadio()
                },
                onSyncLibrary = {
                    showCreateSheet = false
                    viewModel.syncLibrary()
                }
            )
        }

        if (showCreatePlaylistFromSheet) {
            CreateEditPlaylistDialog(
                isEdit = false,
                onDismiss = { showCreatePlaylistFromSheet = false },
                onConfirm = { name, description ->
                    viewModel.createPlaylist(name, description)
                    showCreatePlaylistFromSheet = false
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

private fun formatSyncTimestamp(iso: String?): String? {
    val trimmed = iso?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return trimmed.replace('T', ' ').substringBefore('.').removeSuffix("Z").take(16)
}

@Composable
private fun UserInitialAvatar(
    username: String,
    size: Dp,
    modifier: Modifier = Modifier
) {
    val colorScheme = MaterialTheme.colorScheme
    val initial = remember(username) {
        username.trim().firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "M"
    }
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(
                Brush.linearGradient(
                    colors = listOf(colorScheme.primary, colorScheme.secondary)
                )
            ),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = initial,
            style = MaterialTheme.typography.titleMedium.copy(
                fontSize = (size.value * 0.44f).sp,
                fontWeight = FontWeight.Bold
            ),
            color = colorScheme.onPrimary,
            maxLines = 1
        )
    }
}

@Composable
private fun AccountDrawerContent(
    username: String,
    serverUrl: String,
    appVersion: String,
    isSyncing: Boolean,
    lastSyncAt: String?,
    recentTracks: List<com.mwl.music.data.TrackDto>,
    resolveCoverUrl: (com.mwl.music.data.TrackDto) -> String?,
    onOpenSettings: () -> Unit,
    onSyncNow: () -> Unit,
    onOpenStats: () -> Unit,
    onOpenRecentlyPlayed: () -> Unit,
    onOpenDownloads: () -> Unit,
    onPlayRecent: (Int) -> Unit
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val extendedColors = MwlThemeTokens.extendedColors
    val displayName = username.trim().ifEmpty { strings.appName }
    val syncSubtitle = formatSyncTimestamp(lastSyncAt)?.let { "${strings.lastSynced}: $it" }
        ?: strings.neverSynced
    val previewRecent = recentTracks.take(4)
    val isCleartext = remember(serverUrl) { MwlApiClient.isCleartextServer(serverUrl) }

    ModalDrawerSheet(
        modifier = Modifier.widthIn(max = 328.dp),
        drawerContainerColor = colorScheme.surfaceContainerLow,
        drawerContentColor = colorScheme.onSurface,
        windowInsets = WindowInsets(0, 0, 0, 0)
    ) {
        Column(
            modifier = Modifier
                .fillMaxHeight()
                .verticalScroll(rememberScrollState())
                .systemBarsPadding()
                .padding(bottom = 16.dp)
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 68.dp)
                    .clickable(onClick = onOpenSettings)
                    .padding(horizontal = 20.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                UserInitialAvatar(
                    username = displayName,
                    size = 48.dp
                )
                Spacer(modifier = Modifier.width(14.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = displayName,
                        style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                        color = colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = strings.viewAccountAndSettings,
                        style = MaterialTheme.typography.bodySmall,
                        color = colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }

            HorizontalDivider(color = colorScheme.outlineVariant)

            Surface(
                onClick = onSyncNow,
                enabled = !isSyncing,
                shape = RoundedCornerShape(14.dp),
                color = colorScheme.surfaceContainerHigh,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp)
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 60.dp)
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(colorScheme.primaryContainer),
                        contentAlignment = Alignment.Center
                    ) {
                        if (isSyncing) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(20.dp),
                                color = colorScheme.onPrimaryContainer,
                                strokeWidth = 2.dp
                            )
                        } else {
                            Icon(
                                imageVector = Icons.Rounded.Sync,
                                contentDescription = null,
                                tint = colorScheme.onPrimaryContainer,
                                modifier = Modifier.size(22.dp)
                            )
                        }
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = if (isSyncing) strings.syncing else strings.syncLibraryNow,
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = colorScheme.onSurface,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = syncSubtitle,
                            style = MaterialTheme.typography.bodySmall,
                            color = colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }

            DrawerMenuRow(
                icon = Icons.AutoMirrored.Rounded.ShowChart,
                label = strings.statsTitle,
                onClick = onOpenStats
            )
            DrawerMenuRow(
                icon = Icons.Rounded.History,
                label = strings.recentlyPlayed,
                onClick = onOpenRecentlyPlayed
            )
            DrawerMenuRow(
                icon = Icons.Rounded.DownloadDone,
                label = strings.libraryTabDownloads,
                onClick = onOpenDownloads
            )
            DrawerMenuRow(
                icon = Icons.Rounded.Settings,
                label = strings.settingsAndPrivacy,
                onClick = onOpenSettings
            )

            if (previewRecent.isNotEmpty()) {
                HorizontalDivider(
                    modifier = Modifier.padding(vertical = 8.dp),
                    color = colorScheme.outlineVariant
                )
                Text(
                    text = strings.recentlyPlayed,
                    style = MaterialTheme.typography.labelLarge,
                    color = colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp)
                )
                previewRecent.forEachIndexed { index, track ->
                    val title = track.title.ifBlank { strings.untitledTrack }
                    val artist = track.artistName.ifBlank { strings.unknownArtist }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .clickable { onPlayRecent(index) }
                            .padding(horizontal = 20.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        TrackArtwork(
                            imageUrl = resolveCoverUrl(track),
                            title = title,
                            size = 36.dp,
                            cornerRadius = 6.dp
                        )
                        Spacer(modifier = Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = title,
                                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                                color = colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                text = artist,
                                style = MaterialTheme.typography.bodySmall,
                                color = colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(12.dp))
            HorizontalDivider(color = colorScheme.outlineVariant)
            Spacer(modifier = Modifier.height(12.dp))

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                if (isCleartext) {
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = extendedColors.warningBg
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.WarningAmber,
                                contentDescription = null,
                                tint = extendedColors.warningContent,
                                modifier = Modifier.size(16.dp)
                            )
                            Text(
                                text = strings.cleartextHttpWarning,
                                style = MaterialTheme.typography.labelSmall,
                                color = extendedColors.warningContent
                            )
                        }
                    }
                }
                Text(
                    text = serverUrl.trimEnd('/'),
                    style = MaterialTheme.typography.bodySmall,
                    color = colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = "v$appVersion",
                    style = MaterialTheme.typography.labelSmall,
                    color = colorScheme.onSurfaceVariant.copy(alpha = 0.8f)
                )
            }
        }
    }
}

@Composable
private fun DrawerMenuRow(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(24.dp)
        )
        Spacer(modifier = Modifier.width(16.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CreateActionSheet(
    onDismiss: () -> Unit,
    onCreatePlaylist: () -> Unit,
    onStartRadio: () -> Unit,
    onSyncLibrary: () -> Unit
) {
    val strings = LocalStrings.current
    val colorScheme = MaterialTheme.colorScheme
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colorScheme.surfaceContainerHigh,
        contentColor = colorScheme.onSurface
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(bottom = 12.dp)
        ) {
            Text(
                text = strings.createSheetTitle,
                style = MaterialTheme.typography.titleLarge,
                color = colorScheme.onSurface,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp)
            )
            HorizontalDivider(color = colorScheme.outlineVariant)
            Spacer(modifier = Modifier.height(4.dp))

            CreateSheetRow(
                icon = Icons.AutoMirrored.Rounded.PlaylistAdd,
                title = strings.newPlaylist,
                subtitle = strings.createPlaylistSubtitle,
                onClick = onCreatePlaylist
            )
            CreateSheetRow(
                icon = Icons.Rounded.Radio,
                title = strings.startRadio,
                subtitle = strings.startRadioSubtitle,
                onClick = onStartRadio
            )
            CreateSheetRow(
                icon = Icons.Rounded.Sync,
                title = strings.syncLibraryNow,
                subtitle = strings.syncLibrarySubtitle,
                onClick = onSyncLibrary
            )
        }
    }
}

@Composable
private fun CreateSheetRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit
) {
    val colorScheme = MaterialTheme.colorScheme
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(44.dp)
                .clip(CircleShape)
                .background(colorScheme.surfaceContainerHighest),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = colorScheme.onSurface,
                modifier = Modifier.size(22.dp)
            )
        }
        Spacer(modifier = Modifier.width(14.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun StatusBarScrim(
    fadeBelowBar: Boolean,
    modifier: Modifier = Modifier
) {
    val statusTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    if (statusTop <= 0.dp) return
    val bg = MaterialTheme.colorScheme.background
    Column(modifier = modifier.fillMaxWidth()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(statusTop)
                .background(bg)
        )
        if (fadeBelowBar) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(10.dp)
                    .background(
                        Brush.verticalGradient(
                            colors = listOf(bg, Color.Transparent)
                        )
                    )
            )
        }
    }
}

@Composable
private fun MwlDestinationHost(
    currentRoute: DetailRoute?,
    activeTab: TopLevelTab,
    viewModel: MainViewModel,
    contentPadding: PaddingValues,
    showHomeAccountAvatar: Boolean,
    onOpenAccountDrawer: () -> Unit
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
            is DetailRoute.Settings -> SettingsScreen(
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            is DetailRoute.RecentlyPlayed -> RecentlyPlayedScreen(
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            TopLevelTab.HOME -> HomeScreen(
                viewModel = viewModel,
                contentPadding = contentPadding,
                showAccountAvatar = showHomeAccountAvatar,
                onOpenAccountDrawer = onOpenAccountDrawer
            )
            TopLevelTab.SEARCH -> SearchScreen(
                viewModel = viewModel,
                contentPadding = contentPadding
            )
            TopLevelTab.LIBRARY -> LibraryScreen(
                viewModel = viewModel,
                contentPadding = contentPadding
            )
        }
    }
}
