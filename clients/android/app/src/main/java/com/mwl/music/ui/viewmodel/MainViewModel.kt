package com.mwl.music.ui.viewmodel

import android.app.Application
import androidx.compose.runtime.Immutable
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.mwl.music.MwlApplication
import com.mwl.music.data.AlbumDetailDto
import com.mwl.music.data.AlbumDto
import com.mwl.music.data.AppLanguage
import com.mwl.music.data.AppSettings
import com.mwl.music.data.AppThemeMode
import com.mwl.music.data.ArtistDetailDto
import com.mwl.music.data.ArtistDto
import com.mwl.music.data.DiscoverCapabilitiesDto
import com.mwl.music.data.ExternalAlbumDto
import com.mwl.music.data.ExternalArtistDto
import com.mwl.music.data.HomeRecommendationsDto
import com.mwl.music.data.ImportJobDto
import com.mwl.music.data.ImportTrackRequestDto
import com.mwl.music.data.LrcParser
import com.mwl.music.data.MixCardDto
import com.mwl.music.data.MwlApiClient
import com.mwl.music.data.MwlApiException
import com.mwl.music.data.ParsedLyrics
import com.mwl.music.data.PinnedTrackEntry
import com.mwl.music.data.PlaylistDetailDto
import com.mwl.music.data.PlaylistDto
import com.mwl.music.data.Romanizer
import com.mwl.music.data.SessionDto
import com.mwl.music.data.SimilarArtistsResponseDto
import com.mwl.music.data.StatsResponseDto
import com.mwl.music.data.StoredSession
import com.mwl.music.data.TrackDto
import com.mwl.music.data.TranslationAligner
import com.mwl.music.data.UserDto
import com.mwl.music.player.PlaybackUiState
import com.mwl.music.ui.i18n.MwlStrings
import com.mwl.music.ui.i18n.resolveStrings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException

enum class TopLevelTab {
    HOME,
    SEARCH,
    LIBRARY
}

enum class LibrarySubTab {
    TRACKS,
    LIKED,
    ALBUMS,
    ARTISTS,
    PLAYLISTS,
    DOWNLOADS
}

enum class SearchMode {
    LOCAL,
    ONLINE
}

sealed interface DetailRoute {
    data class AlbumDetail(val albumId: String) : DetailRoute
    data class ArtistDetail(val artistId: String) : DetailRoute
    data class PlaylistDetail(val playlistId: String) : DetailRoute
    data class MixDetail(val mix: MixCardDto) : DetailRoute
    data object Stats : DetailRoute
    data object Settings : DetailRoute
    data object RecentlyPlayed : DetailRoute
}

@Immutable
data class LyricsUiState(
    val trackId: String? = null,
    val isLoading: Boolean = false,
    val parsedLyrics: ParsedLyrics? = null,
    val source: String? = null,
    val error: String? = null,
    val translatedLines: List<String?>? = null,
    val isTranslating: Boolean = false,
    val showTranslation: Boolean = false,
    val romanizedLines: List<String?>? = null,
    val isRomanizing: Boolean = false,
    val showRomanization: Boolean = false,
    val needsRomanization: Boolean = false
)

@Immutable
data class HomeUiState(
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val data: HomeRecommendationsDto? = null,
    val error: String? = null
)

@Immutable
data class SearchUiState(
    val query: String = "",
    val mode: SearchMode = SearchMode.LOCAL,
    val isSearching: Boolean = false,
    val error: String? = null,
    val localTracks: List<TrackDto> = emptyList(),
    val localAlbums: List<AlbumDto> = emptyList(),
    val localArtists: List<ArtistDto> = emptyList(),
    val onlineTracks: List<TrackDto> = emptyList(),
    val onlineAlbums: List<ExternalAlbumDto> = emptyList(),
    val onlineArtists: List<ExternalArtistDto> = emptyList(),
    val trendingTracks: List<TrackDto> = emptyList(),
    val isLoadingTrending: Boolean = false,
    val trendingError: String? = null,
    val capabilities: DiscoverCapabilitiesDto? = null,
    val importJobs: List<ImportJobDto> = emptyList()
)

@Immutable
data class LibraryUiState(
    val activeSubTab: LibrarySubTab = LibrarySubTab.TRACKS,
    val isRefreshing: Boolean = false,
    val tracks: List<TrackDto> = emptyList(),
    val tracksNextCursor: String? = null,
    val tracksSort: String = "title",
    val isLoadingTracks: Boolean = false,
    val isLoadingMoreTracks: Boolean = false,
    val tracksError: String? = null,
    val likedTracks: List<TrackDto> = emptyList(),
    val likedNextCursor: String? = null,
    val isLoadingLiked: Boolean = false,
    val isLoadingMoreLiked: Boolean = false,
    val likedError: String? = null,
    val albums: List<AlbumDto> = emptyList(),
    val albumsNextCursor: String? = null,
    val albumsSort: String = "title",
    val isLoadingAlbums: Boolean = false,
    val isLoadingMoreAlbums: Boolean = false,
    val albumsError: String? = null,
    val artists: List<ArtistDto> = emptyList(),
    val artistsNextCursor: String? = null,
    val isLoadingArtists: Boolean = false,
    val isLoadingMoreArtists: Boolean = false,
    val artistsError: String? = null,
    val isLoadingPlaylists: Boolean = false,
    val playlistsError: String? = null,
    val downloads: List<PinnedTrackEntry> = emptyList(),
    val isLoadingDownloads: Boolean = false
)

@Immutable
data class DetailUiState(
    val albumId: String? = null,
    val albumDetail: AlbumDetailDto? = null,
    val isLoadingAlbum: Boolean = false,
    val albumError: String? = null,
    val artistId: String? = null,
    val artistDetail: ArtistDetailDto? = null,
    val similarArtists: SimilarArtistsResponseDto? = null,
    val isLoadingArtist: Boolean = false,
    val artistError: String? = null,
    val playlistId: String? = null,
    val playlistDetail: PlaylistDetailDto? = null,
    val isLoadingPlaylist: Boolean = false,
    val playlistError: String? = null,
    val activeMix: MixCardDto? = null,
    val mixTracks: List<TrackDto> = emptyList(),
    val isLoadingMix: Boolean = false,
    val mixError: String? = null
)

@Immutable
data class StatsUiState(
    val range: String = "30d",
    val isLoading: Boolean = false,
    val stats: StatsResponseDto? = null,
    val error: String? = null
)

@Immutable
data class SettingsUiState(
    val user: UserDto? = null,
    val sessions: List<SessionDto> = emptyList(),
    val isLoadingSessions: Boolean = false,
    val sessionsError: String? = null,
    val isSyncing: Boolean = false,
    val lastSyncAt: String? = null,
    val audioCacheBytes: Long = 0L,
    val pinnedBytes: Long = 0L,
    val appVersion: String = "2.0.0"
)

@OptIn(FlowPreview::class)
class MainViewModel(application: Application) : AndroidViewModel(application) {
    val app: MwlApplication = application as MwlApplication

    val session: StateFlow<StoredSession?> = app.tokenStore.sessionFlow
    val settings: StateFlow<AppSettings> = app.settingsStore.settingsFlow
    val playbackState: StateFlow<PlaybackUiState> = app.playbackManager.state
    val pinnedTrackIds: StateFlow<Set<String>> = app.offlineStore.pinnedTrackIdsFlow

    private val _activeTab = MutableStateFlow(TopLevelTab.HOME)
    val activeTab: StateFlow<TopLevelTab> = _activeTab.asStateFlow()

    private val _backStack = MutableStateFlow<List<DetailRoute>>(emptyList())
    val backStack: StateFlow<List<DetailRoute>> = _backStack.asStateFlow()

    private val _isOfflineMode = MutableStateFlow(false)
    val isOfflineMode: StateFlow<Boolean> = _isOfflineMode.asStateFlow()

    private val _snackbarEvents = MutableSharedFlow<String>(extraBufferCapacity = 16)
    val snackbarEvents: SharedFlow<String> = _snackbarEvents.asSharedFlow()

    private val _lyricsState = MutableStateFlow(LyricsUiState())
    val lyricsState: StateFlow<LyricsUiState> = _lyricsState.asStateFlow()

    private val _pinningTrackIds = MutableStateFlow<Map<String, Float>>(emptyMap())
    val pinningTrackIds: StateFlow<Map<String, Float>> = _pinningTrackIds.asStateFlow()

    private val _playlists = MutableStateFlow<List<PlaylistDto>>(emptyList())
    val playlists: StateFlow<List<PlaylistDto>> = _playlists.asStateFlow()

    private val _isNowPlayingVisible = MutableStateFlow(false)
    val isNowPlayingVisible: StateFlow<Boolean> = _isNowPlayingVisible.asStateFlow()

    private val _activeTrackForActions = MutableStateFlow<TrackDto?>(null)
    val activeTrackForActions: StateFlow<TrackDto?> = _activeTrackForActions.asStateFlow()

    private val _trackPendingPlaylistAdd = MutableStateFlow<TrackDto?>(null)
    val trackPendingPlaylistAdd: StateFlow<TrackDto?> = _trackPendingPlaylistAdd.asStateFlow()

    private val _isQueueSheetVisible = MutableStateFlow(false)
    val isQueueSheetVisible: StateFlow<Boolean> = _isQueueSheetVisible.asStateFlow()

    private val _isSleepTimerSheetVisible = MutableStateFlow(false)
    val isSleepTimerSheetVisible: StateFlow<Boolean> = _isSleepTimerSheetVisible.asStateFlow()

    private val _showSaveQueueDialog = MutableStateFlow(false)
    val showSaveQueueDialog: StateFlow<Boolean> = _showSaveQueueDialog.asStateFlow()

    private val _homeState = MutableStateFlow(HomeUiState())
    val homeState: StateFlow<HomeUiState> = _homeState.asStateFlow()

    private val _searchState = MutableStateFlow(SearchUiState())
    val searchState: StateFlow<SearchUiState> = _searchState.asStateFlow()

    private val _libraryState = MutableStateFlow(LibraryUiState())
    val libraryState: StateFlow<LibraryUiState> = _libraryState.asStateFlow()

    private val _detailState = MutableStateFlow(DetailUiState())
    val detailState: StateFlow<DetailUiState> = _detailState.asStateFlow()

    private val _statsState = MutableStateFlow(StatsUiState())
    val statsState: StateFlow<StatsUiState> = _statsState.asStateFlow()

    private val _settingsUiState = MutableStateFlow(
        SettingsUiState(appVersion = readAppVersionName())
    )
    val settingsUiState: StateFlow<SettingsUiState> = _settingsUiState.asStateFlow()

    private val searchQueryFlow = MutableStateFlow("")
    private val searchModeFlow = MutableStateFlow(SearchMode.LOCAL)

    private var lastLoadedSessionKey: String? = null
    private var importPollingJob: Job? = null
    private var lyricsJob: Job? = null
    private var translateJob: Job? = null
    private var romanizeJob: Job? = null
    private var homeLoadedOnce = false
    private var libraryTracksLoaded = false
    private var libraryLikedLoaded = false
    private var libraryAlbumsLoaded = false
    private var libraryArtistsLoaded = false
    private var libraryPlaylistsLoaded = false
    private var discoverLoadedOnce = false

    init {
        observeSessionChanges()
        observeSearchInputs()
        observeCurrentTrackForLyrics()
        observePinnedIdsForDownloads()
    }

    private fun currentStrings(): MwlStrings = resolveStrings(settings.value.language)

    fun emitSnackbar(message: String) {
        if (message.isNotBlank()) {
            _snackbarEvents.tryEmit(message)
        }
    }

    // --- Observers ---

    private fun observeSessionChanges() {
        viewModelScope.launch {
            session.collectLatest { current ->
                if (current == null) {
                    resetOnSessionCleared()
                    return@collectLatest
                }
                val sessionKey = "${current.serverUrl}|${current.username}"
                if (sessionKey != lastLoadedSessionKey) {
                    lastLoadedSessionKey = sessionKey
                    runCatching {
                        app.apiClient.baseUrl = MwlApiClient.normalizeBaseUrl(current.serverUrl)
                    }
                    bootstrapSignedInData()
                }
            }
        }
    }

    private fun resetOnSessionCleared() {
        lastLoadedSessionKey = null
        importPollingJob?.cancel()
        importPollingJob = null
        lyricsJob?.cancel()
        translateJob?.cancel()
        romanizeJob?.cancel()
        homeLoadedOnce = false
        libraryTracksLoaded = false
        libraryLikedLoaded = false
        libraryAlbumsLoaded = false
        libraryArtistsLoaded = false
        libraryPlaylistsLoaded = false
        discoverLoadedOnce = false
        _activeTab.value = TopLevelTab.HOME
        _backStack.value = emptyList()
        _isOfflineMode.value = false
        _isNowPlayingVisible.value = false
        _activeTrackForActions.value = null
        _trackPendingPlaylistAdd.value = null
        _isQueueSheetVisible.value = false
        _isSleepTimerSheetVisible.value = false
        _showSaveQueueDialog.value = false
        _playlists.value = emptyList()
        _lyricsState.value = LyricsUiState()
        _pinningTrackIds.value = emptyMap()
        _homeState.value = HomeUiState()
        _searchState.value = SearchUiState()
        _libraryState.value = LibraryUiState()
        _detailState.value = DetailUiState()
        _statsState.value = StatsUiState()
        _settingsUiState.value = SettingsUiState(appVersion = readAppVersionName())
        searchQueryFlow.value = ""
        searchModeFlow.value = SearchMode.LOCAL
    }

    private fun bootstrapSignedInData() {
        viewModelScope.launch {
            // Hydrate offline mirror quickly before network completes.
            val cachedPlaylists = withContext(Dispatchers.IO) { app.offlineStore.getMirroredPlaylists() }
            if (cachedPlaylists.isNotEmpty()) {
                _playlists.value = cachedPlaylists
            }
            val cachedSync = withContext(Dispatchers.IO) { app.offlineStore.getLastSyncAt() }
            val pinnedBytes = withContext(Dispatchers.IO) { app.offlineStore.getPinnedBytes() }
            val cacheBytes = withContext(Dispatchers.IO) { app.offlineCache.cacheSizeBytes }
            _settingsUiState.update {
                it.copy(
                    lastSyncAt = cachedSync,
                    pinnedBytes = pinnedBytes,
                    audioCacheBytes = cacheBytes
                )
            }
            loadHome(isRefresh = false)
            refreshPlaylistsSilent()
            refreshDownloads()
            // Silently replay pending offline ops in the background if connected.
            launch(Dispatchers.IO) {
                runCatching { app.offlineStore.replayPendingOps(app.apiClient) }
            }
        }
    }

    private fun observeSearchInputs() {
        viewModelScope.launch {
            combine(searchQueryFlow, searchModeFlow) { q, mode -> q to mode }
                .debounce { (q, _) -> if (q.isBlank()) 0L else 300L }
                .collectLatest { (query, mode) ->
                    if (session.value == null) return@collectLatest
                    performSearch(query, mode)
                }
        }
    }

    private fun observeCurrentTrackForLyrics() {
        viewModelScope.launch {
            playbackState
                .distinctUntilChangedBy { it.currentTrack?.resolvedId }
                .collectLatest { state ->
                    val track = state.currentTrack
                    if (track == null) {
                        lyricsJob?.cancel()
                        translateJob?.cancel()
                        romanizeJob?.cancel()
                        _lyricsState.value = LyricsUiState()
                    } else {
                        loadLyricsForTrack(track, forceRefresh = false)
                    }
                }
        }
    }

    private fun observePinnedIdsForDownloads() {
        viewModelScope.launch {
            pinnedTrackIds.collectLatest {
                if (session.value != null) {
                    refreshDownloads()
                    refreshStorageStats()
                }
            }
        }
    }

    // --- Navigation & Sheet Controls ---

    fun selectTab(tab: TopLevelTab) {
        if (_activeTab.value == tab) {
            _backStack.value = emptyList()
        } else {
            _activeTab.value = tab
            _backStack.value = emptyList()
        }
        when (tab) {
            TopLevelTab.HOME -> if (!homeLoadedOnce) loadHome(isRefresh = false)
            TopLevelTab.SEARCH -> {
                if (!discoverLoadedOnce) {
                    discoverLoadedOnce = true
                    refreshDiscoverMetadata()
                }
                if (_searchState.value.mode == SearchMode.ONLINE &&
                    _searchState.value.query.isBlank() &&
                    _searchState.value.trendingTracks.isEmpty()
                ) {
                    refreshTrending()
                }
                refreshImportJobs()
            }
            TopLevelTab.LIBRARY -> ensureLibrarySubTabLoaded(_libraryState.value.activeSubTab)
        }
    }

    fun openDownloadsFromDrawer() {
        _isNowPlayingVisible.value = false
        _backStack.value = emptyList()
        _activeTab.value = TopLevelTab.LIBRARY
        selectLibrarySubTab(LibrarySubTab.DOWNLOADS)
    }

    fun openLikedFromHome() {
        _isNowPlayingVisible.value = false
        _backStack.value = emptyList()
        _activeTab.value = TopLevelTab.LIBRARY
        selectLibrarySubTab(LibrarySubTab.LIKED)
    }

    fun openRoute(route: DetailRoute) {
        _isNowPlayingVisible.value = false
        _backStack.update { current ->
            if (current.lastOrNull() == route) current else current + route
        }
        when (route) {
            is DetailRoute.AlbumDetail -> loadAlbumDetail(route.albumId)
            is DetailRoute.ArtistDetail -> loadArtistDetail(route.artistId)
            is DetailRoute.PlaylistDetail -> loadPlaylistDetail(route.playlistId)
            is DetailRoute.MixDetail -> loadMixDetail(route.mix)
            DetailRoute.Stats -> loadStats(_statsState.value.range)
            DetailRoute.Settings -> refreshSettingsData()
            DetailRoute.RecentlyPlayed -> if (_homeState.value.data == null) loadHome(isRefresh = false)
        }
    }

    fun popBackStack(): Boolean {
        val current = _backStack.value
        if (current.isEmpty()) return false
        _backStack.value = current.dropLast(1)
        return true
    }

    fun handleBack(): Boolean {
        if (_isNowPlayingVisible.value) {
            _isNowPlayingVisible.value = false
            return true
        }
        if (popBackStack()) {
            return true
        }
        if (_activeTab.value != TopLevelTab.HOME) {
            _activeTab.value = TopLevelTab.HOME
            return true
        }
        return false
    }

    fun showNowPlaying(visible: Boolean) {
        _isNowPlayingVisible.value = visible
    }

    fun openTrackActions(track: TrackDto?) {
        _activeTrackForActions.value = track
    }

    fun openPlaylistPicker(track: TrackDto?) {
        _trackPendingPlaylistAdd.value = track
        if (track != null && _playlists.value.isEmpty()) {
            viewModelScope.launch { refreshPlaylistsSilent() }
        }
    }

    fun showQueueSheet(visible: Boolean) {
        _isQueueSheetVisible.value = visible
    }

    fun showSleepTimerSheet(visible: Boolean) {
        _isSleepTimerSheetVisible.value = visible
    }

    fun showSaveQueueAsPlaylistDialog(visible: Boolean) {
        _showSaveQueueDialog.value = visible
    }

    // --- Cover URL Resolution ---

    fun resolveTrackCoverUrl(track: TrackDto, size: String = "thumb"): String? =
        runCatching { app.apiClient.resolveCoverUrl(track, size) }.getOrNull()

    fun resolveAlbumCoverUrl(albumId: String, coverHash: String? = null, size: String = "thumb"): String? =
        if (!coverHash.isNullOrBlank() || albumId.isNotBlank()) {
            runCatching { app.apiClient.albumCoverUrl(albumId, size) }.getOrNull()
        } else {
            null
        }

    fun resolveArtistIdCoverUrl(artistId: String, size: String = "thumb"): String? =
        artistId.takeIf { it.isNotBlank() }?.let {
            runCatching { app.apiClient.artistCoverUrl(it, size) }.getOrNull()
        }

    fun resolveArtistCoverUrl(artist: ArtistDto, size: String = "thumb"): String? {
        if (!artist.coverHash.isNullOrBlank()) {
            return runCatching { app.apiClient.artistCoverUrl(artist.id, size) }.getOrNull()
        }
        val raw = artist.thumbUrl?.takeIf { it.isNotBlank() }
        if (raw != null) {
            return resolveExternalCoverUrl(raw)
        }
        return runCatching { app.apiClient.artistCoverUrl(artist.id, size) }.getOrNull()
    }

    fun resolveArtistBannerUrl(detail: ArtistDetailDto): String? {
        val banner = detail.bannerUrl?.takeIf { it.isNotBlank() }
        if (banner != null) return resolveExternalCoverUrl(banner)
        val thumb = detail.thumbUrl?.takeIf { it.isNotBlank() }
        if (thumb != null) return resolveExternalCoverUrl(thumb)
        if (!detail.coverHash.isNullOrBlank()) {
            return runCatching { app.apiClient.artistCoverUrl(detail.id, "full") }.getOrNull()
        }
        return null
    }

    fun resolveMixCoverUrl(mix: MixCardDto): String? {
        val raw = mix.coverUrl?.takeIf { it.isNotBlank() }
        if (raw != null) return resolveExternalCoverUrl(raw)
        val firstTrack = mix.tracks.firstOrNull()
        if (firstTrack != null) return resolveTrackCoverUrl(firstTrack, "full")
        return null
    }

    fun resolveExternalCoverUrl(rawUrl: String?): String? {
        val trimmed = rawUrl?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        return runCatching {
            if (trimmed.startsWith("/")) {
                app.apiClient.baseUrl.trimEnd('/') + trimmed
            } else {
                app.apiClient.discoverCoverUrl(trimmed)
            }
        }.getOrNull()
    }

    // --- Playback Actions ---

    fun playTracks(tracks: List<TrackDto>, startIndex: Int, sourceContext: String? = null) {
        if (tracks.isEmpty()) return
        val safeIndex = startIndex.coerceIn(0, tracks.lastIndex)
        app.playbackManager.playTracks(tracks, safeIndex, sourceContext)
    }

    fun playTrackNext(track: TrackDto) {
        app.playbackManager.playTrackNext(track)
        emitSnackbar(currentStrings().playingNext)
    }

    fun addToQueue(track: TrackDto) {
        app.playbackManager.addToQueue(track)
        emitSnackbar(currentStrings().addedToQueue)
    }

    fun startRadio(trackId: String? = null, artistId: String? = null) {
        viewModelScope.launch {
            val strings = currentStrings()
            try {
                val radio = app.apiClient.getRadio(
                    trackId = trackId,
                    artistId = artistId,
                    limit = 30,
                    includeExternal = settings.value.includeExternalRecs
                )
                if (radio.tracks.isEmpty()) {
                    emitSnackbar(strings.searchNoResultsTitle)
                    return@launch
                }
                _isOfflineMode.value = false
                app.playbackManager.playTracks(radio.tracks, 0, "radio")
                emitSnackbar(strings.radioStarted)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    // --- Like / Pin ---

    fun toggleLike(track: TrackDto) {
        val strings = currentStrings()
        val localId = track.localTrackId
        val targetId = if (track.isExternal && !localId.isNullOrBlank()) {
            localId
        } else {
            track.resolvedId
        }
        if (targetId.isBlank()) return
        if (track.isExternal && localId.isNullOrBlank()) {
            emitSnackbar(strings.importToLibrary)
            return
        }

        val previousLiked = track.isLiked
        val newLiked = !previousLiked

        applyLikeStateLocally(targetId, newLiked)

        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                app.offlineStore.updateTrackLikeLocal(targetId, newLiked)
            }
            try {
                app.apiClient.setLike(targetId, newLiked)
                _isOfflineMode.value = false
                emitSnackbar(if (newLiked) strings.trackLiked else strings.trackUnliked)
            } catch (err: CancellationException) {
                throw err
            } catch (err: MwlApiException) {
                if (err.statusCode in 400..499 && err.statusCode != 408 && err.statusCode != 429) {
                    applyLikeStateLocally(targetId, previousLiked)
                    withContext(Dispatchers.IO) {
                        app.offlineStore.updateTrackLikeLocal(targetId, previousLiked)
                    }
                    emitSnackbar(friendlyErrorMessage(err, strings))
                } else {
                    withContext(Dispatchers.IO) {
                        app.offlineStore.enqueuePendingLike(targetId, newLiked)
                    }
                    _isOfflineMode.value = true
                    emitSnackbar(strings.offlineActionQueued)
                }
            } catch (_: IOException) {
                withContext(Dispatchers.IO) {
                    app.offlineStore.enqueuePendingLike(targetId, newLiked)
                }
                _isOfflineMode.value = true
                emitSnackbar(strings.offlineActionQueued)
            }
        }
    }

    private fun applyLikeStateLocally(trackId: String, liked: Boolean) {
        app.playbackManager.updateTrackLikeState(trackId, liked)
        if (_activeTrackForActions.value?.resolvedId == trackId) {
            _activeTrackForActions.update { it?.copy(isLiked = liked) }
        }

        fun patch(list: List<TrackDto>): List<TrackDto> =
            list.map { if (it.resolvedId == trackId || it.localTrackId == trackId) it.copy(isLiked = liked) else it }

        _homeState.update { state ->
            val data = state.data ?: return@update state
            state.copy(
                data = data.copy(
                    quickPicks = patch(data.quickPicks),
                    recentlyPlayed = patch(data.recentlyPlayed),
                    recommendedTracks = patch(data.recommendedTracks),
                    madeForYou = data.madeForYou.map { mix -> mix.copy(tracks = patch(mix.tracks)) },
                    becauseYouListenedTo = data.becauseYouListenedTo?.let { bylt ->
                        bylt.copy(
                            seedTrack = bylt.seedTrack?.let { seed ->
                                if (seed.resolvedId == trackId) seed.copy(isLiked = liked) else seed
                            },
                            tracks = patch(bylt.tracks)
                        )
                    }
                )
            )
        }

        _searchState.update { state ->
            state.copy(
                localTracks = patch(state.localTracks),
                onlineTracks = patch(state.onlineTracks),
                trendingTracks = patch(state.trendingTracks)
            )
        }

        _libraryState.update { state ->
            val updatedTracks = patch(state.tracks)
            val updatedLiked = if (liked) {
                val existing = state.likedTracks.any { it.resolvedId == trackId }
                if (existing) {
                    patch(state.likedTracks)
                } else {
                    val found = updatedTracks.firstOrNull { it.resolvedId == trackId }
                    if (found != null) listOf(found) + state.likedTracks else state.likedTracks
                }
            } else {
                state.likedTracks.filterNot { it.resolvedId == trackId }
            }
            state.copy(
                tracks = updatedTracks,
                likedTracks = updatedLiked,
                downloads = state.downloads.map { entry ->
                    if (entry.track.resolvedId == trackId) entry.copy(track = entry.track.copy(isLiked = liked)) else entry
                }
            )
        }

        _detailState.update { state ->
            state.copy(
                albumDetail = state.albumDetail?.let { it.copy(tracks = patch(it.tracks)) },
                artistDetail = state.artistDetail?.let { it.copy(tracks = patch(it.tracks)) },
                playlistDetail = state.playlistDetail?.let { it.copy(tracks = patch(it.tracks)) },
                mixTracks = patch(state.mixTracks)
            )
        }
    }

    fun togglePinTrack(track: TrackDto) {
        val strings = currentStrings()
        val trackId = track.resolvedId
        if (trackId.isBlank()) return
        if (track.isExternal && track.isPreview) {
            emitSnackbar(strings.previewBadge)
            return
        }
        if (_pinningTrackIds.value.containsKey(trackId)) return

        if (pinnedTrackIds.value.contains(trackId)) {
            viewModelScope.launch {
                withContext(Dispatchers.IO) {
                    app.offlineStore.unpinTrack(trackId)
                }
                refreshStorageStats()
                emitSnackbar(strings.removedOffline)
            }
            return
        }

        viewModelScope.launch {
            _pinningTrackIds.update { it + (trackId to 0f) }
            try {
                val streamUrl = app.apiClient.resolveTrackStreamUrl(track)
                val result = app.offlineStore.downloadAndPinTrack(
                    track = track,
                    streamUrl = streamUrl,
                    httpClient = app.httpClient,
                    onProgress = { progress ->
                        _pinningTrackIds.update { map ->
                            if (map.containsKey(trackId)) map + (trackId to progress) else map
                        }
                    }
                )
                result.fold(
                    onSuccess = {
                        emitSnackbar(strings.savedOffline)
                    },
                    onFailure = { err ->
                        emitSnackbar(friendlyErrorMessage(err, strings))
                    }
                )
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                emitSnackbar(friendlyErrorMessage(err, strings))
            } finally {
                _pinningTrackIds.update { it - trackId }
                refreshStorageStats()
            }
        }
    }

    // --- Home ---

    fun loadHome(isRefresh: Boolean = false) {
        viewModelScope.launch {
            _homeState.update {
                if (isRefresh) it.copy(isRefreshing = true, error = null)
                else it.copy(isLoading = it.data == null, error = null)
            }
            try {
                val recs = app.apiClient.getHomeRecommendations(
                    includeExternal = settings.value.includeExternalRecs
                )
                homeLoadedOnce = true
                _isOfflineMode.value = false
                _homeState.value = HomeUiState(
                    isLoading = false,
                    isRefreshing = false,
                    data = recs,
                    error = null
                )
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                val fallback = withContext(Dispatchers.IO) { buildOfflineHomeFallback() }
                if (fallback != null && _homeState.value.data == null) {
                    _homeState.value = HomeUiState(
                        isLoading = false,
                        isRefreshing = false,
                        data = fallback,
                        error = null
                    )
                } else {
                    _homeState.update {
                        it.copy(
                            isLoading = false,
                            isRefreshing = false,
                            error = if (it.data == null) friendlyErrorMessage(err, currentStrings()) else null
                        )
                    }
                    if (isRefresh) {
                        emitSnackbar(friendlyErrorMessage(err, currentStrings()))
                    }
                }
            }
        }
    }

    private fun buildOfflineHomeFallback(): HomeRecommendationsDto? {
        val pinned = app.offlineStore.getPinnedTracks().map { it.track }
        val tracks = app.offlineStore.getMirroredTracks()
        val artists = app.offlineStore.getMirroredArtists().take(12)
        val picks = if (pinned.isNotEmpty()) pinned.take(8) else tracks.take(8)
        if (picks.isEmpty() && artists.isEmpty()) return null
        return HomeRecommendationsDto(
            quickPicks = picks,
            recommendedTracks = tracks.take(20),
            topArtists = artists
        )
    }

    // --- Search & Discover ---

    fun updateSearchQuery(query: String) {
        _searchState.update { it.copy(query = query) }
        searchQueryFlow.value = query
    }

    fun setSearchMode(mode: SearchMode) {
        _searchState.update { it.copy(mode = mode, error = null) }
        searchModeFlow.value = mode
        if (mode == SearchMode.ONLINE) {
            if (!discoverLoadedOnce) {
                discoverLoadedOnce = true
                refreshDiscoverMetadata()
            }
            if (_searchState.value.query.isBlank() && _searchState.value.trendingTracks.isEmpty()) {
                refreshTrending()
            }
            refreshImportJobs()
        }
    }

    fun executeSearchNow() {
        viewModelScope.launch {
            performSearch(_searchState.value.query, _searchState.value.mode)
        }
    }

    private suspend fun performSearch(rawQuery: String, mode: SearchMode) {
        val query = rawQuery.trim()
        if (query.isEmpty()) {
            _searchState.update {
                it.copy(
                    isSearching = false,
                    error = null,
                    localTracks = emptyList(),
                    localAlbums = emptyList(),
                    localArtists = emptyList(),
                    onlineTracks = emptyList(),
                    onlineAlbums = emptyList(),
                    onlineArtists = emptyList()
                )
            }
            if (mode == SearchMode.ONLINE && _searchState.value.trendingTracks.isEmpty()) {
                refreshTrending()
            }
            return
        }

        _searchState.update { it.copy(isSearching = true, error = null) }
        try {
            when (mode) {
                SearchMode.LOCAL -> {
                    val res = app.apiClient.search(query = query, limit = 50)
                    _isOfflineMode.value = false
                    _searchState.update {
                        it.copy(
                            isSearching = false,
                            error = null,
                            localTracks = res.tracks,
                            localAlbums = res.albums,
                            localArtists = res.artists
                        )
                    }
                }
                SearchMode.ONLINE -> {
                    val res = app.apiClient.discoverSearch(query = query, type = "all", limit = 25)
                    _isOfflineMode.value = false
                    _searchState.update {
                        it.copy(
                            isSearching = false,
                            error = null,
                            onlineTracks = res.tracks.map { ext -> ext.toTrackDto() },
                            onlineAlbums = res.albums,
                            onlineArtists = res.artists
                        )
                    }
                }
            }
        } catch (err: CancellationException) {
            throw err
        } catch (err: Exception) {
            if (err is IOException) _isOfflineMode.value = true
            if (mode == SearchMode.LOCAL) {
                val offlineTracks = withContext(Dispatchers.IO) {
                    app.offlineStore.searchMirroredTracks(query)
                }
                _searchState.update {
                    it.copy(
                        isSearching = false,
                        localTracks = offlineTracks,
                        localAlbums = emptyList(),
                        localArtists = emptyList(),
                        error = if (offlineTracks.isEmpty()) friendlyErrorMessage(err, currentStrings()) else null
                    )
                }
            } else {
                _searchState.update {
                    it.copy(
                        isSearching = false,
                        error = friendlyErrorMessage(err, currentStrings())
                    )
                }
            }
        }
    }

    private fun refreshDiscoverMetadata() {
        viewModelScope.launch {
            runCatching { app.apiClient.getDiscoverCapabilities() }
                .onSuccess { caps ->
                    _searchState.update { it.copy(capabilities = caps) }
                }
        }
    }

    fun refreshTrending() {
        viewModelScope.launch {
            _searchState.update { it.copy(isLoadingTrending = true, trendingError = null) }
            try {
                val res = app.apiClient.discoverTrending(limit = 25)
                _isOfflineMode.value = false
                _searchState.update {
                    it.copy(
                        isLoadingTrending = false,
                        trendingTracks = res.tracks.map { ext -> ext.toTrackDto() },
                        trendingError = null
                    )
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                _searchState.update {
                    it.copy(
                        isLoadingTrending = false,
                        trendingError = friendlyErrorMessage(err, currentStrings())
                    )
                }
            }
        }
    }

    fun importExternalTrack(track: TrackDto) {
        val strings = currentStrings()
        val provider = track.provider?.takeIf { it.isNotBlank() }
        val externalId = track.externalId?.takeIf { it.isNotBlank() }
        if (provider == null || externalId == null) return

        viewModelScope.launch {
            try {
                val job = app.apiClient.enqueueImport(
                    ImportTrackRequestDto(
                        provider = provider,
                        externalId = externalId,
                        title = track.title,
                        artist = track.artistName,
                        album = track.albumTitle.takeIf { it.isNotBlank() },
                        coverUrl = track.coverUrl,
                        allowPreviewFallback = false
                    )
                )
                _isOfflineMode.value = false
                _searchState.update { state ->
                    val filtered = state.importJobs.filterNot { it.id == job.id }
                    state.copy(importJobs = listOf(job) + filtered)
                }
                emitSnackbar(strings.importStarted)
                ensureImportPolling()
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    fun refreshImportJobs() {
        viewModelScope.launch {
            try {
                val jobs = app.apiClient.getImportJobs()
                _searchState.update { it.copy(importJobs = jobs) }
                if (hasActiveImportJobs(jobs)) {
                    ensureImportPolling()
                }
            } catch (err: CancellationException) {
                throw err
            } catch (_: Exception) {
                // Non-critical background refresh.
            }
        }
    }

    fun cancelImportJob(jobId: String) {
        viewModelScope.launch {
            val strings = currentStrings()
            try {
                app.apiClient.deleteImportJob(jobId)
                _searchState.update { state ->
                    state.copy(importJobs = state.importJobs.filterNot { it.id == jobId })
                }
                emitSnackbar(strings.importCancelled)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    private fun hasActiveImportJobs(jobs: List<ImportJobDto>): Boolean =
        jobs.any {
            it.status.equals("queued", ignoreCase = true) ||
                it.status.equals("running", ignoreCase = true)
        }

    private fun ensureImportPolling() {
        if (importPollingJob?.isActive == true) return
        importPollingJob = viewModelScope.launch {
            while (session.value != null) {
                delay(2500L)
                val jobs = try {
                    app.apiClient.getImportJobs()
                } catch (err: CancellationException) {
                    throw err
                } catch (_: Exception) {
                    break
                }
                val previous = _searchState.value.importJobs.associateBy { it.id }
                _searchState.update { it.copy(importJobs = jobs) }
                // Mark newly imported tracks as in-library across visible online lists.
                val newlyCompleted = jobs.filter { job ->
                    job.status.equals("completed", ignoreCase = true) &&
                        previous[job.id]?.status?.equals("completed", ignoreCase = true) != true
                }
                if (newlyCompleted.isNotEmpty()) {
                    patchImportedTracks(newlyCompleted)
                    libraryTracksLoaded = false
                }
                if (!hasActiveImportJobs(jobs)) {
                    break
                }
            }
            importPollingJob = null
        }
    }

    private fun patchImportedTracks(completedJobs: List<ImportJobDto>) {
        val byKey = completedJobs.associateBy { "${it.provider.lowercase()}:${it.externalId}" }
        fun patchList(list: List<TrackDto>): List<TrackDto> = list.map { track ->
            val key = "${track.provider.orEmpty().lowercase()}:${track.externalId.orEmpty()}"
            val job = byKey[key]
            if (job != null) {
                track.copy(inLibrary = true, localTrackId = job.localTrackId ?: track.localTrackId)
            } else {
                track
            }
        }
        _searchState.update {
            it.copy(
                onlineTracks = patchList(it.onlineTracks),
                trendingTracks = patchList(it.trendingTracks)
            )
        }
    }

    // --- Library (Cursor Pagination) ---

    fun selectLibrarySubTab(subTab: LibrarySubTab) {
        _libraryState.update { it.copy(activeSubTab = subTab) }
        ensureLibrarySubTabLoaded(subTab)
    }

    private fun ensureLibrarySubTabLoaded(subTab: LibrarySubTab) {
        when (subTab) {
            LibrarySubTab.TRACKS -> if (!libraryTracksLoaded) loadTracksPage(reset = true)
            LibrarySubTab.LIKED -> if (!libraryLikedLoaded) loadLikedPage(reset = true)
            LibrarySubTab.ALBUMS -> if (!libraryAlbumsLoaded) loadAlbumsPage(reset = true)
            LibrarySubTab.ARTISTS -> if (!libraryArtistsLoaded) loadArtistsPage(reset = true)
            LibrarySubTab.PLAYLISTS -> if (!libraryPlaylistsLoaded) loadPlaylists(isRefresh = false)
            LibrarySubTab.DOWNLOADS -> refreshDownloads()
        }
    }

    fun refreshLibraryTab() {
        when (_libraryState.value.activeSubTab) {
            LibrarySubTab.TRACKS -> loadTracksPage(reset = true, isRefresh = true)
            LibrarySubTab.LIKED -> loadLikedPage(reset = true, isRefresh = true)
            LibrarySubTab.ALBUMS -> loadAlbumsPage(reset = true, isRefresh = true)
            LibrarySubTab.ARTISTS -> loadArtistsPage(reset = true, isRefresh = true)
            LibrarySubTab.PLAYLISTS -> loadPlaylists(isRefresh = true)
            LibrarySubTab.DOWNLOADS -> refreshDownloads()
        }
    }

    fun setTracksSort(sort: String) {
        if (_libraryState.value.tracksSort == sort) return
        _libraryState.update { it.copy(tracksSort = sort) }
        loadTracksPage(reset = true)
    }

    fun setAlbumsSort(sort: String) {
        if (_libraryState.value.albumsSort == sort) return
        _libraryState.update { it.copy(albumsSort = sort) }
        loadAlbumsPage(reset = true)
    }

    fun loadMoreTracks() {
        val state = _libraryState.value
        if (state.isLoadingTracks || state.isLoadingMoreTracks || state.tracksNextCursor.isNullOrBlank()) return
        loadTracksPage(reset = false)
    }

    fun loadMoreLiked() {
        val state = _libraryState.value
        if (state.isLoadingLiked || state.isLoadingMoreLiked || state.likedNextCursor.isNullOrBlank()) return
        loadLikedPage(reset = false)
    }

    fun loadMoreAlbums() {
        val state = _libraryState.value
        if (state.isLoadingAlbums || state.isLoadingMoreAlbums || state.albumsNextCursor.isNullOrBlank()) return
        loadAlbumsPage(reset = false)
    }

    fun loadMoreArtists() {
        val state = _libraryState.value
        if (state.isLoadingArtists || state.isLoadingMoreArtists || state.artistsNextCursor.isNullOrBlank()) return
        loadArtistsPage(reset = false)
    }

    private fun loadTracksPage(reset: Boolean, isRefresh: Boolean = false) {
        val currentState = _libraryState.value
        val cursor = if (reset) null else currentState.tracksNextCursor
        val sort = currentState.tracksSort

        viewModelScope.launch {
            _libraryState.update {
                when {
                    isRefresh -> it.copy(isRefreshing = true, tracksError = null)
                    reset -> it.copy(isLoadingTracks = true, tracksError = null)
                    else -> it.copy(isLoadingMoreTracks = true, tracksError = null)
                }
            }
            try {
                val page = app.apiClient.getTracksPage(
                    limit = LIBRARY_PAGE_SIZE,
                    cursor = cursor,
                    sort = sort
                )
                withContext(Dispatchers.IO) { app.offlineStore.upsertTracks(page.items) }
                libraryTracksLoaded = true
                _isOfflineMode.value = false
                _libraryState.update { state ->
                    val merged = if (reset) {
                        page.items
                    } else {
                        val existingIds = state.tracks.mapTo(HashSet()) { it.resolvedId }
                        state.tracks + page.items.filterNot { existingIds.contains(it.resolvedId) }
                    }
                    val next = page.nextCursor?.takeIf { it.isNotBlank() && it != cursor }
                    state.copy(
                        isRefreshing = false,
                        isLoadingTracks = false,
                        isLoadingMoreTracks = false,
                        tracks = merged,
                        tracksNextCursor = next,
                        tracksError = null
                    )
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                if (reset && _libraryState.value.tracks.isEmpty()) {
                    val offline = withContext(Dispatchers.IO) { app.offlineStore.getMirroredTracks() }
                    _libraryState.update {
                        it.copy(
                            isRefreshing = false,
                            isLoadingTracks = false,
                            isLoadingMoreTracks = false,
                            tracks = offline,
                            tracksNextCursor = null,
                            tracksError = if (offline.isEmpty()) friendlyErrorMessage(err, currentStrings()) else null
                        )
                    }
                } else {
                    _libraryState.update {
                        it.copy(
                            isRefreshing = false,
                            isLoadingTracks = false,
                            isLoadingMoreTracks = false,
                            tracksError = if (reset && it.tracks.isEmpty()) friendlyErrorMessage(err, currentStrings()) else null
                        )
                    }
                    emitSnackbar(friendlyErrorMessage(err, currentStrings()))
                }
            }
        }
    }

    private fun loadLikedPage(reset: Boolean, isRefresh: Boolean = false) {
        val cursor = if (reset) null else _libraryState.value.likedNextCursor
        viewModelScope.launch {
            _libraryState.update {
                when {
                    isRefresh -> it.copy(isRefreshing = true, likedError = null)
                    reset -> it.copy(isLoadingLiked = true, likedError = null)
                    else -> it.copy(isLoadingMoreLiked = true, likedError = null)
                }
            }
            try {
                val page = app.apiClient.getTracksPage(
                    limit = LIBRARY_PAGE_SIZE,
                    cursor = cursor,
                    sort = "recent",
                    likedOnly = true
                )
                withContext(Dispatchers.IO) { app.offlineStore.upsertTracks(page.items) }
                libraryLikedLoaded = true
                _isOfflineMode.value = false
                _libraryState.update { state ->
                    val merged = if (reset) {
                        page.items
                    } else {
                        val existingIds = state.likedTracks.mapTo(HashSet()) { it.resolvedId }
                        state.likedTracks + page.items.filterNot { existingIds.contains(it.resolvedId) }
                    }
                    val next = page.nextCursor?.takeIf { it.isNotBlank() && it != cursor }
                    state.copy(
                        isRefreshing = false,
                        isLoadingLiked = false,
                        isLoadingMoreLiked = false,
                        likedTracks = merged,
                        likedNextCursor = next,
                        likedError = null
                    )
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                if (reset && _libraryState.value.likedTracks.isEmpty()) {
                    val offline = withContext(Dispatchers.IO) {
                        app.offlineStore.getMirroredTracks(likedOnly = true)
                    }
                    _libraryState.update {
                        it.copy(
                            isRefreshing = false,
                            isLoadingLiked = false,
                            isLoadingMoreLiked = false,
                            likedTracks = offline,
                            likedNextCursor = null,
                            likedError = if (offline.isEmpty()) friendlyErrorMessage(err, currentStrings()) else null
                        )
                    }
                } else {
                    _libraryState.update {
                        it.copy(
                            isRefreshing = false,
                            isLoadingLiked = false,
                            isLoadingMoreLiked = false
                        )
                    }
                    emitSnackbar(friendlyErrorMessage(err, currentStrings()))
                }
            }
        }
    }

    private fun loadAlbumsPage(reset: Boolean, isRefresh: Boolean = false) {
        val currentState = _libraryState.value
        val cursor = if (reset) null else currentState.albumsNextCursor
        val sort = currentState.albumsSort

        viewModelScope.launch {
            _libraryState.update {
                when {
                    isRefresh -> it.copy(isRefreshing = true, albumsError = null)
                    reset -> it.copy(isLoadingAlbums = true, albumsError = null)
                    else -> it.copy(isLoadingMoreAlbums = true, albumsError = null)
                }
            }
            try {
                val page = app.apiClient.getAlbumsPage(
                    limit = LIBRARY_PAGE_SIZE,
                    cursor = cursor,
                    sort = sort
                )
                withContext(Dispatchers.IO) { app.offlineStore.upsertAlbums(page.items) }
                libraryAlbumsLoaded = true
                _isOfflineMode.value = false
                _libraryState.update { state ->
                    val merged = if (reset) {
                        page.items
                    } else {
                        val existingIds = state.albums.mapTo(HashSet()) { it.id }
                        state.albums + page.items.filterNot { existingIds.contains(it.id) }
                    }
                    val next = page.nextCursor?.takeIf { it.isNotBlank() && it != cursor }
                    state.copy(
                        isRefreshing = false,
                        isLoadingAlbums = false,
                        isLoadingMoreAlbums = false,
                        albums = merged,
                        albumsNextCursor = next,
                        albumsError = null
                    )
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                if (reset && _libraryState.value.albums.isEmpty()) {
                    val offline = withContext(Dispatchers.IO) { app.offlineStore.getMirroredAlbums() }
                    _libraryState.update {
                        it.copy(
                            isRefreshing = false,
                            isLoadingAlbums = false,
                            isLoadingMoreAlbums = false,
                            albums = offline,
                            albumsNextCursor = null,
                            albumsError = if (offline.isEmpty()) friendlyErrorMessage(err, currentStrings()) else null
                        )
                    }
                } else {
                    _libraryState.update {
                        it.copy(
                            isRefreshing = false,
                            isLoadingAlbums = false,
                            isLoadingMoreAlbums = false
                        )
                    }
                    emitSnackbar(friendlyErrorMessage(err, currentStrings()))
                }
            }
        }
    }

    private fun loadArtistsPage(reset: Boolean, isRefresh: Boolean = false) {
        val cursor = if (reset) null else _libraryState.value.artistsNextCursor
        viewModelScope.launch {
            _libraryState.update {
                when {
                    isRefresh -> it.copy(isRefreshing = true, artistsError = null)
                    reset -> it.copy(isLoadingArtists = true, artistsError = null)
                    else -> it.copy(isLoadingMoreArtists = true, artistsError = null)
                }
            }
            try {
                val page = app.apiClient.getArtistsPage(
                    limit = LIBRARY_PAGE_SIZE,
                    cursor = cursor
                )
                withContext(Dispatchers.IO) { app.offlineStore.upsertArtists(page.items) }
                libraryArtistsLoaded = true
                _isOfflineMode.value = false
                _libraryState.update { state ->
                    val merged = if (reset) {
                        page.items
                    } else {
                        val existingIds = state.artists.mapTo(HashSet()) { it.id }
                        state.artists + page.items.filterNot { existingIds.contains(it.id) }
                    }
                    val next = page.nextCursor?.takeIf { it.isNotBlank() && it != cursor }
                    state.copy(
                        isRefreshing = false,
                        isLoadingArtists = false,
                        isLoadingMoreArtists = false,
                        artists = merged,
                        artistsNextCursor = next,
                        artistsError = null
                    )
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                if (reset && _libraryState.value.artists.isEmpty()) {
                    val offline = withContext(Dispatchers.IO) { app.offlineStore.getMirroredArtists() }
                    _libraryState.update {
                        it.copy(
                            isRefreshing = false,
                            isLoadingArtists = false,
                            isLoadingMoreArtists = false,
                            artists = offline,
                            artistsNextCursor = null,
                            artistsError = if (offline.isEmpty()) friendlyErrorMessage(err, currentStrings()) else null
                        )
                    }
                } else {
                    _libraryState.update {
                        it.copy(
                            isRefreshing = false,
                            isLoadingArtists = false,
                            isLoadingMoreArtists = false
                        )
                    }
                    emitSnackbar(friendlyErrorMessage(err, currentStrings()))
                }
            }
        }
    }

    private fun refreshPlaylistsSilent() {
        viewModelScope.launch {
            runCatching { app.apiClient.getPlaylists() }
                .onSuccess { list ->
                    _playlists.value = list
                    libraryPlaylistsLoaded = true
                    withContext(Dispatchers.IO) { app.offlineStore.upsertPlaylists(list) }
                }
        }
    }

    private fun loadPlaylists(isRefresh: Boolean) {
        viewModelScope.launch {
            _libraryState.update {
                if (isRefresh) it.copy(isRefreshing = true, playlistsError = null)
                else it.copy(isLoadingPlaylists = true, playlistsError = null)
            }
            try {
                val list = app.apiClient.getPlaylists()
                withContext(Dispatchers.IO) { app.offlineStore.upsertPlaylists(list) }
                _playlists.value = list
                libraryPlaylistsLoaded = true
                _isOfflineMode.value = false
                _libraryState.update {
                    it.copy(isRefreshing = false, isLoadingPlaylists = false, playlistsError = null)
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                val offline = withContext(Dispatchers.IO) { app.offlineStore.getMirroredPlaylists() }
                if (offline.isNotEmpty()) _playlists.value = offline
                _libraryState.update {
                    it.copy(
                        isRefreshing = false,
                        isLoadingPlaylists = false,
                        playlistsError = if (offline.isEmpty()) friendlyErrorMessage(err, currentStrings()) else null
                    )
                }
            }
        }
    }

    private fun refreshDownloads() {
        viewModelScope.launch {
            _libraryState.update { it.copy(isLoadingDownloads = true) }
            val pinned = withContext(Dispatchers.IO) { app.offlineStore.getPinnedTracks() }
            _libraryState.update { it.copy(isLoadingDownloads = false, downloads = pinned) }
        }
    }

    // --- Detail Screens ---

    fun loadAlbumDetail(albumId: String) {
        viewModelScope.launch {
            _detailState.update {
                it.copy(
                    albumId = albumId,
                    isLoadingAlbum = true,
                    albumError = null,
                    albumDetail = if (it.albumId == albumId) it.albumDetail else null
                )
            }
            try {
                val detail = app.apiClient.getAlbumDetail(albumId)
                _isOfflineMode.value = false
                _detailState.update {
                    if (it.albumId != albumId) it else it.copy(
                        albumDetail = detail,
                        isLoadingAlbum = false,
                        albumError = null
                    )
                }
                withContext(Dispatchers.IO) { app.offlineStore.upsertTracks(detail.tracks) }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                val offlineTracks = withContext(Dispatchers.IO) {
                    app.offlineStore.getMirroredTracks(albumId = albumId)
                }
                val offlineAlbum = withContext(Dispatchers.IO) {
                    app.offlineStore.getMirroredAlbums().firstOrNull { it.id == albumId }
                }
                if (offlineAlbum != null || offlineTracks.isNotEmpty()) {
                    _detailState.update {
                        if (it.albumId != albumId) it else it.copy(
                            isLoadingAlbum = false,
                            albumError = null,
                            albumDetail = AlbumDetailDto(
                                id = albumId,
                                title = offlineAlbum?.title ?: offlineTracks.firstOrNull()?.albumTitle.orEmpty(),
                                albumArtist = offlineAlbum?.albumArtist ?: offlineTracks.firstOrNull()?.artistName.orEmpty(),
                                albumArtistId = offlineAlbum?.albumArtistId ?: offlineTracks.firstOrNull()?.artistId,
                                year = offlineAlbum?.year ?: offlineTracks.firstOrNull()?.year,
                                coverHash = offlineAlbum?.coverHash ?: offlineTracks.firstOrNull()?.coverHash,
                                trackCount = offlineTracks.size,
                                totalDurationSec = offlineTracks.sumOf { t -> t.durationSec },
                                tracks = offlineTracks.sortedWith(
                                    compareBy({ t -> t.discNumber ?: 1 }, { t -> t.trackNumber ?: Int.MAX_VALUE }, { t -> t.title })
                                )
                            )
                        )
                    }
                } else {
                    _detailState.update {
                        if (it.albumId != albumId) it else it.copy(
                            isLoadingAlbum = false,
                            albumError = friendlyErrorMessage(err, currentStrings())
                        )
                    }
                }
            }
        }
    }

    fun loadArtistDetail(artistId: String) {
        viewModelScope.launch {
            _detailState.update {
                it.copy(
                    artistId = artistId,
                    isLoadingArtist = true,
                    artistError = null,
                    artistDetail = if (it.artistId == artistId) it.artistDetail else null,
                    similarArtists = if (it.artistId == artistId) it.similarArtists else null
                )
            }
            try {
                val detail = app.apiClient.getArtistDetail(artistId)
                _isOfflineMode.value = false
                _detailState.update {
                    if (it.artistId != artistId) it else it.copy(
                        artistDetail = detail,
                        isLoadingArtist = false,
                        artistError = null
                    )
                }
                withContext(Dispatchers.IO) {
                    app.offlineStore.upsertTracks(detail.tracks)
                    app.offlineStore.upsertAlbums(detail.albums)
                }
                // Load similar artists asynchronously without blocking main profile.
                launch {
                    runCatching { app.apiClient.getSimilarArtists(artistId) }
                        .onSuccess { similar ->
                            _detailState.update {
                                if (it.artistId == artistId) it.copy(similarArtists = similar) else it
                            }
                        }
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                val offlineTracks = withContext(Dispatchers.IO) {
                    app.offlineStore.getMirroredTracks(artistId = artistId)
                }
                val offlineArtist = withContext(Dispatchers.IO) {
                    app.offlineStore.getMirroredArtists().firstOrNull { it.id == artistId }
                }
                if (offlineArtist != null || offlineTracks.isNotEmpty()) {
                    _detailState.update {
                        if (it.artistId != artistId) it else it.copy(
                            isLoadingArtist = false,
                            artistError = null,
                            artistDetail = ArtistDetailDto(
                                id = artistId,
                                name = offlineArtist?.name ?: offlineTracks.firstOrNull()?.artistName.orEmpty(),
                                thumbUrl = offlineArtist?.thumbUrl,
                                bannerUrl = offlineArtist?.bannerUrl,
                                genre = offlineArtist?.genre,
                                coverHash = offlineArtist?.coverHash,
                                tracks = offlineTracks
                            )
                        )
                    }
                } else {
                    _detailState.update {
                        if (it.artistId != artistId) it else it.copy(
                            isLoadingArtist = false,
                            artistError = friendlyErrorMessage(err, currentStrings())
                        )
                    }
                }
            }
        }
    }

    fun loadPlaylistDetail(playlistId: String) {
        viewModelScope.launch {
            _detailState.update {
                it.copy(
                    playlistId = playlistId,
                    isLoadingPlaylist = true,
                    playlistError = null,
                    playlistDetail = if (it.playlistId == playlistId) it.playlistDetail else null
                )
            }
            try {
                val detail = app.apiClient.getPlaylistDetail(playlistId)
                _isOfflineMode.value = false
                _detailState.update {
                    if (it.playlistId != playlistId) it else it.copy(
                        playlistDetail = detail,
                        isLoadingPlaylist = false,
                        playlistError = null
                    )
                }
                withContext(Dispatchers.IO) {
                    app.offlineStore.replacePlaylistTracksLocal(playlistId, detail.tracks)
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                val offlineTracks = withContext(Dispatchers.IO) {
                    app.offlineStore.getMirroredPlaylistTracks(playlistId)
                }
                val offlinePlaylist = withContext(Dispatchers.IO) {
                    app.offlineStore.getMirroredPlaylists().firstOrNull { it.id == playlistId }
                }
                if (offlinePlaylist != null) {
                    _detailState.update {
                        if (it.playlistId != playlistId) it else it.copy(
                            isLoadingPlaylist = false,
                            playlistError = null,
                            playlistDetail = PlaylistDetailDto(
                                id = offlinePlaylist.id,
                                name = offlinePlaylist.name,
                                description = offlinePlaylist.description,
                                coverHash = offlinePlaylist.coverHash,
                                trackCount = offlineTracks.size,
                                createdAt = offlinePlaylist.createdAt,
                                updatedAt = offlinePlaylist.updatedAt,
                                tracks = offlineTracks
                            )
                        )
                    }
                } else {
                    _detailState.update {
                        if (it.playlistId != playlistId) it else it.copy(
                            isLoadingPlaylist = false,
                            playlistError = friendlyErrorMessage(err, currentStrings())
                        )
                    }
                }
            }
        }
    }

    fun loadMixDetail(mix: MixCardDto) {
        viewModelScope.launch {
            if (mix.tracks.isNotEmpty()) {
                _detailState.update {
                    it.copy(
                        activeMix = mix,
                        mixTracks = mix.tracks,
                        isLoadingMix = false,
                        mixError = null
                    )
                }
                return@launch
            }
            if (mix.trackIds.isEmpty()) {
                _detailState.update {
                    it.copy(activeMix = mix, mixTracks = emptyList(), isLoadingMix = false, mixError = null)
                }
                return@launch
            }
            _detailState.update {
                it.copy(activeMix = mix, mixTracks = emptyList(), isLoadingMix = true, mixError = null)
            }
            val resolved = withContext(Dispatchers.IO) {
                val mirrorById = app.offlineStore.getMirroredTracks().associateBy { it.resolvedId }
                mix.trackIds.mapNotNull { id ->
                    mirrorById[id] ?: runCatching { app.apiClient.getTrack(id) }.getOrNull()
                }
            }
            _detailState.update {
                if (it.activeMix?.id != mix.id) it else it.copy(
                    mixTracks = resolved,
                    isLoadingMix = false,
                    mixError = null
                )
            }
        }
    }

    // --- Playlists CRUD ---

    fun createPlaylist(name: String, description: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        val strings = currentStrings()
        viewModelScope.launch {
            try {
                val created = app.apiClient.createPlaylist(trimmed, description.trim())
                _playlists.update { listOf(created) + it.filterNot { p -> p.id == created.id } }
                withContext(Dispatchers.IO) { app.offlineStore.upsertPlaylists(listOf(created)) }
                emitSnackbar(strings.playlistCreated)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    fun renamePlaylist(playlistId: String, name: String, description: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        val strings = currentStrings()
        viewModelScope.launch {
            try {
                val updated = app.apiClient.updatePlaylist(playlistId, trimmed, description.trim())
                _playlists.update { list -> list.map { if (it.id == playlistId) updated else it } }
                _detailState.update { state ->
                    if (state.playlistDetail?.id == playlistId) {
                        state.copy(
                            playlistDetail = state.playlistDetail.copy(
                                name = updated.name,
                                description = updated.description,
                                updatedAt = updated.updatedAt
                            )
                        )
                    } else {
                        state
                    }
                }
                withContext(Dispatchers.IO) { app.offlineStore.upsertPlaylists(listOf(updated)) }
                emitSnackbar(strings.playlistUpdated)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    fun deletePlaylist(playlistId: String) {
        val strings = currentStrings()
        viewModelScope.launch {
            try {
                app.apiClient.deletePlaylist(playlistId)
                _playlists.update { list -> list.filterNot { it.id == playlistId } }
                withContext(Dispatchers.IO) { app.offlineStore.deletePlaylists(listOf(playlistId)) }
                if (_backStack.value.lastOrNull() == DetailRoute.PlaylistDetail(playlistId)) {
                    popBackStack()
                }
                emitSnackbar(strings.playlistDeleted)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    fun addTrackToPlaylist(playlistId: String, track: TrackDto) {
        val strings = currentStrings()
        val localId = track.localTrackId
        val trackId = if (track.isExternal && !localId.isNullOrBlank()) {
            localId
        } else {
            track.resolvedId
        }
        if (trackId.isBlank()) return
        if (track.isExternal && localId.isNullOrBlank()) {
            emitSnackbar(strings.importToLibrary)
            return
        }

        viewModelScope.launch {
            try {
                val existing = app.apiClient.getPlaylistDetail(playlistId)
                val currentIds = existing.tracks.map { it.resolvedId }
                val updatedIds = if (currentIds.contains(trackId)) currentIds else currentIds + trackId
                val updatedMeta = app.apiClient.replacePlaylistTracks(playlistId, updatedIds)
                _playlists.update { list ->
                    list.map {
                        if (it.id == playlistId) {
                            it.copy(
                                trackCount = updatedMeta.trackCount,
                                coverHash = updatedMeta.coverHash ?: it.coverHash,
                                updatedAt = updatedMeta.updatedAt.ifBlank { it.updatedAt }
                            )
                        } else {
                            it
                        }
                    }
                }
                if (_detailState.value.playlistId == playlistId) {
                    val refreshedTracks = if (currentIds.contains(trackId)) existing.tracks else existing.tracks + track
                    _detailState.update { state ->
                        state.copy(
                            playlistDetail = state.playlistDetail?.copy(
                                tracks = refreshedTracks,
                                trackCount = updatedMeta.trackCount,
                                coverHash = updatedMeta.coverHash ?: state.playlistDetail.coverHash
                            )
                        )
                    }
                    withContext(Dispatchers.IO) {
                        app.offlineStore.replacePlaylistTracksLocal(playlistId, refreshedTracks)
                    }
                }
                emitSnackbar(strings.addedToPlaylist)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    fun removeTrackFromPlaylist(playlistId: String, trackId: String) {
        val currentDetail = _detailState.value.playlistDetail ?: return
        if (currentDetail.id != playlistId) return
        val strings = currentStrings()
        val previousTracks = currentDetail.tracks
        val updatedTracks = previousTracks.filterNot { it.resolvedId == trackId }
        if (updatedTracks.size == previousTracks.size) return

        _detailState.update {
            it.copy(playlistDetail = currentDetail.copy(tracks = updatedTracks, trackCount = updatedTracks.size))
        }

        viewModelScope.launch {
            try {
                val res = app.apiClient.replacePlaylistTracks(playlistId, updatedTracks.map { it.resolvedId })
                _playlists.update { list ->
                    list.map {
                        if (it.id == playlistId) {
                            it.copy(
                                trackCount = res.trackCount,
                                coverHash = res.coverHash ?: updatedTracks.firstOrNull { t -> !t.coverHash.isNullOrBlank() }?.coverHash
                            )
                        } else {
                            it
                        }
                    }
                }
                withContext(Dispatchers.IO) {
                    app.offlineStore.replacePlaylistTracksLocal(playlistId, updatedTracks)
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                _detailState.update {
                    it.copy(playlistDetail = currentDetail.copy(tracks = previousTracks, trackCount = previousTracks.size))
                }
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    fun movePlaylistTrack(playlistId: String, fromIndex: Int, toIndex: Int) {
        val currentDetail = _detailState.value.playlistDetail ?: return
        if (currentDetail.id != playlistId) return
        val list = currentDetail.tracks
        if (fromIndex !in list.indices || toIndex !in list.indices || fromIndex == toIndex) return
        val strings = currentStrings()
        val mutable = list.toMutableList()
        val moved = mutable.removeAt(fromIndex)
        mutable.add(toIndex, moved)

        _detailState.update { it.copy(playlistDetail = currentDetail.copy(tracks = mutable)) }

        viewModelScope.launch {
            try {
                app.apiClient.replacePlaylistTracks(playlistId, mutable.map { it.resolvedId })
                withContext(Dispatchers.IO) {
                    app.offlineStore.replacePlaylistTracksLocal(playlistId, mutable)
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                _detailState.update { it.copy(playlistDetail = currentDetail.copy(tracks = list)) }
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    fun saveQueueAsPlaylist(name: String, description: String) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return
        val strings = currentStrings()
        val localTrackIds = playbackState.value.queue.mapNotNull { track ->
            when {
                !track.isExternal && track.resolvedId.isNotBlank() -> track.resolvedId
                !track.localTrackId.isNullOrBlank() -> track.localTrackId
                else -> null
            }
        }.distinct()

        viewModelScope.launch {
            try {
                val created = app.apiClient.createPlaylist(trimmed, description.trim())
                val updated = if (localTrackIds.isNotEmpty()) {
                    val res = app.apiClient.replacePlaylistTracks(created.id, localTrackIds)
                    created.copy(trackCount = res.trackCount, coverHash = res.coverHash ?: created.coverHash)
                } else {
                    created
                }
                _playlists.update { listOf(updated) + it.filterNot { p -> p.id == updated.id } }
                withContext(Dispatchers.IO) { app.offlineStore.upsertPlaylists(listOf(updated)) }
                emitSnackbar(strings.playlistCreated)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    // --- Lyrics / Translation / Romanization ---

    fun loadLyricsForTrack(track: TrackDto, forceRefresh: Boolean = false) {
        val localId = track.localTrackId
        val targetId = if (track.isExternal && !localId.isNullOrBlank()) {
            localId
        } else {
            track.resolvedId
        }
        if (targetId.isBlank() || (track.isExternal && localId.isNullOrBlank())) {
            lyricsJob?.cancel()
            translateJob?.cancel()
            romanizeJob?.cancel()
            _lyricsState.value = LyricsUiState(trackId = targetId.ifBlank { null })
            return
        }

        if (!forceRefresh && _lyricsState.value.trackId == targetId &&
            (_lyricsState.value.isLoading || _lyricsState.value.parsedLyrics != null)
        ) {
            return
        }

        lyricsJob?.cancel()
        translateJob?.cancel()
        romanizeJob?.cancel()

        _lyricsState.value = LyricsUiState(trackId = targetId, isLoading = true)
        lyricsJob = viewModelScope.launch {
            val cached = withContext(Dispatchers.IO) { app.offlineStore.getCachedLyrics(targetId) }
            if (cached != null && !forceRefresh) {
                val parsed = LrcParser.parse(cached.content)
                if (parsed.lines.isNotEmpty() || cached.source == "none") {
                    applyParsedLyrics(targetId, parsed, cached.source)
                    return@launch
                }
            }
            try {
                val remote = app.apiClient.getLyrics(targetId)
                withContext(Dispatchers.IO) { app.offlineStore.putCachedLyrics(remote) }
                val parsed = LrcParser.parse(remote.content)
                applyParsedLyrics(targetId, parsed, remote.source)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (cached != null) {
                    applyParsedLyrics(targetId, LrcParser.parse(cached.content), cached.source)
                } else {
                    _lyricsState.update { state ->
                        if (state.trackId != targetId) state else state.copy(
                            isLoading = false,
                            error = friendlyErrorMessage(err, currentStrings())
                        )
                    }
                }
            }
        }
    }

    private fun applyParsedLyrics(trackId: String, parsed: ParsedLyrics, source: String?) {
        val sampleText = parsed.lines.joinToString("\n") { it.text }
        val needsRom = Romanizer.needsRomanization(sampleText)
        _lyricsState.update { state ->
            if (state.trackId != trackId) state else LyricsUiState(
                trackId = trackId,
                isLoading = false,
                parsedLyrics = if (parsed.lines.isNotEmpty()) parsed else null,
                source = source,
                error = null,
                needsRomanization = needsRom
            )
        }
    }

    fun toggleTranslateLyrics() {
        val state = _lyricsState.value
        val trackId = state.trackId ?: return
        val parsed = state.parsedLyrics ?: return
        if (parsed.lines.isEmpty()) return

        if (state.showTranslation) {
            _lyricsState.update { it.copy(showTranslation = false) }
            return
        }
        if (!state.translatedLines.isNullOrEmpty()) {
            _lyricsState.update { it.copy(showTranslation = true) }
            return
        }
        if (state.isTranslating) return

        val targetLang = settings.value.translateTargetLang.ifBlank { "ru" }
        val lineTexts = parsed.lines.map { it.text }
        val batch = TranslationAligner.prepare(lineTexts)
        if (batch.originalIndices.isEmpty()) return

        translateJob?.cancel()
        _lyricsState.update { it.copy(isTranslating = true) }
        translateJob = viewModelScope.launch {
            try {
                val cached = withContext(Dispatchers.IO) {
                    app.offlineStore.getCachedTranslation(trackId, targetLang)
                }
                val rawTranslated = if (!cached.isNullOrBlank()) {
                    cached
                } else {
                    val res = app.apiClient.translate(batch.payloadText, targetLang)
                    if (res.translatedText.isNotBlank()) {
                        withContext(Dispatchers.IO) {
                            app.offlineStore.putCachedTranslation(trackId, targetLang, res.translatedText)
                        }
                    }
                    res.translatedText
                }
                val aligned = TranslationAligner.align(parsed.lines.size, batch, rawTranslated)
                _lyricsState.update { current ->
                    if (current.trackId != trackId) current else current.copy(
                        translatedLines = aligned,
                        isTranslating = false,
                        showTranslation = true
                    )
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                _lyricsState.update { current ->
                    if (current.trackId != trackId) current else current.copy(isTranslating = false)
                }
                emitSnackbar(friendlyErrorMessage(err, currentStrings()))
            }
        }
    }

    fun toggleRomanizeLyrics() {
        val state = _lyricsState.value
        val trackId = state.trackId ?: return
        val parsed = state.parsedLyrics ?: return
        if (parsed.lines.isEmpty()) return

        if (state.showRomanization) {
            _lyricsState.update { it.copy(showRomanization = false) }
            return
        }
        if (!state.romanizedLines.isNullOrEmpty()) {
            _lyricsState.update { it.copy(showRomanization = true) }
            return
        }
        if (state.isRomanizing) return

        val lineTexts = parsed.lines.map { it.text }
        val batch = TranslationAligner.prepare(lineTexts)
        if (batch.originalIndices.isEmpty()) return

        romanizeJob?.cancel()
        _lyricsState.update { it.copy(isRomanizing = true) }
        romanizeJob = viewModelScope.launch {
            try {
                val cached = withContext(Dispatchers.IO) {
                    app.offlineStore.getCachedTranslation(trackId, Romanizer.CACHE_LANG_KEY)
                }
                val rawRomanized = if (!cached.isNullOrBlank()) {
                    cached
                } else {
                    val online = runCatching {
                        app.apiClient.romanize(batch.payloadText).romanizedText
                    }.getOrNull()?.takeIf { it.isNotBlank() }
                    val resolved = online ?: Romanizer.romanizeOffline(batch.payloadText)
                    if (resolved.isNotBlank()) {
                        withContext(Dispatchers.IO) {
                            app.offlineStore.putCachedTranslation(
                                trackId,
                                Romanizer.CACHE_LANG_KEY,
                                resolved
                            )
                        }
                    }
                    resolved
                }
                val aligned = TranslationAligner.align(parsed.lines.size, batch, rawRomanized)
                _lyricsState.update { current ->
                    if (current.trackId != trackId) current else current.copy(
                        romanizedLines = aligned,
                        isRomanizing = false,
                        showRomanization = true
                    )
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                val fallbackRaw = Romanizer.romanizeOffline(batch.payloadText)
                val aligned = TranslationAligner.align(parsed.lines.size, batch, fallbackRaw)
                _lyricsState.update { current ->
                    if (current.trackId != trackId) current else current.copy(
                        romanizedLines = aligned,
                        isRomanizing = false,
                        showRomanization = true
                    )
                }
            }
        }
    }

    // --- Stats ---

    fun setStatsRange(range: String) {
        if (_statsState.value.range == range && _statsState.value.stats != null) return
        _statsState.update { it.copy(range = range) }
        loadStats(range)
    }

    fun loadStats(range: String = _statsState.value.range) {
        viewModelScope.launch {
            _statsState.update { it.copy(range = range, isLoading = true, error = null) }
            try {
                val stats = app.apiClient.getStats(range)
                _isOfflineMode.value = false
                _statsState.update {
                    if (it.range != range) it else it.copy(
                        isLoading = false,
                        stats = stats,
                        error = null
                    )
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                _statsState.update {
                    if (it.range != range) it else it.copy(
                        isLoading = false,
                        error = friendlyErrorMessage(err, currentStrings())
                    )
                }
            }
        }
    }

    // --- Sync & Settings ---

    fun syncLibrary() {
        if (_settingsUiState.value.isSyncing) return
        val strings = currentStrings()
        viewModelScope.launch {
            _settingsUiState.update { it.copy(isSyncing = true) }
            try {
                withContext(Dispatchers.IO) {
                    app.offlineStore.replayPendingOps(app.apiClient)
                }
                val since = withContext(Dispatchers.IO) { app.offlineStore.getLastSyncAt() }
                var cursor: String? = null
                var finalServerTime: String? = null
                var pageCount = 0

                while (pageCount < MAX_SYNC_PAGES) {
                    val res = app.apiClient.sync(since = since, limit = 500, cursor = cursor)
                    finalServerTime = res.serverTime.ifBlank { finalServerTime }
                    withContext(Dispatchers.IO) {
                        app.offlineStore.upsertTracks(res.tracks)
                        app.offlineStore.upsertAlbums(res.albums)
                        app.offlineStore.upsertArtists(res.artists)
                        app.offlineStore.upsertPlaylists(res.playlists)
                        app.offlineStore.deleteTracks(res.deletedTrackIds)
                        app.offlineStore.deletePlaylists(res.deletedPlaylistIds)
                        if (res.likes.isNotEmpty()) {
                            for (likedId in res.likes) {
                                app.offlineStore.updateTrackLikeLocal(likedId, true)
                            }
                        }
                    }
                    pageCount++
                    val next = res.nextCursor
                    if (!res.hasMore || next.isNullOrBlank() || next == cursor) {
                        break
                    }
                    cursor = next
                }

                if (!finalServerTime.isNullOrBlank()) {
                    withContext(Dispatchers.IO) { app.offlineStore.setLastSyncAt(finalServerTime) }
                }

                _isOfflineMode.value = false
                val updatedSyncAt = withContext(Dispatchers.IO) { app.offlineStore.getLastSyncAt() }
                _settingsUiState.update { it.copy(isSyncing = false, lastSyncAt = updatedSyncAt) }
                refreshPlaylistsSilent()
                refreshDownloads()
                refreshStorageStats()
                // Reset library loaded flags so fresh data appears immediately on next visit.
                libraryTracksLoaded = false
                libraryLikedLoaded = false
                libraryAlbumsLoaded = false
                libraryArtistsLoaded = false
                emitSnackbar(strings.synced)
                if (_activeTab.value == TopLevelTab.LIBRARY) {
                    refreshLibraryTab()
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                _settingsUiState.update { it.copy(isSyncing = false) }
                emitSnackbar("${strings.syncFailed}: ${friendlyErrorMessage(err, strings)}")
            }
        }
    }

    fun refreshSettingsData() {
        viewModelScope.launch {
            refreshStorageStats()
            val lastSync = withContext(Dispatchers.IO) { app.offlineStore.getLastSyncAt() }
            _settingsUiState.update { it.copy(lastSyncAt = lastSync, isLoadingSessions = true, sessionsError = null) }
            try {
                val me = runCatching { app.apiClient.getMe() }.getOrNull()
                val sessions = app.apiClient.getSessions()
                _isOfflineMode.value = false
                _settingsUiState.update {
                    it.copy(
                        user = me ?: it.user,
                        sessions = sessions,
                        isLoadingSessions = false,
                        sessionsError = null
                    )
                }
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                if (err is IOException) _isOfflineMode.value = true
                _settingsUiState.update {
                    it.copy(
                        isLoadingSessions = false,
                        sessionsError = friendlyErrorMessage(err, currentStrings())
                    )
                }
            }
        }
    }

    private suspend fun refreshStorageStats() {
        val cacheBytes = withContext(Dispatchers.IO) { app.offlineCache.cacheSizeBytes }
        val pinnedBytes = withContext(Dispatchers.IO) { app.offlineStore.getPinnedBytes() }
        _settingsUiState.update {
            it.copy(audioCacheBytes = cacheBytes, pinnedBytes = pinnedBytes)
        }
    }

    fun clearAudioCache() {
        val strings = currentStrings()
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                app.offlineCache.clearAutoCache()
            }
            refreshStorageStats()
            emitSnackbar(strings.cacheCleared)
        }
    }

    fun clearPinnedDownloads() {
        val strings = currentStrings()
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                app.offlineStore.clearPinnedTracks()
            }
            refreshDownloads()
            refreshStorageStats()
            emitSnackbar(strings.downloadsCleared)
        }
    }

    fun revokeSession(sessionId: String) {
        val strings = currentStrings()
        viewModelScope.launch {
            try {
                app.apiClient.revokeSession(sessionId)
                _settingsUiState.update { state ->
                    state.copy(sessions = state.sessions.filterNot { it.id == sessionId })
                }
                emitSnackbar(strings.sessionRevoked)
            } catch (err: CancellationException) {
                throw err
            } catch (err: Exception) {
                emitSnackbar(friendlyErrorMessage(err, strings))
            }
        }
    }

    fun setThemeMode(mode: AppThemeMode) {
        app.settingsStore.setThemeMode(mode)
    }

    fun setDynamicColor(enabled: Boolean) {
        app.settingsStore.setDynamicColor(enabled)
    }

    fun setLanguage(language: AppLanguage) {
        app.settingsStore.setLanguage(language)
    }

    fun setIncludeExternalRecs(include: Boolean) {
        app.settingsStore.setIncludeExternalRecs(include)
        homeLoadedOnce = false
        loadHome(isRefresh = true)
    }

    fun setTranslateTargetLang(lang: String) {
        app.settingsStore.setTranslateTargetLang(lang)
        // Reset cached in-memory translation so next translate uses the new language.
        _lyricsState.update {
            it.copy(translatedLines = null, showTranslation = false)
        }
    }

    fun updateCacheLimitBytes(bytes: Long) {
        app.settingsStore.setAutoCacheMaxBytes(bytes)
    }

    fun signOut() {
        viewModelScope.launch {
            app.playbackManager.stopAndClear()
            runCatching { app.apiClient.logout() }
            withContext(Dispatchers.IO) {
                app.offlineStore.clearAllOnLogout()
                app.offlineCache.clearAutoCache()
            }
        }
    }

    private fun friendlyErrorMessage(err: Throwable, strings: MwlStrings): String {
        return when (err) {
            is MwlApiException -> err.message?.takeIf { it.isNotBlank() } ?: strings.error
            is IOException -> strings.networkError
            else -> err.message?.takeIf { it.isNotBlank() } ?: strings.error
        }
    }

    private fun readAppVersionName(): String {
        return runCatching {
            val ctx = getApplication<Application>()
            val pkgInfo = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
            pkgInfo.versionName?.takeIf { it.isNotBlank() } ?: "2.0.0"
        }.getOrDefault("2.0.0")
    }

    override fun onCleared() {
        importPollingJob?.cancel()
        lyricsJob?.cancel()
        translateJob?.cancel()
        romanizeJob?.cancel()
        super.onCleared()
    }

    private companion object {
        const val LIBRARY_PAGE_SIZE = 100
        const val MAX_SYNC_PAGES = 200
    }
}
