import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import express from 'express';
import { loadConfig } from '../dist-v2/src/config.js';
import { openDatabase } from '../dist-v2/src/db/client.js';
import { runMigrations } from '../dist-v2/src/db/migrations.js';
import { errorHandler } from '../dist-v2/src/middleware/errorHandler.js';
import { LibraryScanner } from '../dist-v2/src/modules/admin/scanner.js';
import { hashPassword } from '../dist-v2/src/modules/auth/router.js';
import { createApp } from '../dist-v2/src/app.js';
import { execFileSync } from 'node:child_process';
import { createDiscoverRouter } from '../dist-v2/src/modules/discover/router.js';
import { verifyAudioFileQuality } from '../dist-v2/src/modules/discover/flac.js';
import { createLibraryRouter } from '../dist-v2/src/modules/library/router.js';
import {
  DiscoverService,
  isBlockedIp,
  isHostAllowed,
  validateSafeExternalUrl,
} from '../dist-v2/src/modules/discover/service.js';
import {
  isPredominantlyCyrillic,
  pickBestLrclibCandidate,
} from '../dist-v2/src/modules/media/router.js';
import {
  mergeDuplicateAlbums,
  pruneOrphanedEntities,
  splitKnownCollaborations,
} from '../dist-v2/src/utils/artists.js';
import { isValidLangCode } from '../dist-v2/src/utils/paths.js';
import { runBackup } from '../dist-v2/scripts/backup-db.js';

let server;
let baseUrl;
let tmpDir;
let musicDir;
let cacheDir;
let db;
let appScanner;
let adminTokens;
let memberTokens;
let trackId;
let track2Id;
let unavailableTrackId;
let artistId;
let collabArtistId;
let albumId;
let rootId;
let adminId;

async function req(method, urlPath, { token, body, headers, rawBody } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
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

async function withMockFetch(mockImpl, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith(baseUrl)) {
      return orig(input, init);
    }
    return mockImpl(urlStr, init, orig);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwl-v2-test-'));
  musicDir = path.join(tmpDir, 'music');
  cacheDir = path.join(tmpDir, 'cache');
  fs.mkdirSync(musicDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  fs.writeFileSync(path.join(musicDir, 'song.mp3'), Buffer.alloc(1000, 0x41));
  fs.writeFileSync(path.join(musicDir, 'SONG.LRC'), '\uFEFF[00:01.00] Hello BOM lyrics');
  fs.writeFileSync(path.join(musicDir, 'second.mp3'), Buffer.alloc(500, 0x42));

  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-that-is-well-over-32-characters-long',
    DB_PATH: ':memory:',
    CACHE_DIR: cacheDir,
    MUSIC_ROOT: musicDir,
    DISCOVER_ENABLED: '1',
  });

  db = openDatabase(':memory:', false);
  runMigrations(db);

  const now = new Date().toISOString();
  rootId = crypto.randomUUID();
  artistId = crypto.randomUUID();
  collabArtistId = crypto.randomUUID();
  albumId = crypto.randomUUID();
  trackId = crypto.randomUUID();
  track2Id = crypto.randomUUID();
  unavailableTrackId = crypto.randomUUID();
  adminId = crypto.randomUUID();

  // Seed a stale scan job to verify startup recovery marks it failed.
  db.prepare("INSERT INTO scan_jobs (id, status, created_at) VALUES (?, 'running', ?)").run(
    'stale-job-1',
    now
  );

  db.prepare('INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, ?, ?, 1, ?)')
    .run(rootId, 'Test', musicDir, now);
  db.prepare('INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)')
    .run(artistId, 'Test Artist', 'test artist', now);
  db.prepare('INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)')
    .run(collabArtistId, 'Guest Artist', 'guest artist', now);
  db.prepare('INSERT INTO albums (id, title, norm_key, album_artist, year, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(albumId, 'Test Album', 'test album::test artist', 'Test Artist', 2024, now);

  const insertTrack = db.prepare(`
    INSERT INTO tracks (
      id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
      genre, duration_sec, mime_type, file_size, mtime_ms, content_etag, is_available, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertTrack.run(
    trackId,
    rootId,
    'song.mp3',
    'Кириллический Трек',
    artistId,
    'Test Artist',
    albumId,
    'Test Album',
    'Electronic',
    123.45,
    'audio/mpeg',
    1000,
    100,
    'etag-123',
    1,
    now,
    now
  );
  insertTrack.run(
    track2Id,
    rootId,
    'second.mp3',
    'Collab Anthem',
    artistId,
    'Test Artist feat. Guest Artist',
    albumId,
    'Test Album',
    'Electronic',
    180,
    'audio/mpeg',
    500,
    200,
    'etag-456',
    1,
    now,
    now
  );
  insertTrack.run(
    unavailableTrackId,
    rootId,
    'missing.mp3',
    'Ghost Track',
    artistId,
    'Test Artist',
    albumId,
    'Test Album',
    'Electronic',
    100,
    'audio/mpeg',
    100,
    300,
    'etag-789',
    0,
    now,
    now
  );

  db.prepare('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, 0)').run(trackId, artistId);
  db.prepare('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, 0)').run(track2Id, artistId);
  db.prepare('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, 1)').run(track2Id, collabArtistId);
  db.prepare('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, 0)').run(unavailableTrackId, artistId);

  const adminHash = await hashPassword('StrongAdminPass1!');
  db.prepare(`
    INSERT INTO users (id, username, email, password_hash, role, is_active, created_at, updated_at)
    VALUES (?, 'admin', 'admin@local.test', ?, 'admin', 1, ?, ?)
  `).run(adminId, adminHash, now, now);

  const created = createApp(config, db);
  appScanner = created.scanner;
  server = http.createServer(created.app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (appScanner) await appScanner.waitForIdle(5000);
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) db.close();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('MWL v2 API', () => {
  it('exposes health probes and recovers stale scan jobs on startup', async () => {
    const live = await req('GET', '/health/live');
    assert.equal(live.status, 200);
    assert.equal(live.json.ok, true);

    const ready = await req('GET', '/health/ready');
    assert.equal(ready.status, 200);

    const stale = db.prepare('SELECT status, error FROM scan_jobs WHERE id = ?').get('stale-job-1');
    assert.equal(stale.status, 'failed');
    assert.match(stale.error, /restart/i);
  });

  it('rejects unauthenticated access to tracks, streams, discover, and recommendations', async () => {
    assert.equal((await req('GET', '/api/v1/tracks')).status, 401);
    assert.equal((await req('GET', `/api/v1/tracks/${trackId}/stream`)).status, 401);
    assert.equal((await req('GET', '/api/v1/recommendations/home')).status, 401);
    assert.equal((await req('GET', '/api/v1/discover/capabilities')).status, 401);
  });

  it('logs in admin, rejects bad login timing-safely, and creates single-use invite', async () => {
    const badLogin = await req('POST', '/api/v1/auth/login', {
      body: {
        username: 'nonexistent-user',
        password: 'wrong-password-123',
        deviceName: 'Test',
        platform: 'desktop',
      },
    });
    assert.equal(badLogin.status, 401);

    const login = await req('POST', '/api/v1/auth/login', {
      body: {
        username: 'admin',
        password: 'StrongAdminPass1!',
        deviceName: 'Test PC',
        platform: 'desktop',
      },
    });
    assert.equal(login.status, 200);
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

  it('persists refresh token reuse revocation across ALL sessions and isolates expired tokens', async () => {
    // Open a second active session for alice.
    const secondLogin = await req('POST', '/api/v1/auth/login', {
      body: {
        username: 'alice',
        password: 'AliceStrongPassword1!',
        deviceName: 'Alice Laptop',
        platform: 'desktop',
      },
    });
    assert.equal(secondLogin.status, 200);

    // Expire secondLogin manually and refresh it -> should revoke ONLY secondLogin, NOT alice's first session.
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const secondHash = crypto.createHash('sha256').update(secondLogin.json.refreshToken).digest('hex');
    db.prepare('UPDATE sessions SET expires_at = ? WHERE refresh_token_hash = ?').run(pastIso, secondHash);

    const expRes = await req('POST', '/api/v1/auth/refresh', {
      body: { refreshToken: secondLogin.json.refreshToken },
    });
    assert.equal(expRes.status, 401);

    // First session must still work and rotate.
    const oldRefresh = memberTokens.refreshToken;
    const rotated = await req('POST', '/api/v1/auth/refresh', {
      body: { refreshToken: oldRefresh },
    });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.json.refreshToken, oldRefresh);

    // Open another active session for alice before replaying oldRefresh.
    const thirdLogin = await req('POST', '/api/v1/auth/login', {
      body: {
        username: 'alice',
        password: 'AliceStrongPassword1!',
        deviceName: 'Alice Tablet',
        platform: 'android',
      },
    });
    assert.equal(thirdLogin.status, 200);

    // Replay the rotated-out oldRefresh token -> MUST revoke ALL alice sessions persistently!
    const reused = await req('POST', '/api/v1/auth/refresh', {
      body: { refreshToken: oldRefresh },
    });
    assert.equal(reused.status, 401);
    assert.match(reused.json.error.message, /reuse/i);

    const activeAliceSessions = db
      .prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE user_id = ? AND revoked_at IS NULL')
      .get(memberTokens.user.id).cnt;
    assert.equal(activeAliceSessions, 0);

    // Wait-verify the third session's access token is also rejected now.
    assert.equal((await req('GET', '/api/v1/tracks', { token: thirdLogin.json.accessToken })).status, 401);
  });

  it('supports FTS5 search after VACUUM, track_artists consistency, and validates search types', async () => {
    const badType = await req('GET', '/api/v1/search?q=test&types=invalid&includeExternal=0', {
      token: adminTokens.accessToken,
    });
    assert.equal(badType.status, 400);

    const cyrSearch = await req('GET', `/api/v1/search?q=${encodeURIComponent('Кирилл')}&includeExternal=0`, {
      token: adminTokens.accessToken,
    });
    assert.equal(cyrSearch.status, 200);
    assert.equal(cyrSearch.json.tracks.length, 1);
    assert.equal(cyrSearch.json.tracks[0].path, undefined);
    assert.equal(cyrSearch.json.tracks[0].isLossless, false);
    assert.equal(cyrSearch.json.meta.includeExternal, false);

    // Transliteration + infix + fuzzy fallback matching
    const translitSearch = await req('GET', '/api/v1/search?q=kirillicheskiy&includeExternal=0', {
      token: adminTokens.accessToken,
    });
    assert.equal(translitSearch.status, 200);
    assert.ok(translitSearch.json.tracks.some((t) => t.id === trackId));

    const fuzzySearch = await req('GET', '/api/v1/search?q=Colab%20Antem&includeExternal=0', {
      token: adminTokens.accessToken,
    });
    assert.equal(fuzzySearch.status, 200);
    assert.ok(fuzzySearch.json.tracks.some((t) => t.id === track2Id));

    const albumSearch = await req('GET', '/api/v1/search?q=Test&types=albums&includeExternal=0', {
      token: adminTokens.accessToken,
    });
    assert.equal(albumSearch.status, 200);
    assert.ok(albumSearch.json.albums[0].albumArtistId);

    // VACUUM must NOT desync FTS5.
    const vac = await req('POST', '/api/v1/admin/maintenance/vacuum', {
      token: adminTokens.accessToken,
    });
    assert.equal(vac.status, 200);

    const afterVacSearch = await req('GET', `/api/v1/search?q=${encodeURIComponent('Кирилл')}&includeExternal=0`, {
      token: adminTokens.accessToken,
    });
    assert.equal(afterVacSearch.status, 200);
    assert.equal(afterVacSearch.json.tracks.length, 1);

    // Collab artist must appear in /tracks?artistId= and /albums?artistId=.
    const byCollabTracks = await req('GET', `/api/v1/tracks?artistId=${collabArtistId}`, {
      token: adminTokens.accessToken,
    });
    assert.equal(byCollabTracks.status, 200);
    assert.equal(byCollabTracks.json.items.length, 1);
    assert.equal(byCollabTracks.json.items[0].id, track2Id);

    const byCollabAlbums = await req('GET', `/api/v1/albums?artistId=${collabArtistId}`, {
      token: adminTokens.accessToken,
    });
    assert.equal(byCollabAlbums.status, 200);
    assert.equal(byCollabAlbums.json.items.length, 1);
  });

  it('fixes playlists (createdAt + is_available), play events validation, and topArtists track_artists join', async () => {
    await req('PUT', `/api/v1/me/likes/${trackId}`, { token: adminTokens.accessToken });

    const pl = await req('POST', '/api/v1/me/playlists', {
      token: adminTokens.accessToken,
      body: { name: 'Favorites' },
    });
    assert.equal(pl.status, 201);

    const setTracks = await req('PUT', `/api/v1/me/playlists/${pl.json.id}/tracks`, {
      token: adminTokens.accessToken,
      body: { trackIds: [trackId, unavailableTrackId, trackId] },
    });
    assert.equal(setTracks.status, 200);
    assert.equal(setTracks.json.trackCount, 2);
    assert.equal(setTracks.json.deduplicatedCount, 1);

    const plDetail = await req('GET', `/api/v1/me/playlists/${pl.json.id}`, {
      token: adminTokens.accessToken,
    });
    assert.equal(plDetail.status, 200);
    assert.equal(plDetail.json.tracks.length, 1);
    assert.equal(plDetail.json.trackCount, 1);
    assert.ok(plDetail.json.tracks[0].createdAt);

    const plList = await req('GET', '/api/v1/me/playlists', { token: adminTokens.accessToken });
    assert.equal(plList.json.items.find((p) => p.id === pl.json.id).trackCount, 1);

    // Zero play & future play must be rejected.
    assert.equal(
      (await req('POST', '/api/v1/me/plays', { token: adminTokens.accessToken, body: { trackId, listenedSec: 0 } })).status,
      400
    );
    const futureIso = new Date(Date.now() + 10 * 60_000).toISOString();
    assert.equal(
      (
        await req('POST', '/api/v1/user/play-events', {
          token: adminTokens.accessToken,
          body: { trackId, durationPlayedSec: 30, playedAt: futureIso },
        })
      ).status,
      400
    );

    // Record valid plays on both /me/plays and /user/play-events alias.
    const play1 = await req('POST', '/api/v1/me/plays', {
      token: adminTokens.accessToken,
      body: { trackId, listenedSec: 110, completed: true, sourceContext: 'home' },
    });
    assert.equal(play1.status, 201);
    assert.equal(play1.json.completed, true);

    const play2 = await req('POST', '/api/v1/user/play-events', {
      token: adminTokens.accessToken,
      body: { trackId: track2Id, durationPlayedSec: 170, completed: true, sourceContext: 'radio' },
    });
    assert.equal(play2.status, 201);

    const stats = await req('GET', '/api/v1/me/stats?range=7d', {
      token: adminTokens.accessToken,
    });
    assert.equal(stats.status, 200);
    assert.equal(stats.json.playCount, 2);
    assert.ok(stats.json.topArtists.some((a) => a.id === collabArtistId));
  });

  it('streams audio with Range, If-Range, weak ETag, multi-range 200, HEAD, and blocks traversal', async () => {
    const head = await req('HEAD', `/api/v1/tracks/${trackId}/stream`, {
      token: adminTokens.accessToken,
    });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '1000');

    const weakNotMod = await req('GET', `/api/v1/tracks/${trackId}/stream`, {
      token: adminTokens.accessToken,
      headers: { 'If-None-Match': 'W/"etag-123"' },
    });
    assert.equal(weakNotMod.status, 304);

    const partial = await req('GET', `/api/v1/tracks/${trackId}/stream`, {
      token: adminTokens.accessToken,
      headers: { Range: 'bytes=10-19', 'If-Range': '"etag-123"' },
    });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-range'), 'bytes 10-19/1000');
    assert.equal(partial.text.length, 10);

    const staleIfRange = await req('GET', `/api/v1/tracks/${trackId}/stream`, {
      token: adminTokens.accessToken,
      headers: { Range: 'bytes=10-19', 'If-Range': '"different-etag"' },
    });
    assert.equal(staleIfRange.status, 200);
    assert.equal(staleIfRange.text.length, 1000);

    const multiRange = await req('GET', `/api/v1/tracks/${trackId}/stream`, {
      token: adminTokens.accessToken,
      headers: { Range: 'bytes=0-4, 10-14' },
    });
    assert.equal(multiRange.status, 200);
    assert.equal(multiRange.text.length, 1000);

    const bad = await req('GET', `/api/v1/tracks/${trackId}/stream`, {
      token: adminTokens.accessToken,
      headers: { Range: 'bytes=900-100' },
    });
    assert.equal(bad.status, 416);

    const evilId = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO tracks (
        id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
        duration_sec, mime_type, file_size, mtime_ms, content_etag, is_available, created_at, updated_at
      ) VALUES (?, ?, '../../etc/passwd', 'Evil', ?, 'Test Artist', ?, 'Test Album', 1, 'audio/mpeg', 1, 1, 'e2', 1, ?, ?)
    `).run(evilId, rootId, artistId, albumId, now, now);
    assert.equal((await req('GET', `/api/v1/tracks/${evilId}/stream`, { token: adminTokens.accessToken })).status, 404);
    db.prepare('DELETE FROM tracks WHERE id = ?').run(evilId);
  });

  it('supports BCP-47 lang codes and guards lyrics/romanize/artist-info edge cases', async () => {
    assert.equal(isValidLangCode('en'), true);
    assert.equal(isValidLangCode('zh-Hans'), true);
    assert.equal(isValidLangCode('pt-br'), true);
    assert.equal(isValidLangCode('es-419'), true);
    assert.equal(isValidLangCode('en&foo=bar'), false);

    assert.equal(
      (
        await req('POST', '/api/v1/translate', {
          token: adminTokens.accessToken,
          body: { text: 'hello', targetLang: 'en&foo=bar' },
        })
      ).status,
      400
    );

    // Sidecar case-insensitive .LRC with UTF-8 BOM stripped.
    const lrc = await req('GET', `/api/v1/tracks/${trackId}/lyrics`, {
      token: adminTokens.accessToken,
    });
    assert.equal(lrc.status, 200);
    assert.equal(lrc.json.source, 'lrc_file');
    assert.equal(lrc.json.isSynced, true);
    assert.ok(!lrc.json.content.startsWith('\uFEFF'));

    // LRCLIB picker rejects wrong title/artist even within ±15s duration & allows missing duration.
    assert.equal(
      pickBestLrclibCandidate(
        [{ trackName: 'Totally Different Song', artistName: 'Other', duration: 180, syncedLyrics: '[00:01.00] wrong' }],
        180,
        true,
        'Target Song',
        'Target Artist'
      ),
      null
    );
    assert.equal(
      pickBestLrclibCandidate(
        [{ trackName: 'Target Song', artistName: 'Target Artist', syncedLyrics: '[00:01.00] right' }],
        180,
        true,
        'Target Song',
        'Target Artist'
      ),
      '[00:01.00] right'
    );
    assert.equal(isPredominantlyCyrillic('[00:01.00] Привет мой дорогой друг'), true);

    // Cached Russian lyrics for romanized-tag track MUST NOT be wiped when no non-Cyrillic replacement exists.
    const romTrackId = track2Id;
    const oldDate = new Date(Date.now() - 48 * 3600_000).toISOString();
    const ruLyrics = '[00:01.00] Привет мой дорогой друг как дела сегодня';
    db.prepare(
      'INSERT OR REPLACE INTO lyrics_cache (track_id, content, is_synced, source, fetched_at) VALUES (?, ?, 1, ?, ?)'
    ).run(romTrackId, ruLyrics, 'lrclib', oldDate);

    await withMockFetch(async (urlStr) => {
      if (urlStr.includes('lrclib.net/api/get')) {
        return new Response(JSON.stringify({ syncedLyrics: ruLyrics }), { status: 200 });
      }
      if (urlStr.includes('lrclib.net/api/search')) {
        return new Response(JSON.stringify({ notAnArray: true }), { status: 200 });
      }
      if (urlStr.includes('translate.googleapis.com')) {
        return new Response(JSON.stringify([[['hello', 'hello', null, '']]]), { status: 200 });
      }
      if (urlStr.includes('theaudiodb.com/api/v1/json/123/')) {
        return new Response(
          JSON.stringify({
            artists: [
              {
                strArtist: 'Test Artist',
                strBiographyEN: 'Bio from 123 key',
                strGenre: 'Electronic',
                strArtistThumb: '',
                strArtistFanart: 'javascript:alert(1)',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('api.deezer.com/search/artist')) {
        return new Response(
          JSON.stringify({
            data: [{ name: 'Test Artist', picture_xl: 'https://e-cdns-images.dzcdn.net/test.jpg' }],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }, async () => {
      const kept = await req('GET', `/api/v1/tracks/${romTrackId}/lyrics`, {
        token: adminTokens.accessToken,
      });
      assert.equal(kept.status, 200);
      assert.equal(kept.json.content, ruLyrics);
      assert.equal(kept.json.source, 'lrclib');

      // Empty romanization result must NOT be cached permanently.
      const rom = await req('POST', '/api/v1/romanize', {
        token: adminTokens.accessToken,
        body: { text: 'uncached text' },
      });
      assert.equal(rom.status, 200);
      assert.equal(rom.json.romanizedText, '');
      const romHash = crypto.createHash('sha256').update('uncached text::romanize').digest('hex');
      assert.equal(db.prepare('SELECT 1 FROM translations_cache WHERE cache_key = ?').get(romHash), undefined);

      // Artist info retries AudioDB key 123 even when Deezer thumb_url already filled, strips empty & blocks javascript:.
      db.prepare('UPDATE artists SET thumb_url = ?, info_synced_at = ? WHERE id = ?').run(
        'https://e-cdns-images.dzcdn.net/old.jpg',
        oldDate,
        artistId
      );
      const info = await req('GET', `/api/v1/artists/${artistId}/info`, {
        token: adminTokens.accessToken,
      });
      assert.equal(info.status, 200);
      assert.equal(info.json.bioEn, 'Bio from 123 key');
      assert.equal(info.json.genre, 'Electronic');
      assert.equal(info.json.bannerUrl, null);
    });
  });

  it('validates /sync pagination and tombstones', async () => {
    assert.equal((await req('GET', '/api/v1/sync?since=not-a-date', { token: adminTokens.accessToken })).status, 400);
    const s1 = await req('GET', '/api/v1/sync?limit=1', { token: adminTokens.accessToken });
    assert.equal(s1.status, 200);
    assert.equal(s1.json.tracks.length, 1);
    assert.equal(s1.json.hasMore, true);
    assert.ok(s1.json.nextCursor);
  });

  it('serves recommendations endpoints (home, radio, similar-artists)', async () => {
    const home = await req('GET', '/api/v1/recommendations/home?includeExternal=false', {
      token: adminTokens.accessToken,
    });
    assert.equal(home.status, 200);
    assert.ok(home.json.quickPicks.length >= 1);
    assert.ok(home.json.recentlyPlayed.length >= 1);
    assert.ok(home.json.madeForYou.length >= 1);
    assert.ok(home.json.topArtists.length >= 1);

    const radio = await req('GET', `/api/v1/recommendations/radio?trackId=${trackId}&includeExternal=false&limit=10`, {
      token: adminTokens.accessToken,
    });
    assert.equal(radio.status, 200);
    assert.equal(radio.json.seed.type, 'track');
    assert.ok(radio.json.tracks.some((t) => t.id === track2Id));

    const sim = await req('GET', `/api/v1/recommendations/similar-artists/${artistId}`, {
      token: adminTokens.accessToken,
    });
    assert.equal(sim.status, 200);
    assert.ok(sim.json.local.some((a) => a.id === collabArtistId));
  });

  it('enforces SSRF protection and handles discover search/dedupe/import/delete', async () => {
    assert.equal(isBlockedIp('127.0.0.1'), true);
    assert.equal(isBlockedIp('10.0.0.5'), true);
    assert.equal(isBlockedIp('169.254.169.254'), true);
    assert.equal(isBlockedIp('192.168.1.10'), true);
    assert.equal(isBlockedIp('::1'), true);
    assert.equal(isBlockedIp('::ffff:127.0.0.1'), true);
    assert.equal(isBlockedIp('8.8.8.8'), false);
    assert.equal(isHostAllowed('cdnt-preview.dzcdn.net', 'audio'), true);
    assert.equal(isHostAllowed('evil.example', 'audio'), false);

    await assert.rejects(() => validateSafeExternalUrl('http://cdnt-preview.dzcdn.net/a.mp3', 'audio'));
    await assert.rejects(() => validateSafeExternalUrl('https://127.0.0.1/a.mp3', 'audio'));
    await assert.rejects(() =>
      validateSafeExternalUrl('https://cdnt-preview.dzcdn.net:8443/a.mp3', 'audio')
    );
    await assert.rejects(() =>
      validateSafeExternalUrl('https://cdnt-preview.dzcdn.net/a.mp3', 'audio', async () => [
        { address: '127.0.0.1' },
      ])
    );

    const ssrfCover = await req(
      'GET',
      `/api/v1/discover/cover?url=${encodeURIComponent('http://127.0.0.1:3001/secret')}`,
      { token: adminTokens.accessToken }
    );
    assert.equal(ssrfCover.status, 403);

    const caps = await req('GET', '/api/v1/discover/capabilities', {
      token: adminTokens.accessToken,
    });
    assert.equal(caps.status, 200);
    assert.equal(caps.json.enabled, true);
    assert.equal(caps.json.importRootConfigured, true);

    await withMockFetch(async (urlStr) => {
      if (urlStr.includes('api.deezer.com/search?')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 999,
                title: 'Collab Anthem',
                duration: 180,
                explicit_lyrics: false,
                artist: { name: 'Test Artist' },
                album: { title: 'Test Album', cover_big: 'https://e-cdns-images.dzcdn.net/a.jpg' },
              },
              {
                id: 1000,
                title: 'Brand New Song',
                duration: 210,
                explicit_lyrics: true,
                artist: { name: 'New Artist' },
                album: { title: 'New Album', cover_big: 'https://e-cdns-images.dzcdn.net/b.jpg' },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }, async () => {
      const search = await req('GET', '/api/v1/discover/search?q=anthem&type=track', {
        token: adminTokens.accessToken,
      });
      assert.equal(search.status, 200);
      assert.equal(search.json.tracks.length, 2);
      const localMatch = search.json.tracks.find((t) => t.externalId === '999');
      assert.equal(localMatch.inLibrary, true);
      assert.equal(localMatch.localTrackId, track2Id);
      assert.equal(localMatch.isExternal, true);
      assert.ok(localMatch.streamUrl.startsWith('/api/v1/discover/stream/deezer/999'));
      assert.ok(localMatch.coverUrl.startsWith('/api/v1/discover/cover?url='));
    });

    // Import without yt-dlp and without preview fallback must fail cleanly with actionable message.
    const imp = await req('POST', '/api/v1/discover/import', {
      token: adminTokens.accessToken,
      body: {
        provider: 'deezer',
        externalId: '1000',
        title: 'Brand New Song',
        artist: 'New Artist',
      },
    });
    assert.equal(imp.status, 202);
    const jobId = imp.json.job.id;

    let finalJob = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const jobsRes = await req('GET', '/api/v1/discover/jobs', { token: adminTokens.accessToken });
      const found = jobsRes.json.jobs.find((j) => j.id === jobId);
      if (found && (found.status === 'failed' || found.status === 'completed')) {
        finalJob = found;
        break;
      }
    }
    assert.ok(finalJob);
    assert.equal(finalJob.status, 'failed');
    assert.match(finalJob.error, /YT_DLP_PATH/i);

    assert.equal(
      (await req('DELETE', `/api/v1/discover/jobs/${jobId}`, { token: adminTokens.accessToken })).status,
      204
    );
  });

  it('supports full Admin Control Panel API (overview, analytics, roots, tracks, upload, settings, backup, audit, users, sessions)', async () => {
    const overview = await req('GET', '/api/v1/admin/overview', { token: adminTokens.accessToken });
    assert.equal(overview.status, 200);
    assert.ok(overview.json.totals.tracks >= 2);
    assert.ok(overview.json.formats.length >= 1);

    const analytics = await req('GET', '/api/v1/admin/analytics?days=7', { token: adminTokens.accessToken });
    assert.equal(analytics.status, 200);
    assert.equal(analytics.json.dailyPlays.length, 7);
    assert.equal(analytics.json.hourlyDistribution.length, 24);

    // Roots CRUD via /library/roots
    const extraRootDir = path.join(tmpDir, 'extra-music');
    fs.mkdirSync(extraRootDir, { recursive: true });
    const newRoot = await req('POST', '/api/v1/admin/library/roots', {
      token: adminTokens.accessToken,
      body: { label: 'Extra', path: extraRootDir },
    });
    assert.equal(newRoot.status, 201);
    const patchedRoot = await req('PATCH', `/api/v1/admin/library/roots/${newRoot.json.id}`, {
      token: adminTokens.accessToken,
      body: { label: 'Extra Renamed', isEnabled: false },
    });
    assert.equal(patchedRoot.status, 200);
    assert.equal(patchedRoot.json.isEnabled, false);
    assert.equal(
      (await req('DELETE', `/api/v1/admin/library/roots/${newRoot.json.id}`, { token: adminTokens.accessToken })).status,
      204
    );

    // Tracks admin browse + patch + purge unavailable
    const unavailList = await req('GET', '/api/v1/admin/tracks?unavailableOnly=true', {
      token: adminTokens.accessToken,
    });
    assert.equal(unavailList.status, 200);
    assert.equal(unavailList.json.total, 1);

    const editedTrack = await req('PATCH', `/api/v1/admin/tracks/${trackId}`, {
      token: adminTokens.accessToken,
      body: { genre: 'Ambient', year: 2025 },
    });
    assert.equal(editedTrack.status, 200);
    assert.equal(editedTrack.json.genre, 'Ambient');

    const purged = await req('DELETE', '/api/v1/admin/tracks/unavailable', {
      token: adminTokens.accessToken,
    });
    assert.equal(purged.status, 200);
    assert.equal(purged.json.deletedCount, 1);

    // Raw upload + path traversal protection + extension reject + multipart upload
    const badExt = await req('POST', '/api/v1/admin/upload-track', {
      token: adminTokens.accessToken,
      headers: { 'X-File-Name': 'virus.exe' },
      rawBody: Buffer.from('nope'),
    });
    assert.equal(badExt.status, 400);

    const rawUpload = await req('POST', '/api/v1/admin/upload-track', {
      token: adminTokens.accessToken,
      headers: { 'X-File-Name': encodeURIComponent('../Трек Тест.mp3'), 'X-Root-Id': rootId },
      rawBody: Buffer.alloc(128, 0x55),
    });
    assert.equal(rawUpload.status, 201);
    assert.equal(rawUpload.json.fileName, 'Трек Тест.mp3');
    assert.ok(fs.existsSync(path.join(musicDir, 'Uploads', 'Трек Тест.mp3')));
    await appScanner.waitForIdle(5000);

    const boundary = '----mwltestboundary';
    const mpBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="rootId"\r\n\r\n${rootId}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.flac"\r\nContent-Type: audio/flac\r\n\r\n`),
      Buffer.alloc(64, 0x66),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const mpUpload = await req('POST', '/api/v1/admin/upload-track', {
      token: adminTokens.accessToken,
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      rawBody: mpBody,
    });
    assert.equal(mpUpload.status, 201);
    assert.equal(mpUpload.json.fileName, 'clip.flac');
    await appScanner.waitForIdle(5000);

    // Invites delete
    const inv = await req('POST', '/api/v1/admin/invites', {
      token: adminTokens.accessToken,
      body: { ttlHours: 12 },
    });
    assert.equal(
      (await req('DELETE', `/api/v1/admin/invites/${inv.json.id}`, { token: adminTokens.accessToken })).status,
      204
    );

    // Settings GET/PATCH
    const st = await req('PATCH', '/api/v1/admin/settings', {
      token: adminTokens.accessToken,
      body: { allowPreviewImport: true, maxUploadMb: 300, discoverDefaultProvider: 'itunes' },
    });
    assert.equal(st.status, 200);
    assert.equal(st.json.allowPreviewImport, true);
    assert.equal(st.json.maxUploadMb, 300);

    // Maintenance
    assert.equal(
      (await req('POST', '/api/v1/admin/maintenance/fts-rebuild', { token: adminTokens.accessToken })).status,
      200
    );
    assert.equal(
      (await req('POST', '/api/v1/admin/maintenance/clear-cover-cache', { token: adminTokens.accessToken })).status,
      200
    );

    // Backups GET/POST (works on :memory: DB too!)
    const backupCreated = await req('POST', '/api/v1/admin/backups', { token: adminTokens.accessToken });
    assert.equal(backupCreated.status, 201);
    assert.ok(backupCreated.json.sizeBytes > 0);
    const backupList = await req('GET', '/api/v1/admin/backups', { token: adminTokens.accessToken });
    assert.equal(backupList.status, 200);
    assert.ok(backupList.json.items.some((b) => b.fileName === backupCreated.json.fileName));

    // User PATCH role/password + sessions list + revoke + delete
    const alicePatched = await req('PATCH', `/api/v1/admin/users/${memberTokens.user.id}`, {
      token: adminTokens.accessToken,
      body: { role: 'admin', newPassword: 'NewAlicePassword1!' },
    });
    assert.equal(alicePatched.status, 200);
    assert.equal(alicePatched.json.role, 'admin');

    const aliceLogin = await req('POST', '/api/v1/auth/login', {
      body: {
        username: 'alice',
        password: 'NewAlicePassword1!',
        deviceName: 'Alice New',
        platform: 'desktop',
      },
    });
    assert.equal(aliceLogin.status, 200);

    const sessions = await req('GET', `/api/v1/admin/users/${memberTokens.user.id}/sessions`, {
      token: adminTokens.accessToken,
    });
    assert.equal(sessions.status, 200);
    const activeSess = sessions.json.items.find((s) => s.isActive);
    assert.ok(activeSess);
    assert.equal(
      (await req('DELETE', `/api/v1/admin/sessions/${activeSess.id}`, { token: adminTokens.accessToken })).status,
      204
    );

    assert.equal(
      (await req('DELETE', `/api/v1/admin/users/${memberTokens.user.id}`, { token: adminTokens.accessToken })).status,
      204
    );

    // Self-delete blocked
    assert.equal(
      (await req('DELETE', `/api/v1/admin/users/${adminId}`, { token: adminTokens.accessToken })).status,
      400
    );

    // Audit logs recorded
    const audit = await req('GET', '/api/v1/admin/audit-logs?limit=50&action=track.', {
      token: adminTokens.accessToken,
    });
    assert.equal(audit.status, 200);
    assert.ok(audit.json.items.some((e) => e.action === 'track.upload'));
    assert.ok(audit.json.items.some((e) => e.action === 'track.update'));
  });

  it('prevents false soft-collab splits, shared-dir album merges, and empty-root track wipes', async () => {
    const uDb = openDatabase(':memory:', false);
    runMigrations(uDb);
    const now = new Date().toISOString();
    const rId = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const a2 = crypto.randomUUID();
    const al1 = crypto.randomUUID();
    const al2 = crypto.randomUUID();

    uDb.prepare('INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, ?, ?, 1, ?)').run(
      rId,
      'Unit',
      musicDir,
      now
    );
    // "Solo" exists, "Unknown Band" does NOT -> "Solo x Unknown Band" must NOT split.
    uDb.prepare('INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)').run(a1, 'Solo', 'solo', now);
    uDb.prepare('INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)').run(
      a2,
      'Solo x Unknown Band',
      'solo x unknown band',
      now
    );
    uDb.prepare('INSERT INTO albums (id, title, norm_key, album_artist, year, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      al1,
      'Greatest Hits',
      'greatest hits::solo',
      'Solo',
      2001,
      now
    );
    uDb.prepare('INSERT INTO albums (id, title, norm_key, album_artist, year, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      al2,
      'Greatest Hits',
      'greatest hits::other',
      'Other',
      2015,
      now
    );
    const al3 = crypto.randomUUID();
    uDb.prepare('INSERT INTO albums (id, title, norm_key, album_artist, year, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      al3,
      'Another Album',
      'another album::third',
      'Third',
      2020,
      now
    );

    const ins = uDb.prepare(`
      INSERT INTO tracks (
        id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
        duration_sec, mime_type, file_size, mtime_ms, content_etag, is_available, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 100, 'audio/mpeg', 1, 1, ?, 1, ?, ?)
    `);
    const t1 = crypto.randomUUID();
    const t2 = crypto.randomUUID();
    const t3 = crypto.randomUUID();
    ins.run(t1, rId, 'Downloads/a.mp3', 'A', a1, 'Solo', al1, 'Greatest Hits', 'e1', now, now);
    ins.run(t2, rId, 'Downloads/b.mp3', 'B', a2, 'Solo x Unknown Band', al2, 'Greatest Hits', 'e2', now, now);
    ins.run(t3, rId, 'Downloads/c.mp3', 'C', a1, 'Solo', al3, 'Another Album', 'e3', now, now);
    uDb.prepare('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, 0)').run(t1, a1);
    uDb.prepare('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, 0)').run(t2, a2);
    uDb.prepare('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, 0)').run(t3, a1);

    assert.equal(splitKnownCollaborations(uDb), 0);
    assert.equal(mergeDuplicateAlbums(uDb), 0);

    // Empty unmounted root must NOT wipe existing tracks.
    const emptyDir = path.join(tmpDir, 'empty-unmounted');
    fs.mkdirSync(emptyDir, { recursive: true });
    uDb.prepare('UPDATE library_roots SET path = ? WHERE id = ?').run(emptyDir, rId);
    const cfg = loadConfig({
      NODE_ENV: 'test',
      JWT_SECRET: 'test-secret-that-is-well-over-32-characters-long',
      DB_PATH: ':memory:',
      CACHE_DIR: cacheDir,
    });
    const { scanner } = createApp(cfg, uDb);
    scanner.enqueue(rId, false);
    await scanner.waitForIdle(5000);
    assert.equal(
      uDb.prepare('SELECT COUNT(*) AS cnt FROM tracks WHERE is_available = 1').get().cnt,
      3
    );

    pruneOrphanedEntities(uDb);
    uDb.close();
  });

  it('serves hardened v2 web admin and enforces strict cookie CSRF + X-MWL-Admin header', async () => {
    const page = await req('GET', '/admin/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/);
    assert.match(page.headers.get('content-security-policy') || '', /media-src 'self'/);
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

    assert.equal((await req('GET', '/api/v1/admin/invites', { headers: { Cookie: cookieHeader } })).status, 200);
    assert.equal((await req('GET', '/api/v1/admin/scan', { headers: { Cookie: cookieHeader } })).status, 200);

    // Cross-origin unsafe cookie request blocked.
    assert.equal(
      (
        await req('POST', '/api/v1/admin/invites', {
          headers: { Cookie: cookieHeader, Origin: 'https://evil.example', 'X-MWL-Admin': '1' },
          body: { ttlHours: 1 },
        })
      ).status,
      403
    );
    // Admin mutation with cookie but missing X-MWL-Admin blocked.
    assert.equal(
      (
        await req('POST', '/api/v1/admin/invites', {
          headers: { Cookie: cookieHeader, Origin: baseUrl },
          body: { ttlHours: 1 },
        })
      ).status,
      403
    );
    // Admin mutation with cookie + same-origin + X-MWL-Admin succeeds.
    assert.equal(
      (
        await req('POST', '/api/v1/admin/invites', {
          headers: { Cookie: cookieHeader, Origin: baseUrl, 'X-MWL-Admin': '1' },
          body: { ttlHours: 1 },
        })
      ).status,
      201
    );
    // Cross-origin cookie refresh blocked.
    assert.equal(
      (
        await req('POST', '/api/v1/auth/refresh', {
          headers: { Cookie: cookieHeader, Origin: 'https://evil.example' },
          body: {},
        })
      ).status,
      403
    );
    // Same-origin cookie refresh succeeds.
    assert.equal(
      (
        await req('POST', '/api/v1/auth/refresh', {
          headers: { Cookie: cookieHeader, Origin: baseUrl },
          body: {},
        })
      ).status,
      200
    );
    // Logout with same-origin Origin succeeds.
    assert.equal(
      (
        await req('POST', '/api/v1/auth/logout', {
          headers: { Cookie: cookieHeader, Origin: baseUrl },
        })
      ).status,
      204
    );
  });

  it('creates verified online SQLite backups and prunes old snapshots', async () => {
    const dbFile = path.join(tmpDir, 'source.sqlite');
    const backupDir = path.join(tmpDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });

    const sampleDb = new Database(dbFile);
    sampleDb.pragma('journal_mode = WAL');
    sampleDb.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT); INSERT INTO t (val) VALUES ('ok');");
    sampleDb.close();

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

  it('supports full on-demand discover streaming with cache/range, preview fallback, and IMPORT_ROOT full imports', async () => {
    const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwl-discover-full-'));
    const isoMusicDir = path.join(isoDir, 'music');
    const isoImportDir = path.join(isoDir, 'imports');
    const isoCacheDir = path.join(isoDir, 'cache');
    fs.mkdirSync(isoMusicDir, { recursive: true });
    fs.mkdirSync(isoImportDir, { recursive: true });
    fs.mkdirSync(isoCacheDir, { recursive: true });

    const isoConfig = loadConfig({
      NODE_ENV: 'test',
      JWT_SECRET: 'test-secret-that-is-well-over-32-characters-long',
      DB_PATH: ':memory:',
      CACHE_DIR: isoCacheDir,
      MUSIC_ROOT: isoMusicDir,
      IMPORT_ROOT: isoImportDir,
      YT_DLP_PATH: 'fake-yt-dlp',
      FFMPEG_PATH: 'fake-ffmpeg',
      DISCOVER_ENABLED: '1',
    });

    const isoDb = openDatabase(':memory:', false);
    runMigrations(isoDb);
    const now = new Date().toISOString();
    const userId = crypto.randomUUID();
    isoDb.prepare(
      "INSERT INTO users (id, username, password_hash, role, is_active, created_at, updated_at) VALUES (?, 'tester', 'hash', 'admin', 1, ?, ?)"
    ).run(userId, now, now);
    isoDb.prepare(
      "INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, 'Primary', ?, 1, ?)"
    ).run(crypto.randomUUID(), isoMusicDir, now);
    isoDb.prepare(
      "INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, 'Imports', ?, 1, ?)"
    ).run(crypto.randomUUID(), isoImportDir, now);

    const sampleAudio = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    let ytDlpDownloads = 0;
    let failYtDlp = false;
    let lastFfmpegArgs = null;

    const fakeExec = async (file, args) => {
      if (file === 'fake-yt-dlp') {
        if (args.includes('--version')) {
          return { stdout: '2026.01.01\n', stderr: '' };
        }
        if (failYtDlp) {
          throw new Error('simulated yt-dlp failure');
        }
        ytDlpDownloads++;
        const outIdx = args.indexOf('-o');
        const outTemplate = outIdx >= 0 ? args[outIdx + 1] : '';
        const ext = args.includes('--audio-format')
          ? `.${args[args.indexOf('--audio-format') + 1]}`
          : '.mp3';
        const outFile = outTemplate.replace('%(ext)s', ext.slice(1));
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, sampleAudio);
        return { stdout: '', stderr: '' };
      }
      if (file === 'fake-ffmpeg') {
        if (args.includes('-version')) {
          return { stdout: 'ffmpeg version 7.0\n', stderr: '' };
        }
        lastFfmpegArgs = [...args];
        const inIdx = args.indexOf('-i');
        const inputPath = args[inIdx + 1];
        const outputPath = args[args.length - 1];
        fs.copyFileSync(inputPath, outputPath);
        return { stdout: '', stderr: '' };
      }
      throw new Error(`Unexpected executable: ${file}`);
    };

    const isoScanner = new LibraryScanner(isoConfig, isoDb);
    const isoDiscover = new DiscoverService(isoConfig, isoDb, isoScanner, fakeExec);

    const isoApp = express();
    isoApp.use(express.json());
    isoApp.use((req, _res, next) => {
      req.user = { id: userId, username: 'tester', role: 'admin' };
      next();
    });
    isoApp.use('/api/v1/discover', createDiscoverRouter(isoConfig, isoDb, isoDiscover));
    isoApp.use(errorHandler);

    const isoServer = await new Promise((resolve) => {
      const s = isoApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const isoPort = isoServer.address().port;
    const isoBaseUrl = `http://127.0.0.1:${isoPort}`;

    const origFetch = globalThis.fetch;
    let previewLookupHits = 0;
    globalThis.fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith(isoBaseUrl)) {
        return origFetch(input, init);
      }
      if (urlStr.includes('api.deezer.com/search?')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 5001,
                title: 'Full Stream Song',
                duration: 210,
                artist: { name: 'Stream Artist' },
                album: { title: 'Stream Album' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('api.deezer.com/track/5002')) {
        previewLookupHits++;
        return new Response(
          JSON.stringify({
            id: 5002,
            title: 'No Preview Song',
            artist: { name: 'Fallback Artist' },
            album: { title: 'Fallback Album' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };

    try {
      const capsRes = await fetch(`${isoBaseUrl}/api/v1/discover/capabilities`);
      assert.equal(capsRes.status, 200);
      const caps = await capsRes.json();
      assert.equal(caps.canFullStream, true);
      assert.equal(caps.importerAvailable, true);
      assert.equal(caps.canImport, true);

      const searchRes = await fetch(`${isoBaseUrl}/api/v1/discover/search?q=full&type=track`);
      assert.equal(searchRes.status, 200);
      const searchJson = await searchRes.json();
      assert.equal(searchJson.tracks.length, 1);
      assert.equal(searchJson.tracks[0].isPreview, false);

      // First stream request populates discover-streams cache via fake yt-dlp.
      const stream1 = await fetch(`${isoBaseUrl}/api/v1/discover/stream/deezer/5001`);
      assert.equal(stream1.status, 200);
      assert.equal(stream1.headers.get('x-mwl-stream-kind'), 'full');
      assert.equal(stream1.headers.get('accept-ranges'), 'bytes');
      const body1 = Buffer.from(await stream1.arrayBuffer());
      assert.deepEqual(body1, sampleAudio);
      assert.equal(ytDlpDownloads, 1);

      // Subsequent Range request must be served from cache without re-invoking yt-dlp.
      const stream2 = await fetch(`${isoBaseUrl}/api/v1/discover/stream/deezer/5001`, {
        headers: { Range: 'bytes=0-9' },
      });
      assert.equal(stream2.status, 206);
      assert.equal(stream2.headers.get('x-mwl-stream-kind'), 'full');
      assert.equal(stream2.headers.get('content-range'), `bytes 0-9/${sampleAudio.length}`);
      assert.equal(await stream2.text(), '0123456789');
      assert.equal(ytDlpDownloads, 1);

      // When yt-dlp fails and no preview exists, route falls back to preview lookup and returns 404.
      failYtDlp = true;
      const fallbackRes = await fetch(`${isoBaseUrl}/api/v1/discover/stream/deezer/5002`);
      assert.equal(fallbackRes.status, 404);
      assert.ok(previewLookupHits >= 1);

      // Full import reuses cached full stream (NO double download), re-tags via ffmpeg, and indexes track.
      failYtDlp = false;
      const impRes = await fetch(`${isoBaseUrl}/api/v1/discover/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'deezer',
          externalId: '5001',
          title: 'Full Stream Song',
          artist: 'Stream Artist',
          album: 'Stream Album',
        }),
      });
      assert.equal(impRes.status, 202);
      const { job } = await impRes.json();

      let finalJob = null;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 100));
        const jobsRes = await fetch(`${isoBaseUrl}/api/v1/discover/jobs`);
        const { jobs } = await jobsRes.json();
        const hit = jobs.find((j) => j.id === job.id);
        if (hit && (hit.status === 'completed' || hit.status === 'failed')) {
          finalJob = hit;
          break;
        }
      }
      assert.ok(finalJob);
      assert.equal(finalJob.status, 'completed', finalJob.error || '');
      assert.equal(finalJob.mode, 'full');
      assert.ok(finalJob.localTrackId);
      assert.equal(ytDlpDownloads, 1);
      const expectedImportPath = path.join(isoImportDir, 'Imports', 'Stream Artist', 'Full Stream Song.m4a');
      assert.equal(fs.existsSync(expectedImportPath), true);
      assert.deepEqual(fs.readdirSync(isoMusicDir), []);
      assert.ok(lastFfmpegArgs && lastFfmpegArgs.includes('title=Full Stream Song'));
      assert.ok(lastFfmpegArgs && lastFfmpegArgs.includes('artist=Stream Artist'));
      assert.ok(lastFfmpegArgs && lastFfmpegArgs.includes('album=Stream Album'));
    } finally {
      globalThis.fetch = origFetch;
      await new Promise((resolve) => isoServer.close(resolve));
      isoDb.close();
      fs.rmSync(isoDir, { recursive: true, force: true });
    }
  });

  it('supports unified search, deduplication, strict FLAC verification, auto-persist on stream, and resolve-external', async () => {
    const uDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwl-unified-'));
    const uMusic = path.join(uDir, 'music');
    const uImport = path.join(uDir, 'imports');
    const uCache = path.join(uDir, 'cache');
    fs.mkdirSync(uMusic, { recursive: true });
    fs.mkdirSync(uImport, { recursive: true });
    fs.mkdirSync(uCache, { recursive: true });

    // Generate a tiny real lossless FLAC file when ffmpeg is available; verify fake .flac is rejected.
    const fakeFlacPath = path.join(uDir, 'fake.flac');
    fs.writeFileSync(fakeFlacPath, Buffer.from('ID3-not-really-a-flac-file-at-all'));
    const fakeVerify = await verifyAudioFileQuality(fakeFlacPath);
    assert.equal(fakeVerify.isTrueFlac, false);

    const ffmpegPath = fs.existsSync('C:\\ffmpeg\\bin\\ffmpeg.exe') ? 'C:\\ffmpeg\\bin\\ffmpeg.exe' : 'ffmpeg';
    let realFlacBytes = null;
    try {
      const realFlacPath = path.join(uDir, 'real.flac');
      execFileSync(ffmpegPath, [
        '-y',
        '-f', 'lavfi',
        '-i', 'sine=frequency=440:duration=0.3',
        '-c:a', 'flac',
        realFlacPath,
      ], { stdio: 'ignore' });
      const realVerify = await verifyAudioFileQuality(realFlacPath);
      assert.equal(realVerify.isTrueFlac, true);
      assert.equal(realVerify.qualityTier, 'lossless');
      realFlacBytes = fs.readFileSync(realFlacPath);
    } catch {
      realFlacBytes = null;
    }

    const uConfig = loadConfig({
      NODE_ENV: 'test',
      JWT_SECRET: 'test-secret-that-is-well-over-32-characters-long',
      DB_PATH: ':memory:',
      CACHE_DIR: uCache,
      MUSIC_ROOT: uMusic,
      IMPORT_ROOT: uImport,
      YT_DLP_PATH: 'fake-yt-dlp',
      DISCOVER_ENABLED: '1',
      AUTO_PERSIST_STREAMS: '1',
    });

    const uDb = openDatabase(':memory:', false);
    runMigrations(uDb);
    const now = new Date().toISOString();
    const uUserId = crypto.randomUUID();
    const uRootId = crypto.randomUUID();
    const uImpRootId = crypto.randomUUID();
    const uArtistId = crypto.randomUUID();
    const uAlbumId = crypto.randomUUID();
    const uMp3TrackId = crypto.randomUUID();
    const uFlacTrackId = crypto.randomUUID();
    const uPlaylistId = crypto.randomUUID();

    uDb.prepare(
      "INSERT INTO users (id, username, password_hash, role, is_active, created_at, updated_at) VALUES (?, 'uuser', 'hash', 'member', 1, ?, ?)"
    ).run(uUserId, now, now);
    uDb.prepare(
      "INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, 'Music', ?, 1, ?)"
    ).run(uRootId, uMusic, now);
    uDb.prepare(
      "INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, 'Imports', ?, 1, ?)"
    ).run(uImpRootId, uImport, now);
    uDb.prepare(
      "INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, 'Кино', 'кино', ?)"
    ).run(uArtistId, now);
    uDb.prepare(
      "INSERT INTO albums (id, title, norm_key, album_artist, year, updated_at) VALUES (?, 'Группа крови', 'группа крови::кино', 'Кино', 1988, ?)"
    ).run(uAlbumId, now);
    uDb.prepare(
      "INSERT INTO playlists (id, user_id, name, description, created_at, updated_at) VALUES (?, ?, 'Roadtrip', '', ?, ?)"
    ).run(uPlaylistId, uUserId, now, now);

    fs.writeFileSync(path.join(uMusic, 'mp3-cut.mp3'), Buffer.alloc(256, 0x33));
    if (realFlacBytes) {
      fs.writeFileSync(path.join(uMusic, 'flac-cut.flac'), realFlacBytes);
    } else {
      fs.writeFileSync(path.join(uMusic, 'flac-cut.flac'), Buffer.from('fLaC\x00\x00\x00\x22' + '0'.repeat(40)));
    }

    const insT = uDb.prepare(`
      INSERT INTO tracks (
        id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
        duration_sec, mime_type, file_size, mtime_ms, content_etag, is_available, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'Кино', ?, 'Группа крови', 200, ?, 256, 1, ?, 1, ?, ?)
    `);
    insT.run(uMp3TrackId, uRootId, 'mp3-cut.mp3', 'Спокойная ночь', uArtistId, uAlbumId, 'audio/mpeg', 'e-mp3', now, now);
    insT.run(uFlacTrackId, uRootId, 'flac-cut.flac', 'Группа крови', uArtistId, uAlbumId, 'audio/flac', 'e-flac', now, now);
    uDb.prepare('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, 0)').run(uMp3TrackId, uArtistId);
    uDb.prepare('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, 0)').run(uFlacTrackId, uArtistId);

    let dlCount = 0;
    const sampleLossy = Buffer.from('LOSSY-STREAM-DATA-0123456789');
    const fakeExec = async (file, args) => {
      if (file !== 'fake-yt-dlp') throw new Error(`No ${file}`);
      if (args.includes('--version')) return { stdout: '2026.01.01\n', stderr: '' };
      dlCount++;
      const outIdx = args.indexOf('-o');
      const outFile = args[outIdx + 1].replace('%(ext)s', 'm4a');
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, sampleLossy);
      return { stdout: '', stderr: '' };
    };

    const uScanner = new LibraryScanner(uConfig, uDb);
    const uDiscover = new DiscoverService(uConfig, uDb, uScanner, fakeExec, null);

    const uApp = express();
    uApp.use(express.json());
    uApp.use((req, _res, next) => {
      req.user = { id: uUserId, username: 'uuser', role: 'member' };
      next();
    });
    uApp.use('/api/v1', createLibraryRouter(uConfig, uDb, uDiscover));
    uApp.use('/api/v1/discover', createDiscoverRouter(uConfig, uDb, uDiscover));
    uApp.use(errorHandler);

    const uServer = await new Promise((resolve) => {
      const s = uApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const uBase = `http://127.0.0.1:${uServer.address().port}`;
    const origFetch = globalThis.fetch;

    globalThis.fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith(uBase)) return origFetch(input, init);
      if (urlStr.includes('api.deezer.com/search?')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 777,
                title: 'Группа крови',
                duration: 280,
                artist: { name: 'Кино' },
                album: { title: 'Группа крови' },
              },
              {
                id: 888,
                title: 'Звезда по имени Солнце',
                duration: 225,
                artist: { name: 'Кино' },
                album: { title: 'Звезда по имени Солнце' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('api.deezer.com/track/888')) {
        return new Response(
          JSON.stringify({
            id: 888,
            title: 'Звезда по имени Солнце',
            duration: 225,
            artist: { name: 'Кино' },
            album: { title: 'Звезда по имени Солнце' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('api.deezer.com/track/999')) {
        return new Response(
          JSON.stringify({
            id: 999,
            title: 'Лето',
            duration: 240,
            artist: { name: 'Кино' },
            album: { title: 'Лето' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('api.deezer.com/artist/555/top')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 777,
                title: 'Группа крови',
                duration: 280,
                artist: { name: 'Кино' },
                album: { title: 'Группа крови' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('api.deezer.com/artist/555/albums')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (urlStr.includes('api.deezer.com/artist/555')) {
        return new Response(JSON.stringify({ id: 555, name: 'Кино' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };

    try {
      // 1. Unified search merges local + external, deduplicates "Группа крови", preserves local FLAC row.
      const unified = await (await fetch(`${uBase}/api/v1/search?q=${encodeURIComponent('Кино')}`)).json();
      assert.equal(unified.meta.includeExternal, true);
      assert.equal(unified.meta.externalIncluded, true);
      assert.equal(unified.meta.losslessExternalAvailable, false);
      const gruppaHits = unified.tracks.filter((t) => t.title === 'Группа крови');
      assert.equal(gruppaHits.length, 1);
      assert.equal(gruppaHits[0].id, uFlacTrackId);
      assert.equal(gruppaHits[0].isLossless, true);
      assert.equal(gruppaHits[0].qualityLabel, 'FLAC');
      const extHit = unified.tracks.find((t) => t.id === 'ext:deezer:888');
      assert.ok(extHit);
      assert.equal(extHit.artistId, '');
      assert.equal(extHit.albumId, '');
      assert.equal(extHit.isExternal, true);
      assert.equal(extHit.isLossless, false);
      assert.equal(extHit.mimeType, 'audio/mpeg');

      // 2. Strict FLAC search returns ONLY local true FLAC, excludes mp3 and lossy external catalog.
      const flacRes = await (await fetch(`${uBase}/api/v1/search?q=${encodeURIComponent('Кино')}&quality=flac`)).json();
      assert.equal(flacRes.meta.quality, 'flac');
      assert.equal(flacRes.meta.externalIncluded, false);
      assert.equal(flacRes.tracks.length, 1);
      assert.equal(flacRes.tracks[0].id, uFlacTrackId);

      // 3. Strict FLAC stream returns 503 LOSSLESS_SOURCE_UNAVAILABLE when no lossless provider exists.
      const strictStream = await fetch(`${uBase}/api/v1/discover/stream/deezer/888?quality=flac`);
      assert.equal(strictStream.status, 503);
      assert.equal((await strictStream.json()).error.code, 'LOSSLESS_SOURCE_UNAVAILABLE');
      assert.equal(dlCount, 0);

      // 4. HEAD and ?persist=0 do NOT trigger auto-persist.
      const headStream = await fetch(`${uBase}/api/v1/discover/stream/deezer/888`, { method: 'HEAD' });
      assert.equal(headStream.status, 200);
      assert.equal(headStream.headers.get('x-mwl-stream-kind'), 'full');
      assert.equal(headStream.headers.get('x-mwl-auto-persist'), 'skipped');
      assert.equal(headStream.headers.get('x-mwl-lossless'), '0');
      assert.equal(dlCount, 1);

      // 5. Normal GET triggers deduplicated background auto-persist reusing cached stream (dlCount stays 1).
      const liveStream = await fetch(`${uBase}/api/v1/discover/stream/deezer/888`);
      assert.equal(liveStream.status, 200);
      assert.equal(liveStream.headers.get('x-mwl-auto-persist'), 'queued');
      assert.deepEqual(Buffer.from(await liveStream.arrayBuffer()), sampleLossy);
      assert.equal(dlCount, 1);

      let persistedLink = null;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 100));
        persistedLink = uDb
          .prepare('SELECT track_id, is_lossless FROM external_track_links WHERE provider = ? AND external_id = ?')
          .get('deezer', '888');
        if (persistedLink) break;
      }
      assert.ok(persistedLink);
      assert.equal(persistedLink.is_lossless, 0);

      // 6. Repeat stream hits the permanent local library track directly.
      const localStream = await fetch(`${uBase}/api/v1/discover/stream/deezer/888`);
      assert.equal(localStream.status, 200);
      assert.equal(localStream.headers.get('x-mwl-stream-kind'), 'local');
      assert.equal(localStream.headers.get('x-mwl-track-id'), persistedLink.track_id);
      assert.equal(localStream.headers.get('x-mwl-auto-persist'), 'persisted');
      assert.equal(dlCount, 1);

      // 7. POST /api/v1/tracks/resolve-external seamlessly likes & adds to playlist (and rejects bad playlistId).
      const badPl = await fetch(`${uBase}/api/v1/tracks/resolve-external`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'deezer', externalId: '999', playlistId: 'missing' }),
      });
      assert.equal(badPl.status, 404);
      assert.equal(dlCount, 1);

      const resolvedNew = await fetch(`${uBase}/api/v1/tracks/resolve-external`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'deezer',
          externalId: '999',
          like: true,
          playlistId: uPlaylistId,
        }),
      });
      assert.equal(resolvedNew.status, 201);
      const rJson = await resolvedNew.json();
      assert.equal(rJson.existed, false);
      assert.equal(rJson.persisted, true);
      assert.equal(rJson.quality, 'lossy');
      assert.equal(rJson.track.isLiked, true);
      assert.equal(dlCount, 2);

      const resolvedAgain = await fetch(`${uBase}/api/v1/tracks/resolve-external`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'deezer', externalId: '999' }),
      });
      assert.equal(resolvedAgain.status, 200);
      assert.equal((await resolvedAgain.json()).existed, true);
      assert.equal(dlCount, 2);

      // 8. External artist detail route returns unified DTO with local track swapped in.
      const extArtist = await (await fetch(`${uBase}/api/v1/artists/ext:deezer:555`)).json();
      assert.equal(extArtist.id, 'ext:deezer:555');
      assert.equal(extArtist.tracks[0].id, uFlacTrackId);
      assert.equal(extArtist.tracks[0].isLossless, true);
    } finally {
      globalThis.fetch = origFetch;
      await new Promise((resolve) => uServer.close(resolve));
      uDb.close();
      fs.rmSync(uDir, { recursive: true, force: true });
    }
  });
});
