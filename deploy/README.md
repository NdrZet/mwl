# Self-Hosting Guide (MWL v2)

MWL v2 streams original lossless/high-quality files directly over HTTP Range (`direct play`, no transcoding).

## 1. Prepare Environment

```bash
cp server/.env.example server/.env
# Generate a strong secret and place it in JWT_SECRET inside server/.env:
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## 2A. Public Domain (Automatic Let's Encrypt HTTPS)

```bash
MWL_DOMAIN=music.yourdomain.com MUSIC_HOST_DIR=/path/to/music \
  docker compose -f deploy/docker-compose.yml up -d --build
```

## 2B. Home LAN / WireGuard / Tailscale (No Public Domain)

Use `Caddyfile.internal` (Caddy local CA via `tls internal`):

```bash
CADDYFILE=Caddyfile.internal MWL_DOMAIN=mwl.home.arpa MUSIC_HOST_DIR=/path/to/music \
  docker compose -f deploy/docker-compose.yml up -d --build
```

To let Android and Windows trust the local Caddy certificate without disabling TLS verification, export Caddy's root CA and install it on your devices:

```bash
docker cp mwl-caddy:/data/caddy/pki/authorities/local/root.crt ./mwl-local-ca.crt
```

Alternatively, if using **Tailscale**, enable `tailscale serve --https=443 http://127.0.0.1:3001` and skip Caddy certificates entirely.

## 3. Create the First Admin and Open Web Admin

```bash
docker compose -f deploy/docker-compose.yml exec mwl-server \
  node dist-v2/scripts/create-admin.js --username admin --password "STRONG_PASSWORD"
```

Open `https://<MWL_DOMAIN>/admin/` to sign in (HttpOnly `SameSite=Strict` cookie session), add/scan library roots, issue single-use invites, and manage users.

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
