package com.mwl.music.ui

import android.content.ComponentName
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.LibraryMusic
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.QueueMusic
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.mwl.music.MwlApplication
import com.mwl.music.data.PlaylistDto
import com.mwl.music.data.TrackDto
import com.mwl.music.player.MwlPlaybackService
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as MwlApplication
        setContent {
            MwlTheme {
                MwlRootScreen(app)
            }
        }
    }
}

private enum class Tab(val label: String) {
    TRACKS("Tracks"),
    LIKED("Liked"),
    PLAYLISTS("Playlists"),
    SETTINGS("Settings")
}

@Composable
private fun MwlRootScreen(app: MwlApplication) {
    val scope = rememberCoroutineScope()
    var isSignedIn by remember { mutableStateOf(app.tokenStore.get() != null) }

    if (!isSignedIn) {
        AuthScreen(
            initialUrl = app.apiClient.baseUrl.trimEnd('/'),
            onSubmit = { url, user, pass, invite ->
                app.apiClient.baseUrl = url
                val device = "${Build.MANUFACTURER} ${Build.MODEL}"
                if (invite.isNullOrBlank()) {
                    app.apiClient.login(user, pass, device)
                } else {
                    app.apiClient.registerWithInvite(invite, user, pass, device)
                }
                isSignedIn = true
            }
        )
        return
    }

    var activeTab by remember { mutableStateOf(Tab.TRACKS) }
    var tracks by remember { mutableStateOf<List<TrackDto>>(emptyList()) }
    var playlists by remember { mutableStateOf<List<PlaylistDto>>(emptyList()) }
    var searchQuery by remember { mutableStateOf("") }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var controller by remember { mutableStateOf<MediaController?>(null) }
    var isPlaying by remember { mutableStateOf(false) }
    var currentTitle by remember { mutableStateOf<String?>(null) }
    var currentArtist by remember { mutableStateOf<String?>(null) }

    DisposableEffect(app) {
        val token = SessionToken(app, ComponentName(app, MwlPlaybackService::class.java))
        val future = MediaController.Builder(app, token).buildAsync()
        val listener = object : Player.Listener {
            override fun onIsPlayingChanged(playing: Boolean) {
                isPlaying = playing
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                currentTitle = mediaItem?.mediaMetadata?.title?.toString()
                currentArtist = mediaItem?.mediaMetadata?.artist?.toString()
            }
        }
        future.addListener({
            val c = runCatching { future.get() }.getOrNull() ?: return@addListener
            c.addListener(listener)
            controller = c
            isPlaying = c.isPlaying
            currentTitle = c.currentMediaItem?.mediaMetadata?.title?.toString()
            currentArtist = c.currentMediaItem?.mediaMetadata?.artist?.toString()
        }, ContextCompat.getMainExecutor(app))

        onDispose {
            controller?.removeListener(listener)
            MediaController.releaseFuture(future)
        }
    }

    LaunchedEffect(activeTab, searchQuery) {
        errorMsg = null
        runCatching {
            when (activeTab) {
                Tab.TRACKS -> {
                    tracks = if (searchQuery.isBlank()) {
                        app.apiClient.getTracks(likedOnly = false)
                    } else {
                        app.apiClient.search(searchQuery.trim()).tracks
                    }
                }
                Tab.LIKED -> tracks = app.apiClient.getTracks(likedOnly = true)
                Tab.PLAYLISTS -> playlists = app.apiClient.getPlaylists()
                Tab.SETTINGS -> Unit
            }
        }.onFailure { errorMsg = it.message }
    }

    Scaffold(
        bottomBar = {
            Column {
                if (currentTitle != null) {
                    MiniPlayerBar(
                        title = currentTitle.orEmpty(),
                        artist = currentArtist.orEmpty(),
                        isPlaying = isPlaying,
                        onPrev = { controller?.seekToPrevious() },
                        onPlayPause = {
                            controller?.let { if (it.isPlaying) it.pause() else it.play() }
                        },
                        onNext = { controller?.seekToNext() }
                    )
                }
                NavigationBar {
                    NavigationBarItem(
                        selected = activeTab == Tab.TRACKS,
                        onClick = { activeTab = Tab.TRACKS },
                        icon = { Icon(Icons.Filled.LibraryMusic, contentDescription = null) },
                        label = { Text(Tab.TRACKS.label) }
                    )
                    NavigationBarItem(
                        selected = activeTab == Tab.LIKED,
                        onClick = { activeTab = Tab.LIKED },
                        icon = { Icon(Icons.Filled.Favorite, contentDescription = null) },
                        label = { Text(Tab.LIKED.label) }
                    )
                    NavigationBarItem(
                        selected = activeTab == Tab.PLAYLISTS,
                        onClick = { activeTab = Tab.PLAYLISTS },
                        icon = { Icon(Icons.Filled.QueueMusic, contentDescription = null) },
                        label = { Text(Tab.PLAYLISTS.label) }
                    )
                    NavigationBarItem(
                        selected = activeTab == Tab.SETTINGS,
                        onClick = { activeTab = Tab.SETTINGS },
                        icon = { Icon(Icons.Filled.Settings, contentDescription = null) },
                        label = { Text(Tab.SETTINGS.label) }
                    )
                }
            }
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp)
        ) {
            Spacer(Modifier.height(12.dp))
            Text(activeTab.label, style = MaterialTheme.typography.headlineSmall)
            errorMsg?.let {
                Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 6.dp))
            }
            Spacer(Modifier.height(8.dp))

            when (activeTab) {
                Tab.TRACKS, Tab.LIKED -> {
                    if (activeTab == Tab.TRACKS) {
                        OutlinedTextField(
                            value = searchQuery,
                            onValueChange = { searchQuery = it },
                            placeholder = { Text("Search tracks...") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(Modifier.height(8.dp))
                    }
                    LazyColumn(modifier = Modifier.fillMaxSize()) {
                        itemsIndexed(tracks, key = { _, t -> t.id }) { index, track ->
                            TrackRow(
                                track = track,
                                onClick = {
                                    val items = tracks.map { t ->
                                        MediaItem.Builder()
                                            .setMediaId(t.id)
                                            .setUri(app.apiClient.streamUrl(t.id))
                                            .setMediaMetadata(
                                                MediaMetadata.Builder()
                                                    .setTitle(t.title)
                                                    .setArtist(t.artistName)
                                                    .setAlbumTitle(t.albumTitle)
                                                    .build()
                                            )
                                            .build()
                                    }
                                    controller?.setMediaItems(items, index, 0L)
                                    controller?.prepare()
                                    controller?.play()
                                },
                                onToggleLike = {
                                    scope.launch {
                                        val next = !track.isLiked
                                        runCatching { app.apiClient.setLike(track.id, next) }
                                            .onSuccess {
                                                tracks = tracks.map {
                                                    if (it.id == track.id) it.copy(isLiked = next) else it
                                                }
                                            }
                                            .onFailure { errorMsg = it.message }
                                    }
                                }
                            )
                            HorizontalDivider()
                        }
                    }
                }
                Tab.PLAYLISTS -> {
                    LazyColumn(modifier = Modifier.fillMaxSize()) {
                        itemsIndexed(playlists, key = { _, p -> p.id }) { _, p ->
                            Column(modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp)) {
                                Text(p.name, style = MaterialTheme.typography.titleMedium)
                                Text("${p.trackCount} tracks", style = MaterialTheme.typography.bodySmall)
                            }
                            HorizontalDivider()
                        }
                    }
                }
                Tab.SETTINGS -> {
                    val session = app.tokenStore.get()
                    val cacheMb = "%.1f".format(app.offlineCache.cacheSizeBytes / (1024.0 * 1024.0))
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text("User: ${session?.username ?: "-"} (${session?.role ?: "-"})")
                        Text("Server: ${session?.serverUrl ?: app.apiClient.baseUrl}")
                        Text("Audio cache used: $cacheMb MB")
                        Button(onClick = {
                            scope.launch {
                                controller?.stop()
                                controller?.clearMediaItems()
                                app.apiClient.logout()
                                isSignedIn = false
                            }
                        }) {
                            Text("Sign Out")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AuthScreen(
    initialUrl: String,
    onSubmit: suspend (url: String, user: String, pass: String, invite: String?) -> Unit
) {
    val scope = rememberCoroutineScope()
    var url by remember { mutableStateOf(initialUrl) }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var inviteCode by remember { mutableStateOf("") }
    var isRegister by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text("MWL Music", style = MaterialTheme.typography.headlineMedium)
        Spacer(Modifier.height(16.dp))
        OutlinedTextField(value = url, onValueChange = { url = it }, label = { Text("Server URL") }, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(value = username, onValueChange = { username = it }, label = { Text("Username") }, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            value = password,
            onValueChange = { password = it },
            label = { Text("Password") },
            visualTransformation = PasswordVisualTransformation(),
            modifier = Modifier.fillMaxWidth()
        )
        if (isRegister) {
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(value = inviteCode, onValueChange = { inviteCode = it }, label = { Text("Invite Code") }, modifier = Modifier.fillMaxWidth())
        }
        error?.let {
            Spacer(Modifier.height(8.dp))
            Text(it, color = MaterialTheme.colorScheme.error)
        }
        Spacer(Modifier.height(16.dp))
        Button(
            modifier = Modifier.fillMaxWidth(),
            onClick = {
                error = null
                scope.launch {
                    runCatching { onSubmit(url, username.trim(), password, if (isRegister) inviteCode.trim() else null) }
                        .onFailure { error = it.message ?: "Authentication failed" }
                }
            }
        ) {
            Text(if (isRegister) "Create Account" else "Sign In")
        }
        TextButton(onClick = { isRegister = !isRegister }) {
            Text(if (isRegister) "Already have an account? Sign in" else "Have an invite? Register")
        }
    }
}

@Composable
private fun TrackRow(track: TrackDto, onClick: () -> Unit, onToggleLike: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(track.title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("${track.artistName} · ${track.albumTitle}", style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        IconButton(onClick = onToggleLike) {
            Icon(
                imageVector = if (track.isLiked) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                contentDescription = "Like"
            )
        }
    }
}

@Composable
private fun MiniPlayerBar(
    title: String,
    artist: String,
    isPlaying: Boolean,
    onPrev: () -> Unit,
    onPlayPause: () -> Unit,
    onNext: () -> Unit
) {
    Surface(tonalElevation = 3.dp, modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(artist, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            IconButton(onClick = onPrev) { Icon(Icons.Filled.SkipPrevious, contentDescription = "Previous") }
            IconButton(onClick = onPlayPause) {
                Icon(if (isPlaying) Icons.Filled.Pause else Icons.Filled.PlayArrow, contentDescription = "Play/Pause")
            }
            IconButton(onClick = onNext) { Icon(Icons.Filled.SkipNext, contentDescription = "Next") }
        }
    }
}
