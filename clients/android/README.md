# MWL Android Client

Native Kotlin Jetpack Compose + Media3 Android client for MWL v2 (`com.mwl.music`).

## Tech Stack

| Component | Version / Config |
| :--- | :--- |
| Kotlin / AGP / Gradle | Kotlin `2.1.0`, AGP `8.7.3`, Gradle `9.6.0` |
| SDK Levels | `minSdk 26`, `compileSdk 35`, `targetSdk 35` |
| UI | Compose BOM `2024.12.01`, Material Design 3, `material-icons-extended` |
| Playback | Media3 `1.5.1` (`exoplayer`, `session`, `datasource-okhttp`) |
| Networking & JSON | OkHttp `4.12.0`, `kotlinx-serialization-json` `1.7.3` |
| Images & Palette | Coil `2.7.0`, `androidx.palette:palette-ktx` `1.0.0` |
| Security | `androidx.security:security-crypto` `1.1.0-alpha06` (`EncryptedSharedPreferences`) |
| Architecture | `AndroidViewModel` + `StateFlow`, built-in `SQLiteOpenHelper` |

## Package Layout (`app/src/main/`)

```text
app/src/main/
├── AndroidManifest.xml          # Permissions, networkSecurityConfig, predictive Back, MediaSessionService
├── res/
│   ├── xml/network_security_config.xml  # Cleartext LAN HTTP + system & user CAs
│   ├── drawable/ & mipmap-anydpi-v26/   # Adaptive MWL launcher icon
│   ├── values/ & values-night/          # Light/Dark base themes & strings
└── java/com/mwl/music/
    ├── MwlApplication.kt        # DI container & Coil ImageLoaderFactory (origin-scoped OkHttp)
    ├── data/
    │   ├── Models.kt            # Server DTOs, normalized mixed local/external TrackDto, enums
    │   ├── TokenStore.kt        # EncryptedSharedPreferences + sessionFlow + Keystore recovery
    │   ├── AuthInterceptor.kt   # Origin-scoped Bearer header & single-flight generation-guarded refresh
    │   ├── MwlApiClient.kt      # Typed /api/v1/* client & safe URL normalization (no !!)
    │   ├── OfflineStore.kt      # SQLite mirror (mwl_offline.db), pinned downloads, FIFO pending_ops
    │   ├── OfflineCacheManager.kt # SchemeRoutingDataSource (file:// vs SimpleCache) & MutableLruCacheEvictor
    │   ├── SettingsStore.kt     # Theme, dynamic color, language, cache cap, translate lang, online recs
    │   ├── LrcParser.kt         # Multi-timestamp, [offset:], sorted binary-search LRC parser
    │   ├── TranslationAligner.kt # [[MWL:n]] marker-safe translation aligner
    │   ├── Romanizer.kt         # Script detection & offline Kana/Cyrillic transliteration
    │   └── AudioFormatters.kt   # Duration, bitrate/codec quality badge, and byte formatting
    ├── player/
    │   ├── MwlPlaybackService.kt # Foreground MediaSessionService, bitmap loader, ExoPlayer repeat hook
    │   ├── PlaybackManager.kt   # MediaController bridge, queue, sleep timer, play reporting, Repeat One dedup
    │   └── CoverPaletteExtractor.kt # Palette extraction with WCAG >= 4.5:1 dark luminance clamping
    └── ui/
        ├── MainActivity.kt      # Edge-to-edge shell, StatusBarScrim, ModalNavigationDrawer, CreateActionSheet
        ├── theme/MwlTheme.kt    # Dark/Light/Dynamic Material 3 schemes, extended tokens, TabularTextStyle
        ├── i18n/Strings.kt      # @Immutable interface MwlStrings (EnglishStrings / RussianStrings)
        ├── components/          # Artwork (Coil), TrackListItem, CommonStates (sheets/dialogs/cards)
        ├── viewmodel/MainViewModel.kt # Navigation, home/search/library/detail/settings/lyrics state
        └── screens/             # Auth, Home, Search, Library, DetailScreens, Settings,
                                 # MiniPlayerBar, NowPlayingSheet, QueueBottomSheet, SleepTimerSheet
```

## Key Features & Design Decisions

- **Navigation & Spotify-style layout**:
  - Bottom `NavigationBar` (compact `< 600dp`) or `NavigationRail` (landscape/tablet `>= 600dp`) contains `Home`, `Search`, `Library`, and `+ Create` (`New playlist`, `Start radio`, `Sync library now`).
  - Account access lives in the circular avatar on Home (and `NavigationRail` header in landscape), opening a `ModalNavigationDrawer` with profile header, quick sync card, `Listening stats`, `Recently played`, `Downloads`, `Settings and privacy`, and recent tracks.
  - `Home` includes green-accent filter pills (`All`, `Music`, `Mixes`, `Online`) and a 2-column quick-access grid led by a gradient `Liked` tile.
  - `Settings` is a dedicated screen with Back button, 2 quick-toggle tiles (`Theme`, `Discover online`), Account + Sync pill, expandable categories (`Account & sessions`, `Appearance & language`, `Playback & lyrics`, `Storage & offline`), `Stats`, `About`, and bottom pill `Sign out`.
  - `StatsScreen` displays a 2-column Bento highlights grid (minutes listened, top track with cover, top artist with circular avatar, total plays) above ranked lists.
- **Solid `StatusBarScrim`**: Non-interactive `statusBars`-height solid background strip with a 10dp fade below prevents scrolled titles from colliding with or ghosting behind status-bar clocks and icons.
- **Playback reliability**:
  - `OfflineCacheManager` routes `file://` pinned tracks straight to `FileDataSource` (avoiding `SimpleCache` duplication) and `http(s)://` streams through `CacheDataSource`.
  - `MwlPlaybackService` attaches a local `ExoPlayer` listener forwarding `MEDIA_ITEM_TRANSITION_REASON_REPEAT` and auto-transition discontinuities to `PlaybackManager.onServiceRepeatLoop`, deduplicated in a 1500ms window alongside polling fallback so every `Repeat One` loop records exactly one play and honors the `End of track` sleep timer.
  - `CoverPaletteExtractor` clamps backdrop luminance so white controls maintain `>= 4.5:1` contrast.
- **Full localization without DEX overflow**: `MwlStrings` is an `@Immutable interface` implemented by `object EnglishStrings` and `object RussianStrings` (307 properties with Russian pluralization helpers), avoiding the 255-parameter Dalvik constructor limit that causes `VerifyError` on large Kotlin `data class`es.
- **Auth & self-hosted networking**:
  - `res/xml/network_security_config.xml` permits cleartext LAN HTTP (with explicit warning banners in Auth, Drawer, and Settings) and trusts user CAs (for Caddy `tls internal`).
  - `AuthHeaderInterceptor` matches `(scheme, host, port)` strictly so Bearer tokens are never sent to external hosts.
  - `TokenRefreshAuthenticator` and `AuthTokenManager` synchronize refresh with `failedAccessToken` and `sessionGeneration` guards.
  - `TokenStore` catches corrupted Android Keystore states and recreates encrypted preferences cleanly.
- **Offline SQLite mirror (`mwl_offline.db`)**: Tables `tracks`, `albums`, `artists`, `playlists`, `playlist_tracks`, `pinned_tracks`, `lyrics_cache`, `translations_cache`, `pending_ops`, `sync_meta`.

## Build, Test & Lint

> **JDK note**: Use JDK 21 when running `:app:lintDebug` (AGP 8.7.3 fails to parse JDK 25 version strings in `lintAnalyzeDebug`).

```powershell
$env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-21.0.10.7-hotspot"
Set-Location clients/android
.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug :app:lintDebug --no-daemon
```

Output APK: `clients/android/app/build/outputs/apk/debug/app-debug.apk`.

### Unit Test Suites (39 Tests)

| Test File | Tests | Coverage |
| :--- | :---: | :--- |
| `data/AuthTokenManagerTest.kt` | 6 | Single-flight refresh, logout race guard, origin-scoped Bearer header, 401 vs 5xx |
| `data/MwlApiClientTest.kt` | 7 | URL normalization, mixed local/external DTO parsing, errors, pagination |
| `data/LrcParserTest.kt` | 4 | Multi-timestamps, `[offset:]`, unsorted lines, active index binary search |
| `data/TranslationAlignerTest.kt` | 4 | `[[MWL:n]]` markers, contiguous `[n]` fallback, positional fallback |
| `data/RomanizerTest.kt` | 3 | Script detection, Kana digraphs/sokuon/chōonpu, Cyrillic transliteration |
| `data/AudioFormattersTest.kt` | 3 | Duration, quality badge, byte formatting |
| `player/PlaybackLogicTest.kt` | 12 | Repeat cycling, play thresholds, queue edits, `Repeat One` & `END_OF_TRACK` timer |

### Running on Emulator

```powershell
adb install -r clients/android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.mwl.music/.ui.MainActivity
```

Connect to a local server running on the host machine via `http://10.0.2.2:<port>` (or run `adb reverse tcp:<port> tcp:<port>` and use `http://127.0.0.1:<port>`).

## Related Docs

- [../../docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)
- [../../docs/DEVELOPMENT.md](../../docs/DEVELOPMENT.md)
- [../../docs/openapi.yaml](../../docs/openapi.yaml)
- [../../server/README.md](../../server/README.md)
