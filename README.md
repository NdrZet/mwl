# MWL (Private Music Streaming)

MWL v2 is a self-hosted, invite-only music streaming platform featuring a Node.js + SQLite backend, native Windows (WinUI 3) desktop client, native Android (Kotlin Compose / Media3) client, and web admin/player interface.

## Repository Layout

- `server/` — TypeScript/Express v2 API (`/api/v1/*`), SQLite (`WAL` + FTS5 search), non-destructive library scanner, cover resizing/caching, lyrics lookup, translation (`/api/v1/translate`), romanization (`/api/v1/romanize`), auth with `argon2id` + rotating refresh tokens, and cookie-based web admin.
- `clients/windows/` — Native WinUI 3 Fluent Design desktop client (`.NET 10`) and `Mwl.Core` library with unit tests. See [clients/windows/README.md](clients/windows/README.md).
- `clients/android/` — Native Kotlin Jetpack Compose + Media3 client.
- `web_pc/` — Web frontend / admin UI assets.
- `deploy/` — Deployment configuration (`Caddyfile`, backup scripts).

## Key Features

- **Instant lossless streaming**: HTTP `Range` streaming on the server and a local loopback Range proxy on Windows with simultaneous auto-caching of full `GET` streams.
- **Offline mode & sync**: Incremental `/api/v1/sync` delta mirror in SQLite, pinned downloads separate from LRU auto-cache, and FIFO replay of queued offline mutations.
- **Lyrics, translation & romanization**: Synced LRC playback with centered fullscreen view, dominant-color cover backdrop, inline-marker-safe translation (`/api/v1/translate`), and romanization (`/api/v1/romanize` with direct `dt=rm` and offline Kana/Cyrillic fallbacks).
- **Queue & system integration**: `Shuffle`, `Repeat` (`Off`/`All`/`One`), *Play Next* / *Add to Queue*, drag-and-drop reorder, gapless `MediaPlaybackList`, audio output device selection, SMTC timeline/cover integration, system tray, and persisted window/playback state.
- **Security**: No raw filesystem paths exposed to clients; `realpath` containment for media resolution; invite-only registration; per-route rate limits; separate unauthenticated client for third-party artist images.

## Quick Start

### Server (v2)

```bash
cd server
cp .env.example .env
# Configure JWT_SECRET (>= 32 chars), MUSIC_ROOT, CACHE_DIR, and DB_PATH
npm run build:v2
npm run user:create-admin -- --username admin --password "strong-password"
npm run start:v2
```

### Windows Client

```powershell
dotnet test clients/windows/Mwl.Core.Tests/Mwl.Core.Tests.csproj
dotnet build clients/windows/Mwl.Windows.sln -c Debug
./clients/windows/publish.ps1 -Configuration Release -Runtime win-x64
```

## License

For personal use.
