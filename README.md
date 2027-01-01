# MWL (Private Music Streaming)

MWL v2 is a self-hosted, invite-only music streaming platform built around a Node.js + SQLite backend, native Windows (WinUI 3) and Android (Jetpack Compose / Media3) clients, and a cookie-authenticated web admin panel.

## Core Capabilities

- **Lossless direct play**: HTTP `Range` streaming with `ETag`/`If-Range` support and zero server-side transcoding.
- **Offline sync & layered caching**: Incremental `/api/v1/sync` delta mirror with deletion tombstones, separate pinned downloads and LRU auto-cache, and FIFO replay of queued offline mutations (`likes`, `play_events`).
- **Recommendations & online discovery**: Personalized home feed, seed-based radio, similar artists, and SSRF-hardened online preview/search/import via Deezer and iTunes (optional full streaming/import via `yt-dlp`/`ffmpeg`, optional true-FLAC provider via `slskd` with `FLAC_ONLY_SEARCH`, and `AUTO_PERSIST_STREAMS` into `IMPORT_ROOT`).
- **Synced lyrics, translation & romanization**: Sidecar `.lrc`, embedded tags, and LRCLIB lookup with `[[MWL:n]]`-marker-safe translation (`/api/v1/translate`) and romanization (`/api/v1/romanize` plus offline Kana/Cyrillic transliteration).
- **Native clients**:
  - Windows desktop client with Fluent Spotify-style layout, loopback HTTP Range proxy, gapless playback, WASAPI output device picker, SMTC, tray icon, and admin console.
  - Android client with Material 3 Dark/Light/Dynamic themes, runtime RU/EN localization, Spotify-style account drawer, adaptive `NavigationBar`/`NavigationRail`, Media3 background service, Bento listening stats, and deterministic `Repeat One` / `End of track` handling.
- **Security**: `argon2id` passwords, 15-minute HS256 JWTs, rotating SHA-256 refresh tokens with reuse detection, HttpOnly `SameSite=Strict` admin cookies with CSRF protection, `realpath` media containment, and client-side origin-scoped `Authorization` headers.

## Documentation Map

| Area | Document | Contents |
| :--- | :--- | :--- |
| Architecture | [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | System topology, security model, SQLite schema (`v1`–`v8`), streaming/sync/lyrics pipelines |
| Development | [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) | Toolchain prerequisites, local workflows, emulator setup, verification & test commands |
| API Contract | [docs/openapi.yaml](./docs/openapi.yaml) | Complete OpenAPI specification for all 71 `/health/*` and `/api/v1/*` paths |
| Backend & Admin | [server/README.md](./server/README.md) | Server modules, environment variables, runtime settings, web admin, CLI scripts |
| Android Client | [clients/android/README.md](./clients/android/README.md) | Tech stack, package layout, features, offline/auth design, Gradle build & tests |
| Windows Client | [clients/windows/README.md](./clients/windows/README.md) | Solution layout, Fluent UI, keyboard shortcuts, loopback proxy, build & publish |
| Deployment | [deploy/README.md](./deploy/README.md) | Docker Compose, public/internal Caddy TLS, Tailscale, backups & restore |

## Repository Layout

- `server/` — TypeScript/Express v2 API (`/api/v1/*`), SQLite (`WAL` + FTS5), library scanner, cover processing, CLI scripts, and `/admin/` web UI (`server/public/admin/`).
- `clients/windows/` — Native WinUI 3 client (`.NET 10`, Windows App SDK 1.7), `Mwl.Core` shared library, and xUnit tests.
- `clients/android/` — Native Kotlin Jetpack Compose + Media3 client (`compileSdk 35`, `minSdk 26`) with JVM unit tests.
- `deploy/` — `Dockerfile`, `docker-compose.yml`, `docker-compose.prod.yml`, `Caddyfile`, `Caddyfile.internal`, and `nginx/mwl.conf.example`.
- `docs/` — Architecture, development guide, and OpenAPI contract.
- `web_pc/` — Legacy v1 Electron/web frontend retained for historical reference; not used by MWL v2.

## Quick Start

### Server (Local)

```bash
cd server
cp .env.example .env
# Set JWT_SECRET (>= 32 chars), MUSIC_ROOT, CACHE_DIR, and DB_PATH
npm run build:v2
npm run user:create-admin -- --username admin --password "strong-password"
npm run start:v2
```

### Server (Docker Compose + HTTPS)

```bash
cp server/.env.example server/.env
# Set JWT_SECRET inside server/.env
MWL_DOMAIN=music.yourdomain.com MUSIC_HOST_DIR=/path/to/music \
  docker compose -f deploy/docker-compose.yml up -d --build
```

See [deploy/README.md](./deploy/README.md) for LAN/internal CA and Tailscale setups.

### Windows Client

```powershell
dotnet test clients/windows/Mwl.Core.Tests/Mwl.Core.Tests.csproj
dotnet build clients/windows/Mwl.Windows.sln -c Debug
./clients/windows/publish.ps1 -Configuration Release -Runtime win-x64
```

### Android Client

```powershell
# Use JDK 21 for AGP 8.7.3 lint compatibility
$env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-21.0.10.7-hotspot"
Set-Location clients/android
.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug :app:lintDebug --no-daemon
```

## License

For personal use.
