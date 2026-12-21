import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { loadConfig } from '../dist-v2/src/config.js';
import { openDatabase } from '../dist-v2/src/db/client.js';
import { runMigrations } from '../dist-v2/src/db/migrations.js';
import { hashPassword } from '../dist-v2/src/modules/auth/router.js';
import { createApp } from '../dist-v2/src/app.js';
import { runBackup } from '../dist-v2/scripts/backup-db.js';
import Database from 'better-sqlite3';

let server;
let baseUrl;
let tmpDir;
let db;
let adminTokens;
let memberTokens;
let trackId;

async function req(method, urlPath, { token, body, headers } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwl-v2-test-'));
  const musicDir = path.join(tmpDir, 'music');
  const cacheDir = path.join(tmpDir, 'cache');
  fs.mkdirSync(musicDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  // Create a minimal dummy audio file for Range streaming tests
  fs.writeFileSync(path.join(musicDir, 'song.mp3'), Buffer.alloc(1000, 0x41));

  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-that-is-well-over-32-characters-long',
    DB_PATH: ':memory:',
    CACHE_DIR: cacheDir,
    MUSIC_ROOT: musicDir,
  });

  db = openDatabase(':memory:', false);
  runMigrations(db);

  const now = new Date().toISOString();
  const rootId = crypto.randomUUID();
  const artistId = crypto.randomUUID();
  const albumId = crypto.randomUUID();
  trackId = crypto.randomUUID();
  const adminId = crypto.randomUUID();

  db.prepare('INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, ?, ?, 1, ?)')
    .run(rootId, 'Test', musicDir, now);
  db.prepare('INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)')
    .run(artistId, 'Test Artist', 'test artist', now);
  db.prepare('INSERT INTO albums (id, title, norm_key, album_artist, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(albumId, 'Test Album', 'test album::test artist', 'Test Artist', now);
  db.prepare(`
    INSERT INTO tracks (
      id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
      duration_sec, mime_type, file_size, mtime_ms, content_etag, is_available, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    trackId,
    rootId,
    'song.mp3',
    'Кириллический Трек',
    artistId,
    'Test Artist',
    albumId,
    'Test Album',
    123.45,
    'audio/mpeg',
    1000,
    100,
    'etag-123',
    now,
    now
  );

  const adminHash = await hashPassword('StrongAdminPass1!');
  db.prepare(`
    INSERT INTO users (id, username, email, password_hash, role, is_active, created_at, updated_at)
    VALUES (?, 'admin', 'admin@local.test', ?, 'admin', 1, ?, ?)
  `).run(adminId, adminHash, now, now);

  const { app } = createApp(config, db);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) db.close();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('MWL v2 API', () => {
  it('exposes health probes', async () => {
    const live = await req('GET', '/health/live');
    assert.equal(live.status, 200);
    assert.equal(live.json.ok, true);

    const ready = await req('GET', '/health/ready');
    assert.equal(ready.status, 200);
  });

  it('rejects unauthenticated access to tracks and streams', async () => {
    const tracks = await req('GET', '/api/v1/tracks');
    assert.equal(tracks.status, 401);

    const stream = await req('GET', `/api/v1/tracks/${trackId}/stream`);
    assert.equal(stream.status, 401);
  });

  it('logs in admin and creates single-use invite for member', async () => {
    const login = await req('POST', '/api/v1/auth/login', {
      body: {
        username: 'admin',
        password: 'StrongAdminPass1!',
        deviceName: 'Test PC',
        platform: 'desktop',
      },
    });
    assert.equal(login.status, 200);
    assert.ok(login.json.accessToken);
    assert.ok(login.json.refreshToken);
    adminTokens = login.json;

    const invite = await req('POST', '/api/v1/admin/invites', {
      token: adminTokens.accessToken,
      body: { ttlHours: 24 },
    });
    assert.equal(invite.status, 201);

    const reg = await req('POST', '/api/v1/auth/register', {
      body: {
        inviteCode: invite.json.inviteCode,
        username: 'alice',
        password: 'AliceStrongPassword1!',
        deviceName: 'Alice Phone',
        platform: 'android',
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.role, 'member');
    memberTokens = reg.json;

    // Reusing invite code must fail
    const reuse = await req('POST', '/api/v1/auth/register', {
      body: {
        inviteCode: invite.json.inviteCode,
        username: 'bob',
        password: 'BobStrongPassword1!',
        deviceName: 'Bob PC',
        platform: 'desktop',
      },
    });
    assert.equal(reuse.status, 400);
  });

  it('blocks member from admin endpoints', async () => {
    const res = await req('POST', '/api/v1/admin/invites', {
      token: memberTokens.accessToken,
      body: {},
    });
    assert.equal(res.status, 403);
  });

  it('rotates refresh token and revokes sessions on reuse', async () => {
    const oldRefresh = memberTokens.refreshToken;
    const rotated = await req('POST', '/api/v1/auth/refresh', {
      body: { refreshToken: oldRefresh },
    });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.json.refreshToken, oldRefresh);
    memberTokens = rotated.json;

    const reused = await req('POST', '/api/v1/auth/refresh', {
      body: { refreshToken: oldRefresh },
    });
    assert.equal(reused.status, 401);
  });

  it('supports FTS5 search, likes, playlists, and isolates users', async () => {
    const search = await req('GET', `/api/v1/search?q=${encodeURIComponent('Кирилл')}`, {
      token: adminTokens.accessToken,
    });
    assert.equal(search.status, 200);
    assert.equal(search.json.tracks.length, 1);
    assert.equal(search.json.tracks[0].path, undefined);

    const like = await req('PUT', `/api/v1/me/likes/${trackId}`, {
      token: adminTokens.accessToken,
    });
    assert.equal(like.status, 204);

    const pl = await req('POST', '/api/v1/me/playlists', {
      token: adminTokens.accessToken,
      body: { name: 'Favorites' },
    });
    assert.equal(pl.status, 201);

    const setTracks = await req('PUT', `/api/v1/me/playlists/${pl.json.id}/tracks`, {
      token: adminTokens.accessToken,
      body: { trackIds: [trackId] },
    });
    assert.equal(setTracks.status, 200);
    assert.equal(setTracks.json.trackCount, 1);

    // Record play & fetch stats
    const play = await req('POST', '/api/v1/me/plays', {
      token: adminTokens.accessToken,
      body: { trackId, listenedSec: 90 },
    });
    assert.equal(play.status, 201);

    const stats = await req('GET', '/api/v1/me/stats?range=7d', {
      token: adminTokens.accessToken,
    });
    assert.equal(stats.status, 200);
    assert.equal(stats.json.playCount, 1);
    assert.equal(stats.json.totalListenedSec, 90);
  });

  it('streams audio with strict HTTP Range parsing and blocks traversal', async () => {
    const partial = await req('GET', `/api/v1/tracks/${trackId}/stream`, {
      token: adminTokens.accessToken,
      headers: { Range: 'bytes=10-19' },
    });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-range'), 'bytes 10-19/1000');
    assert.equal(partial.text.length, 10);

    const suffix = await req('GET', `/api/v1/tracks/${trackId}/stream`, {
      token: adminTokens.accessToken,
      headers: { Range: 'bytes=-5' },
    });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get('content-range'), 'bytes 995-999/1000');

    const bad = await req('GET', `/api/v1/tracks/${trackId}/stream`, {
      token: adminTokens.accessToken,
      headers: { Range: 'bytes=900-100' },
    });
    assert.equal(bad.status, 416);
    assert.equal(bad.headers.get('content-range'), 'bytes */1000');

    // Escape attempt via rel_path in DB must still be blocked
    const evilId = crypto.randomUUID();
    const now = new Date().toISOString();
    const trackRow = db.prepare('SELECT root_id, artist_id, album_id FROM tracks WHERE id = ?').get(trackId);
    db.prepare(`
      INSERT INTO tracks (
        id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
        duration_sec, mime_type, file_size, mtime_ms, content_etag, is_available, created_at, updated_at
      ) VALUES (?, ?, '../../etc/passwd', 'Evil', ?, 'Test Artist', ?, 'Test Album', 1, 'audio/mpeg', 1, 1, 'e2', 1, ?, ?)
    `).run(evilId, trackRow.root_id, trackRow.artist_id, trackRow.album_id, now, now);

    const blocked = await req('GET', `/api/v1/tracks/${evilId}/stream`, {
      token: adminTokens.accessToken,
    });
    assert.equal(blocked.status, 404);
  });

  it('rejects invalid translate targetLang', async () => {
    const res = await req('POST', '/api/v1/translate', {
      token: adminTokens.accessToken,
      body: { text: 'hello', targetLang: 'en&foo=bar' },
    });
    assert.equal(res.status, 400);
  });

  it('serves hardened v2 web admin and supports HttpOnly cookie auth with CSRF check', async () => {
    const page = await req('GET', '/admin/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/);
    assert.doesNotMatch(page.text, /savedPassword/);

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        password: 'StrongAdminPass1!',
        deviceName: 'Web Admin Test',
        platform: 'web',
      }),
    });
    assert.equal(loginRes.status, 200);
    const setCookies = loginRes.headers.getSetCookie();
    const accessCookie = setCookies.find((c) => c.startsWith('mwl_access='));
    assert.ok(accessCookie);
    assert.match(accessCookie, /HttpOnly/i);
    assert.match(accessCookie, /SameSite=Strict/i);
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');

    const invitesList = await req('GET', '/api/v1/admin/invites', {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(invitesList.status, 200);
    assert.ok(Array.isArray(invitesList.json.items));

    const scanList = await req('GET', '/api/v1/admin/scan', {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(scanList.status, 200);
    assert.ok(Array.isArray(scanList.json.items));

    // Cross-origin unsafe cookie request must be blocked.
    const csrfBlocked = await req('POST', '/api/v1/admin/invites', {
      headers: { Cookie: cookieHeader, Origin: 'https://evil.example' },
      body: { ttlHours: 1 },
    });
    assert.equal(csrfBlocked.status, 403);

    const logoutRes = await req('POST', '/api/v1/auth/logout', {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(logoutRes.status, 204);
  });

  it('creates verified online SQLite backups and prunes old snapshots', async () => {
    const dbFile = path.join(tmpDir, 'source.sqlite');
    const backupDir = path.join(tmpDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });

    const sampleDb = new Database(dbFile);
    sampleDb.pragma('journal_mode = WAL');
    sampleDb.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT); INSERT INTO t (val) VALUES (\'ok\');');
    sampleDb.close();

    // Seed older backups to test retention pruning.
    fs.writeFileSync(path.join(backupDir, 'mwl-20200101-000001.sqlite'), 'old1');
    fs.writeFileSync(path.join(backupDir, 'mwl-20200101-000002.sqlite'), 'old2');

    const result = await runBackup({ dbPath: dbFile, backupDir, keep: 2 });
    assert.ok(fs.existsSync(result.filePath));
    assert.equal(result.prunedFiles.length, 1);

    const restored = new Database(result.filePath, { readonly: true });
    const row = restored.prepare('SELECT val FROM t').get();
    restored.close();
    assert.equal(row.val, 'ok');
  });
});
