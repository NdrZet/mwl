package com.mwl.music.ui.i18n

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import com.mwl.music.data.AppLanguage
import java.util.Locale

@Immutable
interface MwlStrings {
    val isRussian: Boolean

    // App & Auth
    val appName: String
    val signIn: String
    val signInSubtitle: String
    val register: String
    val registerSubtitle: String
    val serverUrl: String
    val serverUrlPlaceholder: String
    val serverHint: String
    val username: String
    val password: String
    val inviteCode: String
    val inviteCodeOptional: String
    val cleartextHttpWarning: String
    val validationServerUrlRequired: String
    val validationServerUrlInvalid: String
    val validationUsernameRequired: String
    val validationPasswordRequired: String
    val validationPasswordMinLength: String
    val validationInviteRequired: String
    val switchToRegister: String
    val switchToSignIn: String
    val signingIn: String
    val registering: String
    val createAccount: String

    // Navigation Tabs
    val navHome: String
    val navSearch: String
    val navLibrary: String
    val navSettings: String

    // Home
    val homeGreetingMorning: String
    val homeGreetingAfternoon: String
    val homeGreetingEvening: String
    val homeGreetingNight: String
    val quickPicks: String
    val recentlyPlayed: String
    val madeForYou: String
    val recommendedTracks: String
    val becauseYouListenedTo: String
    val topArtists: String
    val discoverOnline: String
    val offlineModeBanner: String
    val offlineModeSubtitle: String
    val pullToRefresh: String
    val homeEmptyTitle: String
    val homeEmptySubtitle: String

    // Search
    val searchHint: String
    val searchLocalTab: String
    val searchOnlineTab: String
    val trendingOnline: String
    val sectionTracks: String
    val sectionAlbums: String
    val sectionArtists: String
    val importToLibrary: String
    val inLibraryBadge: String
    val importing: String
    val importCompleted: String
    val importFailed: String
    val importCancelled: String
    val importQueued: String
    val cancelJob: String
    val importJobsHeader: String
    val searchEmptyPromptTitle: String
    val searchEmptyPromptSubtitle: String
    val searchNoResultsTitle: String
    val searchNoResultsSubtitle: String
    val clearSearch: String

    // Library
    val libraryTabTracks: String
    val libraryTabLiked: String
    val libraryTabAlbums: String
    val libraryTabArtists: String
    val libraryTabPlaylists: String
    val libraryTabDownloads: String
    val sortTitle: String
    val sortRecent: String
    val sortAdded: String
    val sortYearDesc: String
    val sortYearAsc: String
    val sortArtist: String
    val sortBy: String
    val playAll: String
    val shuffleAll: String
    val newPlaylist: String
    val loadMore: String
    val endOfList: String
    val emptyTracksTitle: String
    val emptyTracksSubtitle: String
    val emptyLikedTitle: String
    val emptyLikedSubtitle: String
    val emptyAlbumsTitle: String
    val emptyAlbumsSubtitle: String
    val emptyArtistsTitle: String
    val emptyArtistsSubtitle: String
    val emptyPlaylistsTitle: String
    val emptyPlaylistsSubtitle: String
    val emptyDownloadsTitle: String
    val emptyDownloadsSubtitle: String

    // Details (Album / Artist / Playlist / Mix)
    val albumLabel: String
    val artistLabel: String
    val playlistLabel: String
    val mixLabel: String
    val artistBio: String
    val artistAlbums: String
    val artistTopTracks: String
    val showMore: String
    val showLess: String
    val similarArtists: String
    val startRadio: String
    val radio: String
    val renamePlaylist: String
    val editPlaylist: String
    val deletePlaylist: String
    val deletePlaylistConfirmTitle: String
    val deletePlaylistConfirmMessage: String
    val playlistName: String
    val playlistDescription: String
    val removeFromPlaylist: String
    val moveUp: String
    val moveDown: String
    val emptyPlaylistTitle: String
    val emptyPlaylistSubtitle: String
    val emptyMixTitle: String
    val emptyMixSubtitle: String

    // MiniPlayer & Now Playing
    val nowPlaying: String
    val play: String
    val pause: String
    val nextTrack: String
    val previousTrack: String
    val shuffle: String
    val shuffleOn: String
    val shuffleOff: String
    val repeatOff: String
    val repeatAll: String
    val repeatOne: String
    val lyrics: String
    val upNext: String
    val queue: String
    val clearQueue: String
    val emptyQueue: String
    val sleepTimer: String
    val sleepTimerOff: String
    val sleepTimer15m: String
    val sleepTimer30m: String
    val sleepTimer45m: String
    val sleepTimer60m: String
    val sleepTimerEndOfTrack: String
    val sleepTimerActive: String
    val translate: String
    val translating: String
    val hideTranslation: String
    val romanize: String
    val romanizing: String
    val hideRomanization: String
    val noLyricsFound: String
    val lyricsError: String
    val previewBadge: String
    val offlineBadge: String
    val onlineBadge: String
    val buffering: String
    val like: String
    val unlike: String
    val moreActions: String
    val collapsePlayer: String
    val expandPlayer: String
    val openPlayer: String
    val saveQueueAsPlaylist: String
    val playbackSpeed: String
    val seekSlider: String

    // Track Actions Sheet & Playlist Picker
    val playNext: String
    val addToQueue: String
    val addToPlaylist: String
    val saveOffline: String
    val removeOffline: String
    val downloading: String
    val downloaded: String
    val goToAlbum: String
    val goToArtist: String
    val choosePlaylist: String
    val noPlaylistsYet: String
    val createPlaylistFirst: String
    val addedToQueue: String
    val playingNext: String
    val addedToPlaylist: String
    val savedOffline: String
    val removedOffline: String
    val importStarted: String
    val trackLiked: String
    val trackUnliked: String
    val radioStarted: String
    val playlistCreated: String
    val playlistUpdated: String
    val playlistDeleted: String

    // Settings
    val sectionAccount: String
    val sectionServer: String
    val syncLibraryNow: String
    val syncing: String
    val synced: String
    val syncFailed: String
    val lastSynced: String
    val neverSynced: String
    val sectionAppearance: String
    val themeLabel: String
    val themeSystem: String
    val themeDark: String
    val themeLight: String
    val dynamicColor: String
    val dynamicColorSubtitle: String
    val languageLabel: String
    val languageAuto: String
    val languageEnglish: String
    val languageRussian: String
    val sectionPlayback: String
    val includeOnlineRecs: String
    val includeOnlineRecsSubtitle: String
    val translationLanguage: String
    val langRussian: String
    val langEnglish: String
    val langSpanish: String
    val langGerman: String
    val langFrench: String
    val langJapanese: String
    val sectionOfflineStorage: String
    val audioCacheUsed: String
    val pinnedDownloadsUsed: String
    val cacheLimit: String
    val clearAudioCache: String
    val clearPinnedDownloads: String
    val clearAudioCacheConfirmTitle: String
    val clearAudioCacheConfirmMessage: String
    val clearPinnedConfirmTitle: String
    val clearPinnedConfirmMessage: String
    val cacheCleared: String
    val downloadsCleared: String
    val sectionStats: String
    val viewStats: String
    val sectionSessions: String
    val currentDevice: String
    val revoke: String
    val revokeSessionTitle: String
    val revokeSessionMessage: String
    val sessionRevoked: String
    val signOut: String
    val signOutConfirmTitle: String
    val signOutConfirmMessage: String
    val appVersion: String

    // Stats
    val statsTitle: String
    val statsRange7d: String
    val statsRange30d: String
    val statsRangeAll: String
    val totalPlays: String
    val totalListeningTime: String
    val topTracks: String
    val topArtistsStats: String
    val emptyStatsTitle: String
    val emptyStatsSubtitle: String

    // Common
    val cancel: String
    val save: String
    val create: String
    val delete: String
    val edit: String
    val rename: String
    val retry: String
    val close: String
    val ok: String
    val error: String
    val loading: String
    val remove: String
    val confirm: String
    val clear: String
    val back: String
    val refresh: String
    val unknownArtist: String
    val unknownAlbum: String
    val untitledTrack: String
    val networkError: String
    val offlineActionQueued: String
    val yes: String
    val no: String
    val done: String

    // Account Drawer, Home Filters, Create Sheet, Categorized Settings & Bento Stats
    val navCreate: String
    val openAccountMenu: String
    val viewAccountAndSettings: String
    val settingsAndPrivacy: String
    val homeFilterAll: String
    val homeFilterMusic: String
    val homeFilterMixes: String
    val homeFilterOnline: String
    val createSheetTitle: String
    val createPlaylistSubtitle: String
    val startRadioSubtitle: String
    val syncLibrarySubtitle: String
    val settingsCategoryAccount: String
    val settingsCategoryAppearance: String
    val settingsCategoryPlayback: String
    val settingsCategoryStorage: String
    val settingsCategoryAbout: String
    val toggleOn: String
    val toggleOff: String
    val syncShort: String
    val seeAll: String
    val statsPeriod7dHeading: String
    val statsPeriod30dHeading: String
    val statsPeriodAllHeading: String
    val minutesListened: String
    val favoriteArtist: String
    val favoriteTrack: String
    val emptyRecentTitle: String
    val emptyRecentSubtitle: String

    fun sessionsCount(count: Int): String = if (isRussian) {
        "$count ${pluralRu(count, "активная сессия", "активные сессии", "активных сессий")}"
    } else {
        if (count == 1) "1 active session" else "$count active sessions"
    }

    fun tracksCount(count: Int): String = if (isRussian) {
        "$count ${pluralRu(count, "трек", "трека", "треков")}"
    } else {
        if (count == 1) "1 track" else "$count tracks"
    }

    fun albumsCount(count: Int): String = if (isRussian) {
        "$count ${pluralRu(count, "альбом", "альбома", "альбомов")}"
    } else {
        if (count == 1) "1 album" else "$count albums"
    }

    fun artistsCount(count: Int): String = if (isRussian) {
        "$count ${pluralRu(count, "исполнитель", "исполнителя", "исполнителей")}"
    } else {
        if (count == 1) "1 artist" else "$count artists"
    }

    fun playsCount(count: Int): String = if (isRussian) {
        "$count ${pluralRu(count, "прослушивание", "прослушивания", "прослушиваний")}"
    } else {
        if (count == 1) "1 play" else "$count plays"
    }

    fun becauseYouListenedTitle(seed: String): String =
        "$becauseYouListenedTo $seed"

    fun sleepTimerMinutes(minutes: Int): String = if (isRussian) {
        "$minutes мин"
    } else {
        "$minutes min"
    }

    fun cacheLimitLabel(bytes: Long): String {
        val gb = bytes / (1024.0 * 1024.0 * 1024.0)
        return if (gb >= 1.0) {
            val formatted = if (gb % 1.0 < 0.05) gb.toInt().toString() else String.format(Locale.US, "%.1f", gb)
            if (isRussian) "$formatted ГБ" else "$formatted GB"
        } else {
            val mb = (bytes / (1024L * 1024L)).coerceAtLeast(0L)
            if (isRussian) "$mb МБ" else "$mb MB"
        }
    }

    fun deletePlaylistConfirmFor(name: String): String = if (isRussian) {
        "Удалить плейлист «$name»? Это действие нельзя отменить."
    } else {
        "Delete playlist \"$name\"? This action cannot be undone."
    }

    fun errorWithMessage(message: String): String =
        if (message.isBlank()) error else "$error: $message"

}

object EnglishStrings : MwlStrings {
    override val isRussian = false

    // App & Auth
    override val appName = "MWL Music"
    override val signIn = "Sign in"
    override val signInSubtitle = "Connect to your self-hosted MWL server"
    override val register = "Register"
    override val registerSubtitle = "Create an account using an invite code"
    override val serverUrl = "Server URL"
    override val serverUrlPlaceholder = "https://music.example.com"
    override val serverHint = "Include http:// or https://"
    override val username = "Username"
    override val password = "Password"
    override val inviteCode = "Invite code"
    override val inviteCodeOptional = "Invite code (optional)"
    override val cleartextHttpWarning = "Using unencrypted HTTP. Credentials and audio will be sent without TLS."
    override val validationServerUrlRequired = "Enter a server URL"
    override val validationServerUrlInvalid = "Enter a valid http:// or https:// URL"
    override val validationUsernameRequired = "Enter your username"
    override val validationPasswordRequired = "Enter your password"
    override val validationPasswordMinLength = "Password must be at least 8 characters"
    override val validationInviteRequired = "Enter an invite code to register"
    override val switchToRegister = "Have an invite code? Register"
    override val switchToSignIn = "Already have an account? Sign in"
    override val signingIn = "Signing in..."
    override val registering = "Creating account..."
    override val createAccount = "Create account"

    // Navigation Tabs
    override val navHome = "Home"
    override val navSearch = "Search"
    override val navLibrary = "Library"
    override val navSettings = "Settings"

    // Home
    override val homeGreetingMorning = "Good morning"
    override val homeGreetingAfternoon = "Good afternoon"
    override val homeGreetingEvening = "Good evening"
    override val homeGreetingNight = "Good night"
    override val quickPicks = "Quick picks"
    override val recentlyPlayed = "Recently played"
    override val madeForYou = "Made for you"
    override val recommendedTracks = "Recommended tracks"
    override val becauseYouListenedTo = "Because you listened to"
    override val topArtists = "Top artists"
    override val discoverOnline = "Discover online"
    override val offlineModeBanner = "Offline mode"
    override val offlineModeSubtitle = "Showing cached and pinned library items"
    override val pullToRefresh = "Pull to refresh"
    override val homeEmptyTitle = "Your feed is quiet"
    override val homeEmptySubtitle = "Play a few tracks from your library to unlock personalized mixes."

    // Search
    override val searchHint = "Search tracks, albums, artists..."
    override val searchLocalTab = "Local"
    override val searchOnlineTab = "Online"
    override val trendingOnline = "Trending online"
    override val sectionTracks = "Tracks"
    override val sectionAlbums = "Albums"
    override val sectionArtists = "Artists"
    override val importToLibrary = "Import to library"
    override val inLibraryBadge = "In library"
    override val importing = "Importing"
    override val importCompleted = "Completed"
    override val importFailed = "Failed"
    override val importCancelled = "Cancelled"
    override val importQueued = "Queued"
    override val cancelJob = "Cancel"
    override val importJobsHeader = "Import jobs"
    override val searchEmptyPromptTitle = "Find your next listen"
    override val searchEmptyPromptSubtitle = "Search your library or switch to Online to discover and import music."
    override val searchNoResultsTitle = "No results found"
    override val searchNoResultsSubtitle = "Try a different keyword or search online."
    override val clearSearch = "Clear search"

    // Library
    override val libraryTabTracks = "Tracks"
    override val libraryTabLiked = "Liked"
    override val libraryTabAlbums = "Albums"
    override val libraryTabArtists = "Artists"
    override val libraryTabPlaylists = "Playlists"
    override val libraryTabDownloads = "Downloads"
    override val sortTitle = "Title"
    override val sortRecent = "Recent"
    override val sortAdded = "Added"
    override val sortYearDesc = "Year (newest)"
    override val sortYearAsc = "Year (oldest)"
    override val sortArtist = "Artist"
    override val sortBy = "Sort by"
    override val playAll = "Play all"
    override val shuffleAll = "Shuffle"
    override val newPlaylist = "New playlist"
    override val loadMore = "Load more"
    override val endOfList = "End of list"
    override val emptyTracksTitle = "No tracks yet"
    override val emptyTracksSubtitle = "Sync your server library or import tracks from Search."
    override val emptyLikedTitle = "No liked tracks"
    override val emptyLikedSubtitle = "Tap the heart icon on any track to save it here."
    override val emptyAlbumsTitle = "No albums yet"
    override val emptyAlbumsSubtitle = "Albums from your server will appear here."
    override val emptyArtistsTitle = "No artists yet"
    override val emptyArtistsSubtitle = "Artists from your server will appear here."
    override val emptyPlaylistsTitle = "No playlists yet"
    override val emptyPlaylistsSubtitle = "Create a playlist to organize your favorite tracks."
    override val emptyDownloadsTitle = "No offline downloads"
    override val emptyDownloadsSubtitle = "Pin tracks from their menu to listen without a connection."

    // Details
    override val albumLabel = "Album"
    override val artistLabel = "Artist"
    override val playlistLabel = "Playlist"
    override val mixLabel = "Mix"
    override val artistBio = "Biography"
    override val artistAlbums = "Albums"
    override val artistTopTracks = "Popular tracks"
    override val showMore = "Show more"
    override val showLess = "Show less"
    override val similarArtists = "Similar artists"
    override val startRadio = "Start radio"
    override val radio = "Radio"
    override val renamePlaylist = "Rename playlist"
    override val editPlaylist = "Edit playlist"
    override val deletePlaylist = "Delete playlist"
    override val deletePlaylistConfirmTitle = "Delete playlist?"
    override val deletePlaylistConfirmMessage = "This playlist will be permanently deleted."
    override val playlistName = "Playlist name"
    override val playlistDescription = "Description (optional)"
    override val removeFromPlaylist = "Remove from playlist"
    override val moveUp = "Move up"
    override val moveDown = "Move down"
    override val emptyPlaylistTitle = "Playlist is empty"
    override val emptyPlaylistSubtitle = "Add tracks from your library or search results."
    override val emptyMixTitle = "No tracks in this mix"
    override val emptyMixSubtitle = "Try refreshing later after listening to more music."

    // MiniPlayer & Now Playing
    override val nowPlaying = "Now playing"
    override val play = "Play"
    override val pause = "Pause"
    override val nextTrack = "Next track"
    override val previousTrack = "Previous track"
    override val shuffle = "Shuffle"
    override val shuffleOn = "Shuffle on"
    override val shuffleOff = "Shuffle off"
    override val repeatOff = "Repeat off"
    override val repeatAll = "Repeat all"
    override val repeatOne = "Repeat one"
    override val lyrics = "Lyrics"
    override val upNext = "Up next"
    override val queue = "Queue"
    override val clearQueue = "Clear queue"
    override val emptyQueue = "Your queue is empty"
    override val sleepTimer = "Sleep timer"
    override val sleepTimerOff = "Off"
    override val sleepTimer15m = "15 min"
    override val sleepTimer30m = "30 min"
    override val sleepTimer45m = "45 min"
    override val sleepTimer60m = "60 min"
    override val sleepTimerEndOfTrack = "End of track"
    override val sleepTimerActive = "Timer active"
    override val translate = "Translate"
    override val translating = "Translating..."
    override val hideTranslation = "Hide translation"
    override val romanize = "Romanize"
    override val romanizing = "Romanizing..."
    override val hideRomanization = "Hide romanization"
    override val noLyricsFound = "No lyrics found for this track"
    override val lyricsError = "Could not load lyrics"
    override val previewBadge = "Preview"
    override val offlineBadge = "Offline"
    override val onlineBadge = "Online"
    override val buffering = "Buffering..."
    override val like = "Like"
    override val unlike = "Unlike"
    override val moreActions = "More actions"
    override val collapsePlayer = "Collapse player"
    override val expandPlayer = "Expand player"
    override val openPlayer = "Open player"
    override val saveQueueAsPlaylist = "Save queue as playlist"
    override val playbackSpeed = "Speed"
    override val seekSlider = "Playback position"

    // Track Actions & Playlist Picker
    override val playNext = "Play next"
    override val addToQueue = "Add to queue"
    override val addToPlaylist = "Add to playlist"
    override val saveOffline = "Save offline"
    override val removeOffline = "Remove offline"
    override val downloading = "Downloading..."
    override val downloaded = "Downloaded"
    override val goToAlbum = "Go to album"
    override val goToArtist = "Go to artist"
    override val choosePlaylist = "Add to playlist"
    override val noPlaylistsYet = "No playlists yet"
    override val createPlaylistFirst = "Create your first playlist to save this track."
    override val addedToQueue = "Added to queue"
    override val playingNext = "Playing next"
    override val addedToPlaylist = "Added to playlist"
    override val savedOffline = "Saved for offline playback"
    override val removedOffline = "Removed offline copy"
    override val importStarted = "Import started"
    override val trackLiked = "Added to Liked"
    override val trackUnliked = "Removed from Liked"
    override val radioStarted = "Started radio mix"
    override val playlistCreated = "Playlist created"
    override val playlistUpdated = "Playlist updated"
    override val playlistDeleted = "Playlist deleted"

    // Settings
    override val sectionAccount = "Account"
    override val sectionServer = "Server"
    override val syncLibraryNow = "Sync library now"
    override val syncing = "Syncing..."
    override val synced = "Library synced"
    override val syncFailed = "Sync failed"
    override val lastSynced = "Last synced"
    override val neverSynced = "Never synced"
    override val sectionAppearance = "Appearance"
    override val themeLabel = "Theme"
    override val themeSystem = "System"
    override val themeDark = "Dark"
    override val themeLight = "Light"
    override val dynamicColor = "Dynamic color"
    override val dynamicColorSubtitle = "Use wallpaper colors on Android 12+"
    override val languageLabel = "Language"
    override val languageAuto = "System default"
    override val languageEnglish = "English"
    override val languageRussian = "Русский"
    override val sectionPlayback = "Playback & recommendations"
    override val includeOnlineRecs = "Include online recommendations"
    override val includeOnlineRecsSubtitle = "Show discoverable online tracks in Home feeds"
    override val translationLanguage = "Lyrics translation language"
    override val langRussian = "Russian"
    override val langEnglish = "English"
    override val langSpanish = "Spanish"
    override val langGerman = "German"
    override val langFrench = "French"
    override val langJapanese = "Japanese"
    override val sectionOfflineStorage = "Offline storage"
    override val audioCacheUsed = "Audio cache used"
    override val pinnedDownloadsUsed = "Pinned downloads used"
    override val cacheLimit = "Cache limit"
    override val clearAudioCache = "Clear audio cache"
    override val clearPinnedDownloads = "Clear pinned downloads"
    override val clearAudioCacheConfirmTitle = "Clear audio cache?"
    override val clearAudioCacheConfirmMessage = "Cached streams will be removed. Pinned downloads stay available offline."
    override val clearPinnedConfirmTitle = "Clear pinned downloads?"
    override val clearPinnedConfirmMessage = "All saved offline tracks will be deleted from this device."
    override val cacheCleared = "Audio cache cleared"
    override val downloadsCleared = "Pinned downloads cleared"
    override val sectionStats = "Listening stats"
    override val viewStats = "View listening stats"
    override val sectionSessions = "Active sessions"
    override val currentDevice = "Current device"
    override val revoke = "Revoke"
    override val revokeSessionTitle = "Revoke session?"
    override val revokeSessionMessage = "That device will be signed out and must sign in again."
    override val sessionRevoked = "Session revoked"
    override val signOut = "Sign out"
    override val signOutConfirmTitle = "Sign out?"
    override val signOutConfirmMessage = "You will be signed out and local offline data will be cleared."
    override val appVersion = "App version"

    // Stats
    override val statsTitle = "Listening stats"
    override val statsRange7d = "7 days"
    override val statsRange30d = "30 days"
    override val statsRangeAll = "All time"
    override val totalPlays = "Total plays"
    override val totalListeningTime = "Listening time"
    override val topTracks = "Top tracks"
    override val topArtistsStats = "Top artists"
    override val emptyStatsTitle = "No listening stats yet"
    override val emptyStatsSubtitle = "Start playing tracks to track your listening history."

    // Common
    override val cancel = "Cancel"
    override val save = "Save"
    override val create = "Create"
    override val delete = "Delete"
    override val edit = "Edit"
    override val rename = "Rename"
    override val retry = "Retry"
    override val close = "Close"
    override val ok = "OK"
    override val error = "Error"
    override val loading = "Loading..."
    override val remove = "Remove"
    override val confirm = "Confirm"
    override val clear = "Clear"
    override val back = "Back"
    override val refresh = "Refresh"
    override val unknownArtist = "Unknown artist"
    override val unknownAlbum = "Unknown album"
    override val untitledTrack = "Untitled track"
    override val networkError = "Network error. Check your connection."
    override val offlineActionQueued = "Saved offline. Will sync when online."
    override val yes = "Yes"
    override val no = "No"
    override val done = "Done"

    // Account Drawer, Home Filters, Create Sheet, Categorized Settings & Bento Stats
    override val navCreate = "Create"
    override val openAccountMenu = "Open account menu"
    override val viewAccountAndSettings = "Account & settings"
    override val settingsAndPrivacy = "Settings and privacy"
    override val homeFilterAll = "All"
    override val homeFilterMusic = "Music"
    override val homeFilterMixes = "Mixes"
    override val homeFilterOnline = "Online"
    override val createSheetTitle = "Create"
    override val createPlaylistSubtitle = "Build a playlist from your library"
    override val startRadioSubtitle = "Endless mix tailored to your taste"
    override val syncLibrarySubtitle = "Refresh tracks, likes and playlists"
    override val settingsCategoryAccount = "Account & sessions"
    override val settingsCategoryAppearance = "Appearance & language"
    override val settingsCategoryPlayback = "Playback & lyrics"
    override val settingsCategoryStorage = "Storage & offline"
    override val settingsCategoryAbout = "About"
    override val toggleOn = "On"
    override val toggleOff = "Off"
    override val syncShort = "Sync"
    override val seeAll = "See all"
    override val statsPeriod7dHeading = "This week"
    override val statsPeriod30dHeading = "Last 30 days"
    override val statsPeriodAllHeading = "All time"
    override val minutesListened = "Minutes listened"
    override val favoriteArtist = "Top artist"
    override val favoriteTrack = "Top track"
    override val emptyRecentTitle = "Nothing played recently"
    override val emptyRecentSubtitle = "Tracks you listen to will appear here"
}

object RussianStrings : MwlStrings {
    override val isRussian = true

    // App & Auth
    override val appName = "MWL Music"
    override val signIn = "Войти"
    override val signInSubtitle = "Подключитесь к вашему серверу MWL"
    override val register = "Регистрация"
    override val registerSubtitle = "Создайте аккаунт по коду приглашения"
    override val serverUrl = "Адрес сервера"
    override val serverUrlPlaceholder = "https://music.example.com"
    override val serverHint = "Укажите протокол http:// или https://"
    override val username = "Имя пользователя"
    override val password = "Пароль"
    override val inviteCode = "Код приглашения"
    override val inviteCodeOptional = "Код приглашения (необязательно)"
    override val cleartextHttpWarning = "Используется незашифрованный HTTP. Учётные данные и аудио передаются без TLS."
    override val validationServerUrlRequired = "Введите адрес сервера"
    override val validationServerUrlInvalid = "Введите корректный URL с http:// или https://"
    override val validationUsernameRequired = "Введите имя пользователя"
    override val validationPasswordRequired = "Введите пароль"
    override val validationPasswordMinLength = "Пароль должен содержать минимум 8 символов"
    override val validationInviteRequired = "Введите код приглашения для регистрации"
    override val switchToRegister = "Есть код приглашения? Регистрация"
    override val switchToSignIn = "Уже есть аккаунт? Войти"
    override val signingIn = "Вход..."
    override val registering = "Создание аккаунта..."
    override val createAccount = "Создать аккаунт"

    // Navigation Tabs
    override val navHome = "Главная"
    override val navSearch = "Поиск"
    override val navLibrary = "Медиатека"
    override val navSettings = "Настройки"

    // Home
    override val homeGreetingMorning = "Доброе утро"
    override val homeGreetingAfternoon = "Добрый день"
    override val homeGreetingEvening = "Добрый вечер"
    override val homeGreetingNight = "Доброй ночи"
    override val quickPicks = "Быстрый выбор"
    override val recentlyPlayed = "Недавно прослушано"
    override val madeForYou = "Сделано для вас"
    override val recommendedTracks = "Рекомендуемые треки"
    override val becauseYouListenedTo = "Потому что вы слушали"
    override val topArtists = "Популярные исполнители"
    override val discoverOnline = "Открыть онлайн"
    override val offlineModeBanner = "Офлайн-режим"
    override val offlineModeSubtitle = "Показаны кэшированные и сохранённые треки"
    override val pullToRefresh = "Потяните для обновления"
    override val homeEmptyTitle = "Пока здесь пусто"
    override val homeEmptySubtitle = "Послушайте несколько треков из медиатеки, чтобы получить подборки."

    // Search
    override val searchHint = "Поиск треков, альбомов, исполнителей..."
    override val searchLocalTab = "Медиатека"
    override val searchOnlineTab = "Онлайн"
    override val trendingOnline = "Популярное онлайн"
    override val sectionTracks = "Треки"
    override val sectionAlbums = "Альбомы"
    override val sectionArtists = "Исполнители"
    override val importToLibrary = "Добавить в медиатеку"
    override val inLibraryBadge = "В медиатеке"
    override val importing = "Импорт"
    override val importCompleted = "Готово"
    override val importFailed = "Ошибка"
    override val importCancelled = "Отменено"
    override val importQueued = "В очереди"
    override val cancelJob = "Отменить"
    override val importJobsHeader = "Задачи импорта"
    override val searchEmptyPromptTitle = "Найдите любимую музыку"
    override val searchEmptyPromptSubtitle = "Ищите в своей медиатеке или перейдите во вкладку «Онлайн» для импорта."
    override val searchNoResultsTitle = "Ничего не найдено"
    override val searchNoResultsSubtitle = "Попробуйте другой запрос или поищите онлайн."
    override val clearSearch = "Очистить поиск"

    // Library
    override val libraryTabTracks = "Треки"
    override val libraryTabLiked = "Любимые"
    override val libraryTabAlbums = "Альбомы"
    override val libraryTabArtists = "Исполнители"
    override val libraryTabPlaylists = "Плейлисты"
    override val libraryTabDownloads = "Загрузки"
    override val sortTitle = "По названию"
    override val sortRecent = "Недавние"
    override val sortAdded = "По дате добавления"
    override val sortYearDesc = "Сначала новые"
    override val sortYearAsc = "Сначала старые"
    override val sortArtist = "По исполнителю"
    override val sortBy = "Сортировка"
    override val playAll = "Слушать все"
    override val shuffleAll = "Перемешать"
    override val newPlaylist = "Новый плейлист"
    override val loadMore = "Загрузить ещё"
    override val endOfList = "Конец списка"
    override val emptyTracksTitle = "Треков пока нет"
    override val emptyTracksSubtitle = "Синхронизируйте библиотеку или импортируйте треки через поиск."
    override val emptyLikedTitle = "Нет любимых треков"
    override val emptyLikedSubtitle = "Нажмите на сердце рядом с треком, чтобы сохранить его сюда."
    override val emptyAlbumsTitle = "Альбомов пока нет"
    override val emptyAlbumsSubtitle = "Альбомы с вашего сервера появятся здесь."
    override val emptyArtistsTitle = "Исполнителей пока нет"
    override val emptyArtistsSubtitle = "Исполнители с вашего сервера появятся здесь."
    override val emptyPlaylistsTitle = "Плейлистов пока нет"
    override val emptyPlaylistsSubtitle = "Создайте плейлист для любимых подборок."
    override val emptyDownloadsTitle = "Нет сохранённых треков"
    override val emptyDownloadsSubtitle = "Сохраняйте треки офлайн через меню действий."

    // Details
    override val albumLabel = "Альбом"
    override val artistLabel = "Исполнитель"
    override val playlistLabel = "Плейлист"
    override val mixLabel = "Микс"
    override val artistBio = "Биография"
    override val artistAlbums = "Альбомы"
    override val artistTopTracks = "Популярные треки"
    override val showMore = "Показать полностью"
    override val showLess = "Свернуть"
    override val similarArtists = "Похожие исполнители"
    override val startRadio = "Запустить радио"
    override val radio = "Радио"
    override val renamePlaylist = "Переименовать плейлист"
    override val editPlaylist = "Изменить плейлист"
    override val deletePlaylist = "Удалить плейлист"
    override val deletePlaylistConfirmTitle = "Удалить плейлист?"
    override val deletePlaylistConfirmMessage = "Плейлист будет удалён без возможности восстановления."
    override val playlistName = "Название плейлиста"
    override val playlistDescription = "Описание (необязательно)"
    override val removeFromPlaylist = "Удалить из плейлиста"
    override val moveUp = "Выше"
    override val moveDown = "Ниже"
    override val emptyPlaylistTitle = "Плейлист пуст"
    override val emptyPlaylistSubtitle = "Добавьте треки из медиатеки или поиска."
    override val emptyMixTitle = "В этом миксе нет треков"
    override val emptyMixSubtitle = "Попробуйте обновить позже после прослушивания музыки."

    // MiniPlayer & Now Playing
    override val nowPlaying = "Сейчас играет"
    override val play = "Воспроизвести"
    override val pause = "Пауза"
    override val nextTrack = "Следующий трек"
    override val previousTrack = "Предыдущий трек"
    override val shuffle = "Перемешать"
    override val shuffleOn = "Перемешивание включено"
    override val shuffleOff = "Перемешивание выключено"
    override val repeatOff = "Без повтора"
    override val repeatAll = "Повторять всё"
    override val repeatOne = "Повторять трек"
    override val lyrics = "Текст песни"
    override val upNext = "Далее"
    override val queue = "Очередь"
    override val clearQueue = "Очистить очередь"
    override val emptyQueue = "Очередь пуста"
    override val sleepTimer = "Таймер сна"
    override val sleepTimerOff = "Выкл"
    override val sleepTimer15m = "15 мин"
    override val sleepTimer30m = "30 мин"
    override val sleepTimer45m = "45 мин"
    override val sleepTimer60m = "60 мин"
    override val sleepTimerEndOfTrack = "В конце трека"
    override val sleepTimerActive = "Таймер активен"
    override val translate = "Перевести"
    override val translating = "Перевод..."
    override val hideTranslation = "Скрыть перевод"
    override val romanize = "Романизация"
    override val romanizing = "Транслитерация..."
    override val hideRomanization = "Скрыть романизацию"
    override val noLyricsFound = "Текст песни не найден"
    override val lyricsError = "Не удалось загрузить текст"
    override val previewBadge = "Предпросмотр"
    override val offlineBadge = "Офлайн"
    override val onlineBadge = "Онлайн"
    override val buffering = "Буферизация..."
    override val like = "Нравится"
    override val unlike = "Убрать из любимых"
    override val moreActions = "Ещё"
    override val collapsePlayer = "Свернуть плеер"
    override val expandPlayer = "Развернуть плеер"
    override val openPlayer = "Открыть плеер"
    override val saveQueueAsPlaylist = "Сохранить очередь как плейлист"
    override val playbackSpeed = "Скорость"
    override val seekSlider = "Позиция воспроизведения"

    // Track Actions & Playlist Picker
    override val playNext = "Воспроизвести следующим"
    override val addToQueue = "В очередь"
    override val addToPlaylist = "Добавить в плейлист"
    override val saveOffline = "Сохранить офлайн"
    override val removeOffline = "Удалить из офлайна"
    override val downloading = "Загрузка..."
    override val downloaded = "Загружено"
    override val goToAlbum = "К альбому"
    override val goToArtist = "К исполнителю"
    override val choosePlaylist = "Выберите плейлист"
    override val noPlaylistsYet = "Плейлистов пока нет"
    override val createPlaylistFirst = "Создайте первый плейлист, чтобы сохранить трек."
    override val addedToQueue = "Добавлено в очередь"
    override val playingNext = "Включится следующим"
    override val addedToPlaylist = "Добавлено в плейлист"
    override val savedOffline = "Сохранено для офлайна"
    override val removedOffline = "Офлайн-копия удалена"
    override val importStarted = "Импорт запущен"
    override val trackLiked = "Добавлено в любимые"
    override val trackUnliked = "Удалено из любимых"
    override val radioStarted = "Радио запущено"
    override val playlistCreated = "Плейлист создан"
    override val playlistUpdated = "Плейлист обновлён"
    override val playlistDeleted = "Плейлист удалён"

    // Settings
    override val sectionAccount = "Аккаунт"
    override val sectionServer = "Сервер"
    override val syncLibraryNow = "Синхронизировать сейчас"
    override val syncing = "Синхронизация..."
    override val synced = "Медиатека синхронизирована"
    override val syncFailed = "Ошибка синхронизации"
    override val lastSynced = "Последняя синхронизация"
    override val neverSynced = "Не выполнялась"
    override val sectionAppearance = "Оформление"
    override val themeLabel = "Тема"
    override val themeSystem = "Системная"
    override val themeDark = "Тёмная"
    override val themeLight = "Светлая"
    override val dynamicColor = "Динамические цвета"
    override val dynamicColorSubtitle = "Палитра обоев на Android 12+"
    override val languageLabel = "Язык"
    override val languageAuto = "Как в системе"
    override val languageEnglish = "English"
    override val languageRussian = "Русский"
    override val sectionPlayback = "Воспроизведение и рекомендации"
    override val includeOnlineRecs = "Онлайн-рекомендации"
    override val includeOnlineRecsSubtitle = "Показывать треки из онлайн-каталога на главной"
    override val translationLanguage = "Язык перевода текстов"
    override val langRussian = "Русский"
    override val langEnglish = "Английский"
    override val langSpanish = "Испанский"
    override val langGerman = "Немецкий"
    override val langFrench = "Французский"
    override val langJapanese = "Японский"
    override val sectionOfflineStorage = "Офлайн-хранилище"
    override val audioCacheUsed = "Аудиокэш"
    override val pinnedDownloadsUsed = "Сохранённые треки"
    override val cacheLimit = "Лимит кэша"
    override val clearAudioCache = "Очистить аудиокэш"
    override val clearPinnedDownloads = "Удалить все загрузки"
    override val clearAudioCacheConfirmTitle = "Очистить аудиокэш?"
    override val clearAudioCacheConfirmMessage = "Кэшированные потоки будут удалены. Сохранённые треки останутся доступны офлайн."
    override val clearPinnedConfirmTitle = "Удалить все загрузки?"
    override val clearPinnedConfirmMessage = "Все сохранённые офлайн-треки будут удалены с этого устройства."
    override val cacheCleared = "Аудиокэш очищен"
    override val downloadsCleared = "Загрузки удалены"
    override val sectionStats = "Статистика"
    override val viewStats = "Статистика прослушиваний"
    override val sectionSessions = "Активные сеансы"
    override val currentDevice = "Текущее устройство"
    override val revoke = "Завершить"
    override val revokeSessionTitle = "Завершить сеанс?"
    override val revokeSessionMessage = "Устройство выйдет из аккаунта и потребует повторного входа."
    override val sessionRevoked = "Сеанс завершён"
    override val signOut = "Выйти"
    override val signOutConfirmTitle = "Выйти из аккаунта?"
    override val signOutConfirmMessage = "Сеанс будет завершён, а локальные офлайн-данные очищены."
    override val appVersion = "Версия приложения"

    // Stats
    override val statsTitle = "Статистика прослушиваний"
    override val statsRange7d = "7 дней"
    override val statsRange30d = "30 дней"
    override val statsRangeAll = "Всё время"
    override val totalPlays = "Прослушиваний"
    override val totalListeningTime = "Время прослушивания"
    override val topTracks = "Топ треков"
    override val topArtistsStats = "Топ исполнителей"
    override val emptyStatsTitle = "Статистики пока нет"
    override val emptyStatsSubtitle = "Включите музыку, чтобы увидеть историю прослушиваний."

    // Common
    override val cancel = "Отмена"
    override val save = "Сохранить"
    override val create = "Создать"
    override val delete = "Удалить"
    override val edit = "Изменить"
    override val rename = "Переименовать"
    override val retry = "Повторить"
    override val close = "Закрыть"
    override val ok = "ОК"
    override val error = "Ошибка"
    override val loading = "Загрузка..."
    override val remove = "Удалить"
    override val confirm = "Подтвердить"
    override val clear = "Очистить"
    override val back = "Назад"
    override val refresh = "Обновить"
    override val unknownArtist = "Неизвестный исполнитель"
    override val unknownAlbum = "Неизвестный альбом"
    override val untitledTrack = "Без названия"
    override val networkError = "Ошибка сети. Проверьте подключение."
    override val offlineActionQueued = "Сохранено офлайн и синхронизируется при подключении."
    override val yes = "Да"
    override val no = "Нет"
    override val done = "Готово"

    // Account Drawer, Home Filters, Create Sheet, Categorized Settings & Bento Stats
    override val navCreate = "Создать"
    override val openAccountMenu = "Открыть меню аккаунта"
    override val viewAccountAndSettings = "Аккаунт и настройки"
    override val settingsAndPrivacy = "Настройки и конфиденциальность"
    override val homeFilterAll = "Все"
    override val homeFilterMusic = "Музыка"
    override val homeFilterMixes = "Миксы"
    override val homeFilterOnline = "Онлайн"
    override val createSheetTitle = "Создать"
    override val createPlaylistSubtitle = "Соберите плейлист из медиатеки"
    override val startRadioSubtitle = "Бесконечный микс по вашему вкусу"
    override val syncLibrarySubtitle = "Обновить треки, лайки и плейлисты"
    override val settingsCategoryAccount = "Аккаунт и сессии"
    override val settingsCategoryAppearance = "Внешний вид и язык"
    override val settingsCategoryPlayback = "Воспроизведение и тексты"
    override val settingsCategoryStorage = "Трафик и офлайн-режим"
    override val settingsCategoryAbout = "О приложении"
    override val toggleOn = "Включено"
    override val toggleOff = "Выключено"
    override val syncShort = "Синхрон."
    override val seeAll = "Все"
    override val statsPeriod7dHeading = "На этой неделе"
    override val statsPeriod30dHeading = "За последние 30 дней"
    override val statsPeriodAllHeading = "За всё время"
    override val minutesListened = "Сколько минут прослушано"
    override val favoriteArtist = "Любимый исполнитель"
    override val favoriteTrack = "Любимый трек"
    override val emptyRecentTitle = "Недавних прослушиваний нет"
    override val emptyRecentSubtitle = "Здесь появятся треки, которые вы слушали"
}

val LocalStrings = staticCompositionLocalOf<MwlStrings> { EnglishStrings }

fun resolveStrings(language: AppLanguage, locale: Locale = Locale.getDefault()): MwlStrings {
    return when (language) {
        AppLanguage.EN -> EnglishStrings
        AppLanguage.RU -> RussianStrings
        AppLanguage.AUTO -> if (locale.language.equals("ru", ignoreCase = true)) {
            RussianStrings
        } else {
            EnglishStrings
        }
    }
}

private fun pluralRu(count: Int, one: String, few: String, many: String): String {
    val n = kotlin.math.abs(count) % 100
    val n1 = n % 10
    return when {
        n in 11..19 -> many
        n1 == 1 -> one
        n1 in 2..4 -> few
        else -> many
    }
}
