# Self-Hosting Guide (MWL v2)

MWL v2 streams original lossless/high-quality files directly over HTTP `Range` (`direct play`, no transcoding). Two Compose definitions are provided:

- [./docker-compose.yml](./docker-compose.yml) — all-in-one stack (`mwl-server`, `mwl-backup`, and `caddy`).
- [./docker-compose.prod.yml](./docker-compose.prod.yml) — app stack without Caddy (`mwl-server` + `mwl-backup`), intended for running behind an existing external reverse proxy (e.g., Nginx on another VM/host).

## 1. Prepare Environment

```bash
cp server/.env.example server/.env
# Generate a strong secret and place it in JWT_SECRET inside server/.env:
openssl rand -hex 32
```

Set `ALLOWED_ORIGINS=https://music.example.com` (and `TRUST_PROXY=1` when behind a reverse proxy). Full server variable reference: [../server/README.md](../server/README.md#environment-variables).

### Compose Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `MWL_DOMAIN` | `music.example.com` | Public domain, LAN hostname, Tailscale MagicDNS name, or IP (`docker-compose.yml` only) |
| `MUSIC_HOST_DIR` | `/srv/music` (`/mnt/hdd/music` in `prod`) | Host path mounted read-only into `/srv/music:ro` |
| `MWL_BIND_IP` | `0.0.0.0` | Host bind IP for port `3001` (`docker-compose.prod.yml` only; restrict via firewall) |
| `CADDYFILE` | `Caddyfile` | Use `Caddyfile` (Let's Encrypt) or `Caddyfile.internal` (`tls internal`) |
| `TRUST_PROXY` | `1` | Express `trust proxy` setting (use `1` behind a single reverse proxy hop) |
| `BACKUP_INTERVAL_HOURS` | `24` | Hours between automatic verified SQLite backups |
| `BACKUP_KEEP` | `14` | Number of latest backup files kept in `/app/data/cache/backups` |

## 2A. Public Domain with Bundled Caddy (Let's Encrypt)

Uses [./Caddyfile](./Caddyfile):

```bash
MWL_DOMAIN=music.example.com MUSIC_HOST_DIR=/path/to/music \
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

## 2C. Behind an Existing External Nginx Reverse Proxy (e.g., Proxmox VM)

Recommended storage layout when running on a hypervisor (such as Proxmox VE):

- **OS + Docker + `/app/data` (SQLite WAL + cover cache)** on local SSD (keep live SQLite WAL files off NFS/SMB).
- **Music library** on a dedicated HDD mounted with `defaults,noatime,nofail` (for example `/mnt/hdd/music`, owned by UID/GID `1000:1000`). Exclude the large music disk from VM backups (`backup=0`) so snapshots stay small.

1. Restrict port `3001/tcp` on the MWL host to the reverse proxy host only:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow from <REVERSE_PROXY_IP> to any port 3001 proto tcp
sudo ufw --force enable
```

2. Start the production stack on the MWL host:

```bash
MUSIC_HOST_DIR=/mnt/hdd/music \
  docker compose -f deploy/docker-compose.prod.yml up -d --build
curl -sf http://127.0.0.1:3001/health/ready && echo " OK"
```

3. On the reverse proxy host, add a DNS `A` record for your subdomain (e.g., `music.example.com`) and issue a standalone Let's Encrypt certificate via the existing webroot:

```bash
docker run --rm --dns 1.1.1.1 --dns 8.8.8.8 \
  -v <CERTBOT_WWW_VOLUME>:/var/www/certbot \
  -v <CERTBOT_CONF_VOLUME>:/etc/letsencrypt \
  certbot/certbot:latest certonly \
  --webroot -w /var/www/certbot \
  -d music.example.com \
  --email you@example.com --agree-tos --no-eff-email
```

*(Explicit `--dns` avoids failures when a host uses a loopback stub resolver that Docker containers cannot reach.)*

4. Copy [./nginx/mwl.conf.example](./nginx/mwl.conf.example) to your proxy's `conf.d/` directory (for example `nginx/conf.d/mwl.conf`), replace `music.example.com` and `<MWL_UPSTREAM_IP>`, mount it read-only via `docker-compose.override.yml` (to avoid editing upstream `docker-compose.yml`), add `dns: [1.1.1.1, 8.8.8.8]` to your `certbot` service if needed, and reload Nginx:

```yaml
services:
  nginx:
    volumes:
      - ./nginx/conf.d/mwl.conf:/etc/nginx/conf.d/mwl.conf:ro
  certbot:
    dns:
      - 1.1.1.1
      - 8.8.8.8
```

```bash
docker compose up -d --no-deps --force-recreate certbot nginx
docker compose exec nginx nginx -t
curl -sf https://music.example.com/health/ready && echo " HTTPS OK"
```

## 3. Uploading Music & Scanning

Supported audio formats: `.flac`, `.mp3`, `.m4a`, `.aac`, `.ogg`, `.opus`, `.wav`, `.webm`.

Copy files into your host music directory via SFTP/WinSCP or `scp`:

```powershell
scp -r "D:\path\to\music\." <USER>@<MWL_HOST>:/mnt/hdd/music/
```

The `/srv/music` mount is read-only (`:ro`) by default for safety; Discover full-track imports and `AUTO_PERSIST_STREAMS` write to the separate persistent `mwl-imports` volume mounted at `/srv/imports` (`IMPORT_ROOT=/srv/imports`).

### Optional: Lossless Provider (`slskd`) & Strict FLAC Mode

MWL supports an optional external lossless provider (`slskd`) configured via `server/.env` (never commit real keys, private IPs, or hostnames):

```env
FLAC_ONLY_SEARCH=0
AUTO_PERSIST_STREAMS=1
IMPORT_ROOT=/srv/imports
SLSKD_URL=http://127.0.0.1:5030
SLSKD_API_KEY=<your-slskd-api-key>
SLSKD_DOWNLOAD_DIR=/srv/slskd-downloads
```

- **Docker volume requirement**: Neither `docker-compose.yml` nor `docker-compose.prod.yml` bundles an `slskd` service or mounts its download directory. Because `SlskdLosslessProvider.fetchFlac()` reads completed files directly from `SLSKD_DOWNLOAD_DIR` on the local filesystem, mount the host's `slskd` downloads directory read-only into `mwl-server` at the matching container path (put host-specific compose overrides in the gitignored `deploy/local/` directory).
- **Strict FLAC mode**: Setting `FLAC_ONLY_SEARCH=1` blocks lossy `yt-dlp` and 30s preview fallbacks on Discover search/stream routes. If no lossless provider is configured, strict FLAC requests return `503 LOSSLESS_SOURCE_UNAVAILABLE`.
- **Current limitation**: Manual `POST /api/v1/discover/import` jobs (`runImportJob()`) reuse an already-cached full stream if present, but otherwise invoke `yt-dlp --audio-format mp3` directly without querying `slskd`.
- **Licensing note**: Operators are responsible for ensuring that any tracks downloaded or ingested into `/srv/music` or `/srv/imports` comply with applicable copyright laws and provider terms.

## 4. Create the First Admin and Open Web Admin

```bash
docker compose -f deploy/docker-compose.yml exec mwl-server \
  node dist-v2/scripts/create-admin.js --username admin --password "STRONG_PASSWORD"
```

*(Substitute `deploy/docker-compose.prod.yml` when using the external-proxy stack.)*

Open `https://<MWL_DOMAIN>/admin/` to sign in (HttpOnly `SameSite=Strict` cookie session), scan library roots, issue single-use invites, manage users, and configure runtime settings.

## 5. Automated SQLite Backups & Restore

The `mwl-backup` container creates verified online backups (`better-sqlite3` `.backup()` + `PRAGMA quick_check`) inside `/app/data/cache/backups` (matching the Web Admin UI path) every `BACKUP_INTERVAL_HOURS` (default `24`) and retains the latest `BACKUP_KEEP` (default `14`) files.

Run a manual backup at any time:

```bash
docker compose -f deploy/docker-compose.yml exec mwl-server npm run db:backup
```

Restore from a backup:

```bash
docker compose -f deploy/docker-compose.yml stop mwl-server
docker compose -f deploy/docker-compose.yml run --rm --entrypoint sh mwl-server \
  -c "cp /app/data/cache/backups/mwl-YYYYMMDD-HHMMSS.sqlite /app/data/mwl.sqlite && rm -f /app/data/mwl.sqlite-wal /app/data/mwl.sqlite-shm"
docker compose -f deploy/docker-compose.yml start mwl-server
```

## 6. Clients

- **Android**: Enter `https://<MWL_DOMAIN>` at sign-in. Build instructions: [../clients/android/README.md](../clients/android/README.md).
- **Windows**: Publish a self-contained portable build with `./clients/windows/publish.ps1 -Configuration Release -Runtime win-x64` (`clients/windows/publish/win-x64/Mwl.Windows.exe`) and enter `https://<MWL_DOMAIN>`. Optionally map `<REVERSE_PROXY_IP> <MWL_DOMAIN>` in the Windows `hosts` file so home traffic goes directly over LAN with valid TLS.

## Container Hardening & Notes

- **Multi-stage image** ([./Dockerfile](./Dockerfile)): builds TypeScript on `node:24-slim`, bundles `ffmpeg` and `yt-dlp` for Discover full-track streaming/imports, runs as non-root user `mwl` (pinned to UID/GID `1000:1000`), and installs `--omit=dev` dependencies only.
- **Runtime isolation**: `no-new-privileges:true`, `cap_drop: ALL`, read-only music mount (`/srv/music:ro`), separate writable `/srv/imports` volume, and `json-file` log rotation (`10m × 3`).
- **Healthcheck**: Polls `GET /health/live` every 30s (`start-period: 10s`); readiness probe is `GET /health/ready`.
- **Reverse proxy settings**: Both Caddyfiles and [./nginx/mwl.conf.example](./nginx/mwl.conf.example) disable response buffering (`flush_interval -1` / `proxy_buffering off`), preserve `Host`/`X-Real-IP`/`X-Forwarded-For`/`X-Forwarded-Proto`, and set HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`. Always set `TRUST_PROXY=1` behind a single proxy so rate-limiting applies per real client IP.

## Related Docs

- [../server/README.md](../server/README.md)
- [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)
- [../clients/android/README.md](../clients/android/README.md)
- [../clients/windows/README.md](../clients/windows/README.md)
