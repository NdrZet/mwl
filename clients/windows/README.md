# MWL Windows Client

Native WinUI 3 Fluent Design desktop client for MWL v2 (`.NET 10`, `net10.0-windows10.0.19041.0`, Windows App SDK 1.7, self-contained `win-x64`).

## Solution Layout

- `Mwl.Core/` — Platform-agnostic library:
  - `Api/MwlApiClient.cs` & `MwlApiException.cs` — Typed `/api/v1/*` HTTP client (auth, cursor pagination, library, playlists, recommendations, discover/imports, sessions, translate, romanize, admin).
  - `Auth/AuthTokens.cs` — Single-flight JWT refresh and rotation handler (`401` retry, logout race guard).
  - `Models/ApiDtos.cs` — Server DTOs including normalized local/external `TrackDto`, recommendations, discover/import jobs, and admin overview models.
  - `Cache/OfflineCacheStore.cs` — Thread-safe SQLite offline store (`cached_tracks`, `cached_lyrics`, `cached_translations`, `cover_entries`, `cached_artist_images`, `pending_ops`, `sync_state`, and local mirror tables for `tracks`, `albums`, `artists`, `playlists`, `playlist_tracks`).
  - `Sync/OfflineSyncService.cs` — Incremental delta sync (`/api/v1/sync`), full catalog sync, and FIFO replay of queued offline mutations (`set_like`, `record_play`, `playlist_*`).
  - `Streaming/LoopbackStreamProxy.cs` — Loopback HTTP/1.1 Range proxy (`127.0.0.1:<freePort>` with per-process secret path token) relaying `Range` + `Authorization: Bearer` for instant FLAC playback while teeing complete `GET` responses to auto-cache.
  - `Playback/PlaybackQueueManager.cs` & `Playback/SleepTimerController.cs` — Queue management (`Shuffle`, `Repeat` `Off`/`All`/`One`, `Play Next`, `Add to Queue`, reorder, remove, snapshot persistence) and sleep timer controller.
  - `Navigation/NavigationHistory.cs` — Back/forward navigation history stack.
  - `Lyrics/LrcParser.cs`, `Lyrics/TranslationAligner.cs`, `Lyrics/Romanizer.cs` — Synced LRC parser, `[[MWL:n]]` marker-safe translation aligner, and romanization fallback (server `/api/v1/romanize` → unauthenticated `dt=rm` → offline Kana/Cyrillic transliteration).
  - `Media/AudioQualityFormatter.cs` — Invariant-culture formatting for codec/sample-rate/bitrate badges and storage sizes.
- `Mwl.Core.Tests/` — xUnit test suite (`CoreTests.cs`, `FeatureTests.cs`, `Phase2Tests.cs`) covering auth refresh, API errors, LRC parsing, translation alignment, romanization, queue/sleep-timer logic, navigation history, loopback streaming proxy, sync replay, and cache eviction.
- `Mwl.Windows/` — WinUI 3 app:
  - Fluent Spotify-style styling in `Styles/FluentTokens.xaml`, `Styles/Controls.xaml`, and `Styles/Templates.xaml` (theme-adaptive Dark & Light resources).
  - Modular `MainWindow` partial classes: `MainWindow.xaml` / `.xaml.cs`, `MainWindow.Navigation.cs`, `MainWindow.Library.cs`, `MainWindow.Discover.cs`, `MainWindow.Playback.cs`, `MainWindow.RightPanel.cs`, `MainWindow.ContextMenus.cs`, `MainWindow.Stats.cs`, `MainWindow.Settings.cs`, `MainWindow.Admin.cs`.
  - Virtualized views (`Home`, `Discover`, `Search`, `Library`, `Liked`, `Downloads`, `Albums`, `AlbumDetail`, `Artists`, `ArtistDetail`, `Playlists`, `PlaylistDetail`, `Stats`, `Settings`, `Admin`), compiled `{x:Bind}` templates, infinite-scroll cursor pagination, sorting, and empty states.
  - `Services/`:
    - `AudioPlayerService.cs` — `MediaPlaybackList` gapless playback, WASAPI output device picker, SMTC metadata/timeline/thumbnail (`StorageFile` + `CreateFromFile`).
    - `CoverLoaderService.cs` — Deduplicated disk cache for covers and external artist images (separate unauthenticated `HttpClient`, strict `image/*` check, 8 MB cap, `DecodePixelWidth` thumbnails, LRU cap).
    - `CoverColorExtractor.cs` — Dominant cover color extraction for the fullscreen lyrics backdrop.
    - `CredentialManagerTokenStore.cs` — Secure token storage backed by Windows Credential Manager.
    - `TrayIconService.cs` — Native Win32 `Shell_NotifyIconW` tray icon (V4 `NOTIFYICONDATAW`, Play/Pause/Prev/Next/Open/Exit menu).
    - `AppSettingsStore.cs` — Atomic JSON settings persistence (`%LOCALAPPDATA%\MWL\settings.json`) and optional Windows startup (`HKCU\...\Run`).
    - `WindowInterop.cs` — Single-instance lock (`Mutex` + `EventWaitHandle`), DPI-aware `MinWidth`/`MinHeight` (`960×600`), `AppWindow` icon, bounds persistence, and `F11` true fullscreen presenter toggle.
    - `Loc.cs` — Runtime-switchable EN/RU localization (`Auto` / `English` / `Русский`).
    - `ViewModels.cs` — Observable view models and row projections.

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause (outside text inputs and interactive controls) |
| `Ctrl+F` | Focus global search |
| `Ctrl+←` / `Ctrl+→` | Previous / Next track (outside text inputs) |
| `M` | Toggle mute |
| `F11` | Toggle true fullscreen window (preserves open lyrics overlay) |
| `Esc` | Exit fullscreen → close lyrics overlay → close queue drawer |

## Fullscreen Lyrics

- Dominant-color vertical gradient backdrop extracted from the current album cover.
- Centered bold lyrics with distance-based opacity fade and hidden scrollbar.
- Hovering the left column reveals quality badge, seek bar, transport controls, volume slider, language selector, `Translate`, and `Romanize`; when idle, only the centered cover, title, and artist remain visible.

## Build, Test, and Publish

```powershell
# Run core unit tests
dotnet test clients/windows/Mwl.Core.Tests/Mwl.Core.Tests.csproj

# Build full solution (Debug)
dotnet build clients/windows/Mwl.Windows.sln -c Debug

# Run tests and publish self-contained win-x64 Release build
./clients/windows/publish.ps1 -Configuration Release -Runtime win-x64
```

## Related Docs

- [../../docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)
- [../../docs/DEVELOPMENT.md](../../docs/DEVELOPMENT.md)
- [../../docs/openapi.yaml](../../docs/openapi.yaml)
- [../../server/README.md](../../server/README.md)
