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
│   │   └── migrations.ts        # Schema migrations v1-v9 & FTS5 rebuild
│   ├── middleware/
│   │   ├── auth.ts              # JWT auth, role guard, admin CSRF check
│   │   └── errorHandler.ts      # asyncHandler & error serializer
│   ├── modules/
│   │   ├── auth/router.ts       # Register (invite), login, rotating refresh, logout, sessions
│   │   ├── library/router.ts    # Tracks, albums, artists, artist info, FTS5 search, /sync
│   │   ├── media/router.ts      # Range audio stream, covers, lyrics, translate, romanize
│   │   ├── user/router.ts       # Likes, playlists CRUD, play events (local + external), stats
│   │   ├── recommendations/     # Recommendation Engine v2:
│   │   │   ├── types.ts         #   Shared DTOs, REC_PRESETS, REC_API_ROUTES
│   │   │   ├── materializer.ts  #   Item-item CF, artist graph, global/user stats, taste profiles
│   │   │   ├── scoring.ts       #   O(K) candidate gen, calibrated scorer, collab-aware MMR & pacing
│   │   │   ├── mixes.ts         #   Clustered Daily Mixes, Rediscover, shelves & artist summaries
│   │   │   ├── enrichment.ts    #   Hybrid metadata enrichment (Deezer/AudioDB/MB/LB/Last.fm)
│   │   │   ├── audioAnalyzer.ts #   Local FFmpeg EBU R128 loudness/energy/tempo analysis
│   │   │   ├── service.ts       #   2-level home cache, SWR discovery, endless radio, admin ops
│   │   │   └── router.ts        #   /home, /radio, /similar-artists, /mixes, /feedback, /preferences, /profile, /events
│   │   ├── discover/            # Deezer/iTunes search, stream/cover proxy, flac.ts (slskd + verification), import jobs
│   │   └── admin/               # Overview, analytics, recommendations control plane, invites, users, roots, scan, backups, audit
│   └── utils/                   # artists, audit, cookies, crypto, http, paths, settings
├── scripts/
│   ├── create-admin.ts          # Bootstrap first admin account
│   ├── backup-db.ts             # Verified online SQLite backup (.backup() + quick_check)
│   └── migrate-v1-to-v2.ts      # One-shot v1 SQLite database importer
├── public/admin/                # Static web admin UI served at /admin/
└── tests/                       # Node test-runner suites (api.test.mjs, recommendations.test.mjs)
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
| `FFMPEG_PATH` | *(optional)* | Explicit path to `ffmpeg` binary for audio import processing and local EBU R128 audio analysis |
| `SLSKD_URL` | *(optional)* | Base URL of an operator-managed `slskd` REST API (no embedded credentials, e.g. `http://127.0.0.1:5030`) |
| `SLSKD_API_KEY` | *(optional)* | API key sent via `X-API-Key` to `slskd` (env-only; never persisted in SQLite `server_settings`) |
| `SLSKD_DOWNLOAD_DIR` | *(optional)* | Local directory where `slskd` stores completed downloads (must be readable by the MWL server) |
| `EXTERNAL_METADATA_ENABLED` | `1` | Master switch for outbound metadata enrichment (`0` disables all external metadata calls for air-gapped operation) |
| `MUSICBRAINZ_CONTACT` | `MWL-Server/2.0 (self-hosted)` | Custom `User-Agent` contact string sent to MusicBrainz and ListenBrainz Labs APIs |
| `LASTFM_API_KEY` | *(optional)* | Optional Last.fm API key for similar artists & top tags (env-only secret; never persisted in SQLite or returned in responses) |
| `AUDIO_ANALYSIS_ENABLED` | `1` | Enable local FFmpeg EBU R128 audio feature extraction (`0` falls back to ID3/tag-derived features) |
| `AUDIO_ANALYSIS_CONCURRENCY` | `2` | Parallel FFmpeg worker limit during audio analysis batch jobs (`1`–`8`, clamped) |
| `REC_REBUILD_INTERVAL_MINUTES` | `60` | Background recommendation index rebuild interval in minutes (`0`–`1440`, clamped; `0` disables schedule) |
| `REC_HOME_CACHE_TTL_SEC` | `300` | TTL in seconds for `/recommendations/home` 2-level cache (`0`–`3600`, clamped; `0` disables caching) |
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
| `externalMetadataEnabled` | `config.externalMetadataEnabled` | `boolean` (hard master switch for external metadata enrichment & artist info fetches) |
| `listenBrainzEnabled` | `true` | `boolean` (toggles MusicBrainz + ListenBrainz Labs enrichment when `externalMetadataEnabled` is `true`) |
| `lastfmEnabled` | `Boolean(config.lastfmApiKey)` | `boolean` (toggles Last.fm enrichment when `externalMetadataEnabled` is `true` and `LASTFM_API_KEY` is set) |
| `audioAnalysisEnabled` | `config.audioAnalysisEnabled` | `boolean` (toggles local FFmpeg EBU R128 analysis jobs) |
| `recPreset` | `'balanced'` | `'balanced' \| 'discovery' \| 'familiar' \| 'community'` (patching `recPreset` auto-applies preset weights unless overridden in the same patch) |
| `recExplorationWeight` | `0.35` | `0`–`1` (novelty & exploration vs familiarity balance) |
| `recDiversityStrength` | `0.45` | `0`–`1` (collab-aware MMR diversity pressure) |
| `recCfWeight` | `0.35` | `0`–`1` (collaborative filtering signal weight) |
| `recContentWeight` | `0.30` | `0`–`1` (tags, genres, mood, era, and language match weight) |
| `recGraphWeight` | `0.20` | `0`–`1` (artist similarity graph signal weight) |
| `recAudioWeight` | `0.15` | `0`–`1` (EBU R128 energy/chill/tempo match weight) |
| `recCooldownHours` | `6` | `0`–`168` hours (anti-repetition cooldown window) |
| `recExternalSlotRatio` | `0.20` | `0`–`0.5` (max share of external tracks interleaved in radio/discovery) |
| `recDailyMixCount` | `4` | `1`–`6` integer (number of clustered Daily Mixes generated on `/home`) |

`SLSKD_API_KEY` and `LASTFM_API_KEY` are intentionally read only from the environment and surfaced in `GET`/`PATCH /api/v1/admin/settings` strictly as the read-only booleans `slskdApiKeyConfigured` and `lastfmConfigured`. Updating any recommendation, discovery, or enrichment setting immediately clears the recommendation home cache so changes take effect on the next request. Keep secrets out of version control and configure them only in your local `.env`.

## Web Admin Panel (`/admin/`)

Served statically from `server/public/admin/` using HttpOnly `SameSite=Strict` cookies and CSP (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`). Includes modular views for:

- `views-dashboard.js` — overview metrics, memory/storage stats, active scan state
- `views-analytics.js` — play trends, top tracks/artists, format breakdown (`charts.js`), and compact Recommendation Quality health strip (`recommendationHealth`)
- `views-library.js` — library roots, scan trigger/cancel, track editing, unavailable cleanup, upload
- `views-recommendations.js` — **Recommendations Control Center** (4 tabs):
  - *Overview & Coverage*: metadata/audio/graph coverage meters, CF/profile/cache counts, FFmpeg & provider status badges, and last-run timestamps
  - *Quality Analytics*: 7d/30d/90d completion/skip/fast-skip KPIs, surface breakdown bars, daily quality trend chart, negative feedback breakdown, top enriched tags, and tempo/energy histograms
  - *Tuning & Jobs*: `Balanced`/`Discovery`/`Familiar`/`Community` preset cards, 9 live sliders, air-gapped privacy & enrichment toggles, manual Rebuild/Enrich/Analyze/Clear Cache actions, and a live-polling cancellable jobs table
  - *Score Inspector*: per-user `UserTasteProfile` summary, mode (`home`/`radio`) & seed/mood/hour controls, mix summaries, and ranked tracks with expandable 13-signal `ScoreBreakdown`, tags, and audio features
- `views-discover.js` — Discover settings and import job management
- `views-users.js` — users, role/active toggles, session inspection/revocation, single-use invites
- `views-system.js` — server settings, live Recommendation Engine & Enrichment status bar, FTS rebuild, `VACUUM`, cover cache clear, backups, audit logs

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
- Recommendations: `/api/v1/recommendations/{home,radio,similar-artists/:artistId,mixes/:mixId,mixes/:mixId/save,feedback,preferences,profile,events}`
- Discover: `/api/v1/discover/{capabilities,search,trending,related,stream,cover,import,jobs}`
- Admin (`role=admin` + CSRF on cookie auth): `/api/v1/admin/{overview,analytics,recommendations/*,invites,users,sessions,roots,library/roots,tracks,upload-track,scan,settings,maintenance/*,backups,audit-logs}`

See [../docs/openapi.yaml](../docs/openapi.yaml) for exact parameters, status codes, and payload schemas.

## Related Docs

- [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)
- [../docs/DEVELOPMENT.md](../docs/DEVELOPMENT.md)
- [../deploy/README.md](../deploy/README.md)
