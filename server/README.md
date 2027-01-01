# MWL v2 Server

Self-hosted TypeScript/Express backend and cookie-authenticated web admin panel for MWL v2. Full endpoint schemas are documented in [../docs/openapi.yaml](../docs/openapi.yaml).

## Layout (`server/`)

```text
server/
├── src/
│   ├── index.ts                 # Entrypoint: config validation, DB open/migrate, HTTP server
│   ├── app.ts                   # Express setup, Helmet CSP, CORS, /health/*, /api/v1/*, /admin
│   ├── config.ts                # Zod-validated environment config (fail-fast on invalid env)
│   ├── errors.ts                # Typed API error helpers & uniform JSON envelope
│   ├── db/
│   │   ├── client.ts            # better-sqlite3 WAL connection helper
│   │   └── migrations.ts        # Schema migrations v1-v8 & FTS5 rebuild
│   ├── middleware/
│   │   ├── auth.ts              # JWT auth, role guard, admin CSRF check
│   │   └── errorHandler.ts      # asyncHandler & error serializer
│   ├── modules/
│   │   ├── auth/router.ts       # Register (invite), login, rotating refresh, logout, sessions
│   │   ├── library/router.ts    # Tracks, albums, artists, artist info, FTS5 search, /sync
│   │   ├── media/router.ts      # Range audio stream, covers, lyrics, translate, romanize
│   │   ├── user/router.ts       # Likes, playlists CRUD, play events, listening stats
│   │   ├── recommendations/     # /home mixes, /radio seed queue, /similar-artists
│   │   ├── discover/            # Deezer/iTunes search, stream/cover proxy, flac.ts (slskd + verification), import jobs
│   │   └── admin/               # Overview, analytics, invites, users, roots, scan, backups, audit
│   └── utils/                   # artists, audit, cookies, crypto, http, paths, settings
├── scripts/
│   ├── create-admin.ts          # Bootstrap first admin account
│   ├── backup-db.ts             # Verified online SQLite backup (.backup() + quick_check)
│   └── migrate-v1-to-v2.ts      # One-shot v1 SQLite database importer
├── public/admin/                # Static web admin UI served at /admin/
└── tests/api.test.mjs           # Node test-runner integration tests
```

## Build, Run & Test

```bash
cd server
cp .env.example .env
npm run build:v2
npm run user:create-admin -- --username admin --password "strong-password"
npm run start:v2
```

Run tests (rebuilds `dist-v2/` automatically):

```bash
npm run test:v2
```

## Environment Variables

Validated by Zod in `server/src/config.ts` (template: [./.env.example](./.env.example)):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` inside Docker) |
| `PORT` | `3001` | HTTP listen port |
| `JWT_SECRET` | *(required)* | Signing secret, minimum 32 characters |
| `JWT_ACCESS_TTL_SEC` | `900` | Access JWT lifetime in seconds (`60`–`86400`) |
| `REFRESH_TOKEN_TTL_DAYS` | `60` | Refresh token lifetime in days (`1`–`365`) |
| `DB_PATH` | `./data/mwl.sqlite` | SQLite database file path (or `:memory:`) |
| `CACHE_DIR` | `./data/cache` | Directory for derived WebP covers and external cache |
| `MUSIC_ROOT` | *(optional)* | Default music library root directory |
| `IMPORT_ROOT` | *(optional)* | Writable library root for imported and auto-persisted tracks (falls back to first enabled root) |
| `ALLOWED_ORIGINS` | *(empty)* | Comma-separated CORS origins (leave empty for native-only) |
| `DEBUG_SQL` | `0` | Set `1` to enable SQL query logging |
| `COOKIE_SECURE` | `1` in prod, `0` otherwise | Set `0` only for local `http://127.0.0.1` cookie testing |
| `TRUST_PROXY` | `false` | Express `trust proxy` value (`0`/`1`/hops/subnet) |
| `UPSTREAM_TIMEOUT_MS` | `7000` | Timeout for external API requests (`1000`–`30000`) |
| `MAX_TRANSLATE_LENGTH` | `15000` | Max input characters for `/translate` and `/romanize` |
| `DISCOVER_ENABLED` | `1` | Enable online discovery endpoints (`0` to disable) |
| `DISCOVER_STREAM_CACHE_MB` | `1024` | Max disk cache in MB for full external streams (`50`–`50000`) |
| `DISCOVER_STREAM_CACHE_TTL_HOURS` | `24` | TTL in hours for cached full external streams (`1`–`720`) |
| `FLAC_ONLY_SEARCH` | `0` | Set `1` to enforce strict FLAC-only discovery search and streaming (no lossy `yt-dlp`/preview fallback) |
| `AUTO_PERSIST_STREAMS` | `1` | Set `1` to auto-save played full external streams into `IMPORT_ROOT/Imports/<Artist>/` |
| `YT_DLP_PATH` | *(optional)* | Explicit path to `yt-dlp` binary for full track imports |
| `YT_DLP_COOKIES_FILE` | *(optional)* | Optional path to a cookies file passed to `yt-dlp` |
| `FFMPEG_PATH` | *(optional)* | Explicit path to `ffmpeg` binary for audio import processing |
| `SLSKD_URL` | *(optional)* | Base URL of an operator-managed `slskd` REST API (no embedded credentials, e.g. `http://127.0.0.1:5030`) |
| `SLSKD_API_KEY` | *(optional)* | API key sent via `X-API-Key` to `slskd` (env-only; never persisted in SQLite `server_settings`) |
| `SLSKD_DOWNLOAD_DIR` | *(optional)* | Local directory where `slskd` stores completed downloads (must be readable by the MWL server) |
| `BACKUP_DIR` | `./data/backups` | Output folder used by `backup-db.js` |
| `BACKUP_KEEP` | `14` | Number of latest SQLite backups to retain |
| `BACKUP_INTERVAL_HOURS` | `24` | Interval used by the `mwl-backup` Compose container |

## Runtime Server Settings (`/api/v1/admin/settings`)

Stored in SQLite `server_settings` and editable live via Web Admin or `PATCH /api/v1/admin/settings`:

| Key | Default | Bounds / Values |
| :--- | :--- | :--- |
| `discoverEnabled` | `config.discoverEnabled` | `boolean` |
| `discoverDefaultProvider` | `'deezer'` | `'deezer' \| 'itunes'` |
| `importRootId` | `null` | Enabled library root ID (falls back to first enabled root) |
| `allowPreviewImport` | `false` | Allow saving 30s previews when full import is unavailable |
| `ytDlpPath` | `config.ytDlpPath` | Safe path string or `null` |
| `maxCoverCacheMb` | `500` | `50`–`50000` MB |
| `scanConcurrency` | `2` | `1`–`8` |
| `lyricsAutoFetch` | `true` | Toggle LRCLIB auto-fetch on cache miss |
| `maxUploadMb` | `250` | `10`–`2048` MB for `/admin/upload-track` |
| `flacOnlySearch` | `config.flacOnlySearch` | `boolean` (disables lossy fallback when `true`) |
| `autoPersistStreams` | `config.autoPersistStreams` | `boolean` (persists played full external streams to `IMPORT_ROOT`) |
| `losslessProvider` | `'slskd'` if `SLSKD_URL` + `SLSKD_API_KEY` set, else `'none'` | `'none' \| 'slskd'` |
| `slskdUrl` | `config.slskdUrl` | Safe `http://` or `https://` URL without credentials, or `null` |
| `slskdDownloadDir` | `config.slskdDownloadDir` | Safe path string or `null` |

`SLSKD_API_KEY` is intentionally read only from the environment and surfaced in `GET`/`PATCH /api/v1/admin/settings` strictly as the boolean `slskdApiKeyConfigured`. Keep secrets out of version control and configure them only in your local `.env`.

## Web Admin Panel (`/admin/`)

Served statically from `server/public/admin/` using HttpOnly `SameSite=Strict` cookies and CSP (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`). Includes modular views for:

- `views-dashboard.js` — overview metrics, memory/storage stats, active scan state
- `views-analytics.js` — play trends, top tracks/artists, format breakdown (`charts.js`)
- `views-library.js` — library roots, scan trigger/cancel, track editing, unavailable cleanup, upload
- `views-discover.js` — Discover settings and import job management
- `views-users.js` — users, role/active toggles, session inspection/revocation, single-use invites
- `views-system.js` — server settings, FTS rebuild, `VACUUM`, cover cache clear, backups, audit logs

## CLI Scripts

### Create Admin User

```bash
npm run user:create-admin -- --username admin --password "STRONG_PASSWORD" [--email admin@example.com]
```

Password must be at least 8 characters; username must be at least 3 characters.

### Verified SQLite Backup

```bash
npm run db:backup
```

Uses `better-sqlite3` online `.backup()` into a temporary file, validates integrity with `PRAGMA quick_check`, atomically promotes `mwl-YYYYMMDD-HHMMSS.sqlite`, and prunes older files beyond `BACKUP_KEEP`.

### Migrate Legacy v1 Database

```bash
npm run db:migrate-v1 -- \
  --source ./database.sqlite \
  --target ./data/mwl.sqlite \
  --music-root /srv/music \
  [--user-map ./uid-map.json]
```

Creates a timestamped `.bak-*` copy of the source DB before reading it read-only and importing into the migrated v2 schema.

## API Domains

- Health: `/health/live`, `/health/ready`
- Auth: `/api/v1/auth/{register,login,refresh,logout,me,sessions}`
- Library: `/api/v1/{tracks,albums,artists,search,sync}`
- Media: `/api/v1/tracks/:id/{stream,cover,lyrics}`, `/api/v1/{albums,artists}/:id/cover`, `/api/v1/{translate,romanize}`
- User: `/api/v1/me/{likes,playlists,plays,stats}`, `/api/v1/user/play-events`
- Recommendations: `/api/v1/recommendations/{home,radio,similar-artists/:artistId}`
- Discover: `/api/v1/discover/{capabilities,search,trending,related,stream,cover,import,jobs}`
- Admin (`role=admin` + CSRF on cookie auth): `/api/v1/admin/{overview,analytics,invites,users,sessions,roots,library/roots,tracks,upload-track,scan,settings,maintenance/*,backups,audit-logs}`

See [../docs/openapi.yaml](../docs/openapi.yaml) for exact parameters, status codes, and payload schemas.

## Related Docs

- [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)
- [../docs/DEVELOPMENT.md](../docs/DEVELOPMENT.md)
- [../deploy/README.md](../deploy/README.md)
