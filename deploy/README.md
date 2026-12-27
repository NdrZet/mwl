# Self-Hosting Guide (MWL v2)

MWL v2 streams original lossless/high-quality files directly over HTTP `Range` (`direct play`, no transcoding). The Docker stack ([./docker-compose.yml](./docker-compose.yml)) runs `mwl-server`, `mwl-backup`, and `caddy` together.

## 1. Prepare Environment

```bash
cp server/.env.example server/.env
# Generate a strong secret and place it in JWT_SECRET inside server/.env:
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Full server variable reference: [../server/README.md](../server/README.md#environment-variables).

### Compose Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `MWL_DOMAIN` | `music.example.com` | Public domain, LAN hostname, Tailscale MagicDNS name, or IP |
| `MUSIC_HOST_DIR` | `/srv/music` | Host path mounted read-only into `/srv/music:ro` |
| `CADDYFILE` | `Caddyfile` | Use `Caddyfile` (Let's Encrypt) or `Caddyfile.internal` (`tls internal`) |
| `BACKUP_INTERVAL_HOURS` | `24` | Hours between automatic verified SQLite backups |
| `BACKUP_KEEP` | `14` | Number of latest backup files kept in `/app/data/backups` |

## 2A. Public Domain (Automatic Let's Encrypt HTTPS)

Uses [./Caddyfile](./Caddyfile):

```bash
MWL_DOMAIN=music.yourdomain.com MUSIC_HOST_DIR=/path/to/music \
  docker compose -f deploy/docker-compose.yml up -d --build
```

## 2B. Home LAN / WireGuard / Tailscale (No Public Domain)

Use [./Caddyfile.internal](./Caddyfile.internal) (Caddy local CA via `tls internal`):

```bash
CADDYFILE=Caddyfile.internal MWL_DOMAIN=mwl.home.arpa MUSIC_HOST_DIR=/path/to/music \
  docker compose -f deploy/docker-compose.yml up -d --build
```

To let Android and Windows trust the local Caddy certificate without disabling TLS verification, export Caddy's root CA and install it on your devices (the Android client trusts both system and user CAs via `network_security_config.xml`):

```bash
docker cp mwl-caddy:/data/caddy/pki/authorities/local/root.crt ./mwl-local-ca.crt
```

Alternatively, if using **Tailscale**, enable `tailscale serve --https=443 http://127.0.0.1:3001` and skip Caddy certificates entirely.

For local development without TLS, the Android client also supports cleartext HTTP (`http://192.168.x.x:3001` or `http://10.0.2.2:3001`) and displays a warning banner reminding you credentials and audio are unencrypted.

## 3. Create the First Admin and Open Web Admin

```bash
docker compose -f deploy/docker-compose.yml exec mwl-server \
  node dist-v2/scripts/create-admin.js --username admin --password "STRONG_PASSWORD"
```

Open `https://<MWL_DOMAIN>/admin/` to sign in (HttpOnly `SameSite=Strict` cookie session), add/scan library roots, issue single-use invites, manage users, and configure runtime settings.

## 4. Automated SQLite Backups & Restore

The `mwl-backup` container creates verified online backups (`better-sqlite3` `.backup()` + `PRAGMA quick_check`) inside `/app/data/backups` every `BACKUP_INTERVAL_HOURS` (default `24`) and retains the latest `BACKUP_KEEP` (default `14`) files.

Run a manual backup at any time:

```bash
docker compose -f deploy/docker-compose.yml exec mwl-server npm run db:backup
```

Restore from a backup:

```bash
docker compose -f deploy/docker-compose.yml stop mwl-server
docker compose -f deploy/docker-compose.yml run --rm --entrypoint sh mwl-server \
  -c "cp /app/data/backups/mwl-YYYYMMDD-HHMMSS.sqlite /app/data/mwl.sqlite && rm -f /app/data/mwl.sqlite-wal /app/data/mwl.sqlite-shm"
docker compose -f deploy/docker-compose.yml start mwl-server
```

## Container Hardening & Notes

- **Multi-stage image** ([./Dockerfile](./Dockerfile)): builds TypeScript on `node:24-slim` and runs runtime as non-root user `mwl` with `--omit=dev`.
- **Runtime isolation**: `no-new-privileges:true`, `cap_drop: ALL`, read-only music mount (`/srv/music:ro`), and internal-only port `3001` exposed solely to Caddy.
- **Healthcheck**: Polls `GET /health/live` every 30s (`start-period: 10s`).
- **Reverse proxy headers**: Both Caddyfiles enable `gzip`/`zstd`, `flush_interval -1` for low-latency audio streaming, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, HSTS, and strip `Server`.
- **Optional Discover full imports**: The default Docker image does not bundle `yt-dlp` or `ffmpeg`; without them, Discover still supports search, trending, and 30s preview streaming (or preview import if enabled in Web Admin).

## Related Docs

- [../server/README.md](../server/README.md)
- [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)
- [../clients/android/README.md](../clients/android/README.md)
- [../clients/windows/README.md](../clients/windows/README.md)
