import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { loadConfig } from '../dist-v2/src/config.js';
import { openDatabase } from '../dist-v2/src/db/client.js';
import { runMigrations } from '../dist-v2/src/db/migrations.js';
import { createApp } from '../dist-v2/src/app.js';
import { hashPassword } from '../dist-v2/src/modules/auth/router.js';
import {
  parseEbur128Summary,
  deriveAudioFeatures,
} from '../dist-v2/src/modules/recommendations/audioAnalyzer.js';
import { REC_PRESETS } from '../dist-v2/src/modules/recommendations/types.js';

const TEST_PASSWORD = 'StrongTestPassword1!';
let sharedPasswordHash;

function isoDaysAgo(days, extraMs = 0) {
  return new Date(Date.now() - days * 86_400_000 + extraMs).toISOString();
}

function isoMinutesAgo(minutes) {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function extractCookies(headers) {
  const raw = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : headers.get('set-cookie')
      ? [headers.get('set-cookie')]
      : [];
  return raw
    .map((line) => line.split(';')[0]?.trim())
    .filter(Boolean)
    .join('; ');
}

async function createTestHarness(configOverrides = {}) {
  if (!sharedPasswordHash) {
    sharedPasswordHash = await hashPassword(TEST_PASSWORD);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mwl-rec-v2-test-'));
  const musicDir = path.join(tmpDir, 'music');
  const cacheDir = path.join(tmpDir, 'cache');
  fs.mkdirSync(musicDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'recommendations-test-secret-that-is-well-over-32-chars',
    DB_PATH: ':memory:',
    CACHE_DIR: cacheDir,
    MUSIC_ROOT: musicDir,
    DISCOVER_ENABLED: '1',
    EXTERNAL_METADATA_ENABLED: '1',
    AUDIO_ANALYSIS_ENABLED: '0',
    REC_REBUILD_INTERVAL_MINUTES: '0',
    REC_HOME_CACHE_TTL_SEC: '300',
    ...configOverrides,
  });

  const db = openDatabase(':memory:', false);
  runMigrations(db);

  const rootId = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, ?, ?, 1, ?)'
  ).run(rootId, 'TestLibrary', musicDir, now);

  const created = createApp(config, db);
  const server = http.createServer(created.app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const req = async (method, urlPath, { token, cookie, body, headers } = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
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
  };

  const createUser = async (username, role = 'member', platform = 'desktop') => {
    const id = crypto.randomUUID();
    const ts = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (id, username, email, password_hash, role, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    `).run(id, username, `${username}@local.test`, sharedPasswordHash, role, ts, ts);

    const login = await req('POST', '/api/v1/auth/login', {
      body: {
        username,
        password: TEST_PASSWORD,
        deviceName: `${username}-device`,
        platform,
      },
    });
    assert.equal(login.status, 200, `Login failed for ${username}: ${login.text}`);
    return {
      id,
      username,
      role,
      accessToken: login.json.accessToken,
      refreshToken: login.json.refreshToken,
      cookie: extractCookies(login.headers),
    };
  };

  const seedArtist = ({
    id = crypto.randomUUID(),
    name,
    genre = null,
    style = null,
    mood = null,
    country = null,
    formedYear = null,
    mbArtistId = null,
    updatedAt = now,
  }) => {
    const normName = name.trim().toLowerCase().replace(/\s+/g, ' ');
    db.prepare(`
      INSERT INTO artists (id, name, norm_name, genre, style, mood, country, formed_year, mb_artist_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, normName, genre, style, mood, country, formedYear, mbArtistId, updatedAt);
    return id;
  };

  const seedAlbum = ({
    id = crypto.randomUUID(),
    title,
    albumArtist,
    year = 2023,
    coverHash = null,
    updatedAt = now,
  }) => {
    const normKey = `${title.trim().toLowerCase()}::${albumArtist.trim().toLowerCase()}`;
    db.prepare(`
      INSERT INTO albums (id, title, norm_key, album_artist, year, cover_hash, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, title, normKey, albumArtist, year, coverHash, updatedAt);
    return id;
  };

  const seedTrack = ({
    id = crypto.randomUUID(),
    relPath,
    title,
    artistId,
    artistName,
    extraArtistIds = [],
    albumId,
    albumTitle,
    genre = 'Electronic',
    genresJson = null,
    mood = null,
    year = 2023,
    bpm = 120,
    durationSec = 200,
    bitrateKbps = 320,
    sampleRate = 44100,
    mimeType = 'audio/mpeg',
    fileSize = 4_000_000,
    coverHash = null,
    isAvailable = 1,
    createdAt = now,
    updatedAt = now,
    audioFeatures = null,
  }) => {
    const safeRel = relPath ?? `${id}.mp3`;
    db.prepare(`
      INSERT INTO tracks (
        id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
        year, genre, genres_json, bpm, mood, duration_sec, bitrate_kbps, sample_rate,
        mime_type, file_size, mtime_ms, content_etag, cover_hash, is_available, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      rootId,
      safeRel,
      title,
      artistId,
      artistName,
      albumId,
      albumTitle,
      year,
      genre,
      genresJson ? JSON.stringify(genresJson) : null,
      bpm,
      mood,
      durationSec,
      bitrateKbps,
      sampleRate,
      mimeType,
      fileSize,
      Date.now(),
      `etag-${id.slice(0, 8)}`,
      coverHash,
      isAvailable,
      createdAt,
      updatedAt
    );

    const allArtists = [artistId, ...extraArtistIds.filter((a) => a !== artistId)];
    const insTa = db.prepare(
      'INSERT OR IGNORE INTO track_artists (track_id, artist_id, position) VALUES (?, ?, ?)'
    );
    for (let i = 0; i < allArtists.length; i++) {
      insTa.run(id, allArtists[i], i);
    }

    if (audioFeatures) {
      db.prepare(`
        INSERT OR REPLACE INTO track_audio_features (
          track_id, lufs, lra, true_peak_db, bpm, musical_key, energy, chill,
          tempo_bucket, mood_tags_json, source, analyzed_at, file_mtime_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        audioFeatures.lufs ?? null,
        audioFeatures.lra ?? null,
        audioFeatures.truePeakDb ?? null,
        audioFeatures.bpm ?? bpm,
        audioFeatures.musicalKey ?? null,
        audioFeatures.energy ?? null,
        audioFeatures.chill ?? null,
        audioFeatures.tempoBucket ?? null,
        JSON.stringify(audioFeatures.moodTags ?? []),
        audioFeatures.source ?? 'tags',
        now,
        1000
      );
    }
    return id;
  };

  const insertPlay = ({
    userId,
    trackId,
    listenedSec = 190,
    completed = 1,
    skipped = 0,
    isFastSkip = 0,
    sourceContext = 'home',
    sessionId = null,
    localHour = 14,
    playedAt = now,
  }) => {
    db.prepare(`
      INSERT INTO play_events (
        user_id, track_id, listened_sec, duration_played_sec, played_ms,
        completed, skipped, is_fast_skip, source_context, session_id, local_hour, played_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId,
      trackId,
      listenedSec,
      listenedSec,
      Math.round(listenedSec * 1000),
      completed,
      skipped,
      isFastSkip,
      sourceContext,
      sessionId,
      localHour,
      playedAt
    );
  };

  const withMockFetch = async (mockImpl, fn) => {
    const orig = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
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
  };

  const waitForJob = async (adminToken, jobId, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      const res = await req('GET', `/api/v1/admin/recommendations/jobs/${jobId}`, {
        token: adminToken,
      });
      assert.equal(res.status, 200, `Failed to poll job ${jobId}: ${res.text}`);
      last = res.json;
      if (last.status === 'completed' || last.status === 'failed' || last.status === 'cancelled') {
        return last;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for job ${jobId}; last status=${last?.status}`);
  };

  const cleanup = async () => {
    await created.scanner.waitForIdle(5000);
    await created.audioAnalyzer.waitForIdle(5000);
    created.app.locals.dispose();
    await new Promise((resolve) => server.close(resolve));
    if (db.open) db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  return {
    tmpDir,
    musicDir,
    cacheDir,
    config,
    db,
    rootId,
    baseUrl,
    ...created,
    req,
    createUser,
    seedArtist,
    seedAlbum,
    seedTrack,
    insertPlay,
    withMockFetch,
    waitForJob,
    cleanup,
  };
}

function assertStrictTrackDto(track, contextLabel) {
  assert.ok(track && typeof track === 'object', `${contextLabel}: track must be object`);
  assert.equal(typeof track.id, 'string', `${contextLabel}: id must be string`);
  assert.ok(track.id.length > 0, `${contextLabel}: id must be non-empty`);
  assert.equal(typeof track.title, 'string', `${contextLabel}: title must be string`);
  assert.equal(typeof track.artistId, 'string', `${contextLabel}: artistId must be string`);
  assert.equal(typeof track.artistName, 'string', `${contextLabel}: artistName must be string`);
  assert.equal(typeof track.albumId, 'string', `${contextLabel}: albumId must be string`);
  assert.equal(typeof track.albumTitle, 'string', `${contextLabel}: albumTitle must be string`);
  assert.equal(typeof track.mimeType, 'string', `${contextLabel}: mimeType must be string`);
  assert.equal(typeof track.contentEtag, 'string', `${contextLabel}: contentEtag must be string`);
  assert.equal(typeof track.updatedAt, 'string', `${contextLabel}: updatedAt must be string`);

  // Non-nullable primitives on BOTH Windows System.Text.Json and Android kotlinx.serialization
  assert.equal(typeof track.durationSec, 'number', `${contextLabel}: durationSec must be number`);
  assert.ok(Number.isFinite(track.durationSec), `${contextLabel}: durationSec must be finite`);
  assert.equal(typeof track.isLiked, 'boolean', `${contextLabel}: isLiked must be boolean`);
  assert.equal(typeof track.isAvailable, 'boolean', `${contextLabel}: isAvailable must be boolean`);
  assert.equal(typeof track.isLossless, 'boolean', `${contextLabel}: isLossless must be boolean`);
  assert.equal(typeof track.fileSize, 'number', `${contextLabel}: fileSize must be number`);
  assert.ok(Number.isFinite(track.fileSize), `${contextLabel}: fileSize must be finite`);

  if (track.isExternal) {
    assert.equal(typeof track.externalId, 'string', `${contextLabel}: externalId must be string`);
    assert.equal(typeof track.provider, 'string', `${contextLabel}: provider must be string`);
    assert.equal(typeof track.isPreview, 'boolean', `${contextLabel}: isPreview must be boolean`);
    assert.equal(typeof track.canImport, 'boolean', `${contextLabel}: canImport must be boolean`);
    assert.equal(typeof track.inLibrary, 'boolean', `${contextLabel}: inLibrary must be boolean`);
    assert.equal(typeof track.explicit, 'boolean', `${contextLabel}: explicit must be boolean`);
    assert.notEqual(track.bitrateKbps, undefined, `${contextLabel}: bitrateKbps must be defined`);
    assert.notEqual(track.sampleRate, undefined, `${contextLabel}: sampleRate must be defined`);
  } else {
    assert.equal(typeof track.bitrateKbps, 'number', `${contextLabel}: local bitrateKbps must be number`);
    assert.ok(Number.isFinite(track.bitrateKbps), `${contextLabel}: local bitrateKbps must be finite`);
    assert.equal(typeof track.sampleRate, 'number', `${contextLabel}: local sampleRate must be number`);
    assert.ok(Number.isFinite(track.sampleRate), `${contextLabel}: local sampleRate must be finite`);
  }
}

function assertStrictArtistDto(artist, contextLabel) {
  assert.ok(artist && typeof artist === 'object', `${contextLabel}: artist must be object`);
  assert.equal(typeof artist.id, 'string', `${contextLabel}: artist.id must be string`);
  assert.ok(artist.id.length > 0, `${contextLabel}: artist.id must be non-empty`);
  assert.equal(typeof artist.name, 'string', `${contextLabel}: artist.name must be string`);
  assert.ok(artist.name.length > 0, `${contextLabel}: artist.name must be non-empty`);
  assert.equal(typeof artist.updatedAt, 'string', `${contextLabel}: artist.updatedAt must be string`);
  assert.equal(typeof artist.trackCount, 'number', `${contextLabel}: trackCount must be number`);
  assert.ok(Number.isFinite(artist.trackCount), `${contextLabel}: trackCount must be finite`);
  assert.equal(typeof artist.albumCount, 'number', `${contextLabel}: albumCount must be number`);
  assert.ok(Number.isFinite(artist.albumCount), `${contextLabel}: albumCount must be finite`);
}

function assertStrictExternalArtistDto(artist, contextLabel) {
  assert.ok(artist && typeof artist === 'object', `${contextLabel}: external artist must be object`);
  assert.equal(typeof artist.externalId, 'string', `${contextLabel}: externalId must be string`);
  assert.equal(typeof artist.provider, 'string', `${contextLabel}: provider must be string`);
  assert.equal(typeof artist.name, 'string', `${contextLabel}: name must be string`);
  assert.equal(typeof artist.inLibrary, 'boolean', `${contextLabel}: inLibrary must be boolean`);
}

function loadTrackArtistMap(db) {
  const rows = db
    .prepare('SELECT track_id, artist_id FROM track_artists')
    .all();
  const map = new Map();
  for (const r of rows) {
    let set = map.get(r.track_id);
    if (!set) {
      set = new Set();
      map.set(r.track_id, set);
    }
    set.add(r.artist_id);
  }
  return map;
}

function assertMaxConsecutiveArtists(tracks, trackArtistMap, maxConsecutive, label) {
  const getArtists = (t) => trackArtistMap.get(t.id) ?? new Set([t.artistId]);
  const sharesAny = (a, b) => {
    for (const id of a) {
      if (b.has(id)) return true;
    }
    return false;
  };
  let streak = 1;
  for (let i = 1; i < tracks.length; i++) {
    const prev = getArtists(tracks[i - 1]);
    const curr = getArtists(tracks[i]);
    if (sharesAny(prev, curr)) {
      streak++;
    } else {
      streak = 1;
    }
    assert.ok(
      streak <= maxConsecutive,
      `${label}: consecutive artist streak ${streak} exceeded limit ${maxConsecutive} at index ${i} (${tracks[i - 1].artistName} -> ${tracks[i].artistName})`
    );
  }
}

function collectHomeTrackIds(homeJson) {
  const ids = new Set();
  for (const t of homeJson.quickPicks ?? []) ids.add(t.id);
  for (const t of homeJson.recommendedTracks ?? []) ids.add(t.id);
  for (const m of homeJson.madeForYou ?? []) {
    for (const t of m.tracks ?? []) ids.add(t.id);
  }
  if (homeJson.becauseYouListenedTo) {
    for (const t of homeJson.becauseYouListenedTo.tracks ?? []) ids.add(t.id);
  }
  for (const shelf of homeJson.becauseYouListenedToShelves ?? []) {
    for (const t of shelf.tracks ?? []) ids.add(t.id);
  }
  for (const shelf of homeJson.shelves ?? []) {
    for (const t of shelf.tracks ?? []) ids.add(t.id);
  }
  return ids;
}

describe('1. Strict Windows + Android Backward-Compatibility DTO Contracts', () => {
  let env;
  let member;
  let artistA;
  let artistB;
  let isolatedArtist;
  let flacTrackId;
  let mp3TrackIds = [];

  before(async () => {
    env = await createTestHarness();
    member = await env.createUser('dto-member', 'member');

    artistA = env.seedArtist({ name: 'Daft Punk', genre: 'Electronic' });
    artistB = env.seedArtist({ name: 'Justice', genre: 'Electronic' });
    isolatedArtist = env.seedArtist({ name: 'Solo Hermit', genre: 'Ambient' });

    const albA = env.seedAlbum({ title: 'Discovery', albumArtist: 'Daft Punk', year: 2001, coverHash: 'cov-a' });
    const albB = env.seedAlbum({ title: 'Cross', albumArtist: 'Justice', year: 2007, coverHash: 'cov-b' });
    const albIso = env.seedAlbum({ title: 'Island', albumArtist: 'Solo Hermit', year: 2020 });

    flacTrackId = env.seedTrack({
      relPath: 'daft/digital-love.flac',
      title: 'Digital Love',
      artistId: artistA,
      artistName: 'Daft Punk',
      albumId: albA,
      albumTitle: 'Discovery',
      genre: 'Electronic; French House',
      genresJson: ['Electronic', 'French House'],
      durationSec: 298,
      bitrateKbps: 980,
      sampleRate: 44100,
      mimeType: 'audio/flac',
      fileSize: 32_000_000,
      coverHash: 'cov-a',
      audioFeatures: { energy: 0.78, chill: 0.25, bpm: 124, tempoBucket: 'upbeat', moodTags: ['upbeat'] },
    });

    for (let i = 0; i < 6; i++) {
      const isCollab = i === 0;
      const tid = env.seedTrack({
        relPath: `tracks/track-${i}.mp3`,
        title: `Synth Track ${i + 1}`,
        artistId: i % 2 === 0 ? artistA : artistB,
        artistName: isCollab ? 'Daft Punk feat. Justice' : i % 2 === 0 ? 'Daft Punk' : 'Justice',
        extraArtistIds: isCollab ? [artistB] : [],
        albumId: i % 2 === 0 ? albA : albB,
        albumTitle: i % 2 === 0 ? 'Discovery' : 'Cross',
        genre: 'Electronic',
        durationSec: 210 + i * 5,
        bitrateKbps: 320,
        sampleRate: 44100,
        mimeType: 'audio/mpeg',
        fileSize: 5_000_000 + i * 1000,
        coverHash: i % 2 === 0 ? 'cov-a' : 'cov-b',
        audioFeatures: { energy: 0.65 + (i % 3) * 0.08, chill: 0.3, bpm: 120 + i, tempoBucket: 'upbeat' },
      });
      mp3TrackIds.push(tid);
    }

    env.seedTrack({
      relPath: 'iso/drift.mp3',
      title: 'Drift Alone',
      artistId: isolatedArtist,
      artistName: 'Solo Hermit',
      albumId: albIso,
      albumTitle: 'Island',
      genre: 'Ambient',
      durationSec: 240,
      bitrateKbps: 320,
      sampleRate: 44100,
    });

    env.insertPlay({ userId: member.id, trackId: flacTrackId, listenedSec: 290, completed: 1, playedAt: isoDaysAgo(2) });
    env.insertPlay({ userId: member.id, trackId: mp3TrackIds[0], listenedSec: 200, completed: 1, playedAt: isoDaysAgo(1) });
    env.db.prepare('INSERT INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)').run(
      member.id,
      flacTrackId,
      isoDaysAgo(2)
    );
    env.materializer.rebuildAllSync();
  });

  after(async () => {
    await env.cleanup();
  });

  it('enforces all 7 legacy home keys, hydrated mixes, and strict non-null primitives across /home, /radio, /similar-artists, /mixes', async () => {
    const mockDeezer = async (urlStr) => {
      if (urlStr.includes('api.deezer.com/search/artist')) {
        return new Response(JSON.stringify({ data: [{ id: 27, name: 'Daft Punk' }] }), { status: 200 });
      }
      if (urlStr.includes('api.deezer.com/artist/27/related')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 500, name: 'Kavinsky', picture_xl: 'https://e-cdns-images.dzcdn.net/kav.jpg' }],
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('api.deezer.com/artist/27/top') || urlStr.includes('api.deezer.com/artist/500/top')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 900101,
                title: 'Nightcall',
                duration: 258,
                explicit_lyrics: false,
                artist: { name: 'Kavinsky' },
                album: { title: 'OutRun', cover_big: 'https://e-cdns-images.dzcdn.net/outrun.jpg' },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('api.deezer.com/chart/0/tracks')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 900102,
                title: 'Midnight City',
                duration: 243,
                explicit_lyrics: false,
                artist: { name: 'M83' },
                album: { title: 'Hurry Up', cover_big: 'https://e-cdns-images.dzcdn.net/m83.jpg' },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };

    await env.withMockFetch(mockDeezer, async () => {
      const home = await env.req('GET', '/api/v1/recommendations/home?includeExternal=true&refresh=true', {
        token: member.accessToken,
      });
      assert.equal(home.status, 200);
      const h = home.json;

      // All 7 legacy top-level keys present & arrays non-null
      assert.ok(Array.isArray(h.quickPicks) && h.quickPicks.length > 0);
      assert.ok(Array.isArray(h.recentlyPlayed) && h.recentlyPlayed.length > 0);
      assert.ok(Array.isArray(h.madeForYou) && h.madeForYou.length > 0);
      assert.ok(Array.isArray(h.recommendedTracks) && h.recommendedTracks.length > 0);
      assert.ok(Array.isArray(h.topArtists) && h.topArtists.length > 0);
      assert.ok(Array.isArray(h.discoverOnline) && h.discoverOnline.length > 0);
      assert.ok(h.becauseYouListenedTo === null || typeof h.becauseYouListenedTo === 'object');
      assert.ok(h.becauseYouListenedTo !== null, 'Expected becauseYouListenedTo for active listener');

      // Validate FLAC isLossless preservation (rel_path included in SQL queries)
      const flacInRecent = h.recentlyPlayed.find((t) => t.id === flacTrackId);
      assert.ok(flacInRecent, 'Expected FLAC track in recentlyPlayed');
      assert.equal(flacInRecent.isLossless, true);

      // Strict track/artist DTO assertions on /home
      for (const t of h.quickPicks) assertStrictTrackDto(t, 'home.quickPicks');
      for (const t of h.recentlyPlayed) assertStrictTrackDto(t, 'home.recentlyPlayed');
      for (const t of h.recommendedTracks) assertStrictTrackDto(t, 'home.recommendedTracks');
      for (const t of h.discoverOnline) assertStrictTrackDto(t, 'home.discoverOnline');
      for (const a of h.topArtists) assertStrictArtistDto(a, 'home.topArtists');

      if (h.becauseYouListenedTo.seedArtist) {
        assertStrictArtistDto(h.becauseYouListenedTo.seedArtist, 'home.byl.seedArtist');
      }
      if (h.becauseYouListenedTo.seedTrack) {
        assertStrictTrackDto(h.becauseYouListenedTo.seedTrack, 'home.byl.seedTrack');
      }
      for (const t of h.becauseYouListenedTo.tracks) assertStrictTrackDto(t, 'home.byl.tracks');

      // Every madeForYou card must include non-null id, title, subtitle, kind, trackIds[], and full hydrated tracks[]
      for (const card of h.madeForYou) {
        assert.equal(typeof card.id, 'string');
        assert.ok(card.id.length > 0);
        assert.equal(typeof card.title, 'string');
        assert.ok(card.title.length > 0);
        assert.equal(typeof card.subtitle, 'string');
        assert.equal(typeof card.kind, 'string');
        assert.ok(card.kind.length > 0);
        assert.ok(Array.isArray(card.trackIds) && card.trackIds.length > 0);
        assert.ok(Array.isArray(card.tracks) && card.tracks.length === card.trackIds.length);
        assert.deepEqual(
          card.tracks.map((t) => t.id),
          card.trackIds
        );
        for (const t of card.tracks) assertStrictTrackDto(t, `home.madeForYou[${card.id}]`);
      }

      // /mixes/:mixId strict DTO check
      const firstMixId = h.madeForYou[0].id;
      const mixRes = await env.req('GET', `/api/v1/recommendations/mixes/${encodeURIComponent(firstMixId)}`, {
        token: member.accessToken,
      });
      assert.equal(mixRes.status, 200);
      assert.equal(mixRes.json.id, firstMixId);
      assert.ok(Array.isArray(mixRes.json.tracks) && mixRes.json.tracks.length > 0);
      assert.ok(Array.isArray(mixRes.json.seedArtists));
      for (const t of mixRes.json.tracks) assertStrictTrackDto(t, 'mixDetail.tracks');
      for (const a of mixRes.json.seedArtists) assertStrictArtistDto(a, 'mixDetail.seedArtists');

      // /radio strict DTO check (both seeded and unseeded)
      const unseededRadio = await env.req('GET', '/api/v1/recommendations/radio?includeExternal=false', {
        token: member.accessToken,
      });
      assert.equal(unseededRadio.status, 200);
      assert.ok(unseededRadio.json.seed && typeof unseededRadio.json.seed === 'object');
      assert.equal(unseededRadio.json.seed.type, 'none');
      assert.equal(typeof unseededRadio.json.seed.title, 'string');
      assert.ok(Array.isArray(unseededRadio.json.tracks));
      for (const t of unseededRadio.json.tracks) assertStrictTrackDto(t, 'radio.unseeded');

      const seededRadio = await env.req(
        'GET',
        `/api/v1/recommendations/radio?trackId=${flacTrackId}&includeExternal=true&limit=10`,
        { token: member.accessToken }
      );
      assert.equal(seededRadio.status, 200);
      assert.equal(seededRadio.json.seed.type, 'track');
      assert.equal(seededRadio.json.seed.id, flacTrackId);
      assert.equal(typeof seededRadio.json.seed.title, 'string');
      assert.ok(Array.isArray(seededRadio.json.tracks) && seededRadio.json.tracks.length > 0);
      for (const t of seededRadio.json.tracks) assertStrictTrackDto(t, 'radio.seeded');

      // /similar-artists/:artistId strict DTO check (connected + isolated)
      const simConnected = await env.req(
        'GET',
        `/api/v1/recommendations/similar-artists/${artistA}?includeExternal=true`,
        { token: member.accessToken }
      );
      assert.equal(simConnected.status, 200);
      assert.ok(Array.isArray(simConnected.json.local) && simConnected.json.local.length > 0);
      assert.ok(Array.isArray(simConnected.json.external) && simConnected.json.external.length > 0);
      for (const a of simConnected.json.local) assertStrictArtistDto(a, 'similarArtists.local');
      for (const ea of simConnected.json.external) assertStrictExternalArtistDto(ea, 'similarArtists.external');

      const simIsolated = await env.req(
        'GET',
        `/api/v1/recommendations/similar-artists/${isolatedArtist}?includeExternal=false`,
        { token: member.accessToken }
      );
      assert.equal(simIsolated.status, 200);
      assert.ok(Array.isArray(simIsolated.json.local), 'local must be non-null array');
      assert.ok(Array.isArray(simIsolated.json.external), 'external must be non-null array');
    });
  });

  it('accepts legacy and v2 payloads (including unlinked external plays -> 204) on BOTH /me/plays and /user/play-events', async () => {
    const t1 = mp3TrackIds[1];
    const t2 = mp3TrackIds[2];

    // Legacy Android payload on /me/plays
    const legAndroid = await env.req('POST', '/api/v1/me/plays', {
      token: member.accessToken,
      body: { trackId: t1, listenedSec: 185, completed: true, sourceContext: 'quick_picks' },
    });
    assert.equal(legAndroid.status, 201);
    assert.equal(legAndroid.json.completed, true);

    // Legacy Windows payload on /user/play-events
    const legWindows = await env.req('POST', '/api/v1/user/play-events', {
      token: member.accessToken,
      body: { trackId: t2, durationPlayedSec: 195, completed: true, sourceContext: 'recommended' },
    });
    assert.equal(legWindows.status, 201);
    assert.equal(legWindows.json.completed, true);

    // New v2 payload on /me/plays
    const v2Me = await env.req('POST', '/api/v1/me/plays', {
      token: member.accessToken,
      body: {
        trackId: t1,
        playedMs: 85_000,
        sessionId: 'sess-me-01',
        localHour: 22,
        sourceContext: 'mix:daily-mix-1',
      },
    });
    assert.equal(v2Me.status, 201);
    assert.equal(v2Me.json.playedMs, 85_000);
    assert.equal(v2Me.json.isFastSkip, false);

    // New v2 payload on /user/play-events
    const v2Alias = await env.req('POST', '/api/v1/user/play-events', {
      token: member.accessToken,
      body: {
        trackId: t2,
        playedMs: 92_500,
        sessionId: 'sess-alias-02',
        localHour: 9,
        sourceContext: 'autoplay',
      },
    });
    assert.equal(v2Alias.status, 201);
    assert.equal(v2Alias.json.playedMs, 92_500);

    const row1 = env.db.prepare('SELECT played_ms, session_id, local_hour, is_fast_skip FROM play_events WHERE id = ?').get(v2Me.json.id);
    assert.equal(row1.played_ms, 85_000);
    assert.equal(row1.session_id, 'sess-me-01');
    assert.equal(row1.local_hour, 22);
    assert.equal(row1.is_fast_skip, 0);

    const row2 = env.db.prepare('SELECT played_ms, session_id, local_hour FROM play_events WHERE id = ?').get(v2Alias.json.id);
    assert.equal(row2.played_ms, 92_500);
    assert.equal(row2.session_id, 'sess-alias-02');
    assert.equal(row2.local_hour, 9);

    // Unlinked external track on /me/plays (ext:deezer:...) -> 204 + external_play_events
    const extMe = await env.req('POST', '/api/v1/me/plays', {
      token: member.accessToken,
      body: {
        trackId: 'ext:deezer:777001',
        playedMs: 42_000,
        artistName: 'Kavinsky',
        trackTitle: 'Nightcall',
        genre: 'Synthwave',
        completed: true,
        sourceContext: 'discover_online',
      },
    });
    assert.equal(extMe.status, 204);

    // Unlinked external track on /user/play-events (ext:deezer:... AND provider + externalId) -> 204 + external_play_events
    const extAliasUri = await env.req('POST', '/api/v1/user/play-events', {
      token: member.accessToken,
      body: {
        trackId: 'ext:deezer:777002',
        durationPlayedSec: 165,
        artistName: 'M83',
        trackTitle: 'Midnight City',
        genre: 'Electronic',
        completed: true,
        sourceContext: 'radio',
      },
    });
    assert.equal(extAliasUri.status, 204);

    const extAliasExplicit = await env.req('POST', '/api/v1/user/play-events', {
      token: member.accessToken,
      body: {
        provider: 'itunes',
        externalId: '888003',
        playedMs: 120_000,
        artistName: 'Tycho',
        trackTitle: 'Awake',
        genre: 'Ambient',
        completed: true,
        sourceContext: 'discover_online',
      },
    });
    assert.equal(extAliasExplicit.status, 204);

    const extRows = env.db
      .prepare('SELECT provider, external_id, artist_name, track_title, genre, completed FROM external_play_events WHERE user_id = ? ORDER BY id ASC')
      .all(member.id);
    assert.equal(extRows.length, 3);
    assert.equal(extRows[0].provider, 'deezer');
    assert.equal(extRows[0].external_id, '777001');
    assert.equal(extRows[0].artist_name, 'Kavinsky');
    assert.equal(extRows[0].genre, 'Synthwave');
    assert.equal(extRows[0].completed, 1);
    assert.equal(extRows[1].external_id, '777002');
    assert.equal(extRows[1].artist_name, 'M83');
    assert.equal(extRows[2].provider, 'itunes');
    assert.equal(extRows[2].external_id, '888003');
    assert.equal(extRows[2].artist_name, 'Tycho');
  });
});

describe('2. Core Engine Algorithm Quality & Regression Tests', () => {
  it('handles cold-start users via community popularity and recent additions (not UUID sort)', async () => {
    const env = await createTestHarness();
    try {
      const coldUser = await env.createUser('cold-user', 'member');
      const u1 = await env.createUser('comm-1', 'member');
      const u2 = await env.createUser('comm-2', 'member');
      const u3 = await env.createUser('comm-3', 'member');

      const oldTracks = [];
      const popularTracks = [];
      const freshTracks = [];

      // Old unplayed tracks with lexicographically SMALLEST UUIDs ('0000-...')
      for (let i = 0; i < 12; i++) {
        const aid = env.seedArtist({ name: `Old Artist ${i}`, genre: 'Classical' });
        const alb = env.seedAlbum({ title: `Old Album ${i}`, albumArtist: `Old Artist ${i}`, year: 1995 });
        oldTracks.push(
          env.seedTrack({
            id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
            title: `Dormant Track ${i}`,
            artistId: aid,
            artistName: `Old Artist ${i}`,
            albumId: alb,
            albumTitle: `Old Album ${i}`,
            genre: 'Classical',
            createdAt: isoDaysAgo(200),
            updatedAt: isoDaysAgo(200),
          })
        );
      }

      // Community-popular tracks with lexicographically LARGEST UUIDs ('ffff-...')
      for (let i = 0; i < 5; i++) {
        const aid = env.seedArtist({ name: `Hit Artist ${i}`, genre: 'Indie Pop' });
        const alb = env.seedAlbum({ title: `Hit Album ${i}`, albumArtist: `Hit Artist ${i}`, year: 2024 });
        const tid = env.seedTrack({
          id: `ffffffff-ffff-4000-8000-${String(i).padStart(12, '0')}`,
          title: `Community Anthem ${i}`,
          artistId: aid,
          artistName: `Hit Artist ${i}`,
          albumId: alb,
          albumTitle: `Hit Album ${i}`,
          genre: 'Indie Pop',
          createdAt: isoDaysAgo(40),
        });
        popularTracks.push(tid);
        for (const u of [u1, u2, u3]) {
          env.insertPlay({ userId: u.id, trackId: tid, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(1 + i * 0.2) });
          env.insertPlay({ userId: u.id, trackId: tid, listenedSec: 198, completed: 1, playedAt: isoDaysAgo(0.5) });
          env.db.prepare('INSERT INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)').run(u.id, tid, isoDaysAgo(1));
        }
      }

      // Freshly added tracks ('eeee-...')
      for (let i = 0; i < 4; i++) {
        const aid = env.seedArtist({ name: `Fresh Artist ${i}`, genre: 'Synthpop' });
        const alb = env.seedAlbum({ title: `Fresh Album ${i}`, albumArtist: `Fresh Artist ${i}`, year: 2025 });
        freshTracks.push(
          env.seedTrack({
            id: `eeeeeeee-eeee-4000-8000-${String(i).padStart(12, '0')}`,
            title: `Brand New Arrival ${i}`,
            artistId: aid,
            artistName: `Fresh Artist ${i}`,
            albumId: alb,
            albumTitle: `Fresh Album ${i}`,
            genre: 'Synthpop',
            createdAt: isoDaysAgo(0.5),
          })
        );
      }

      env.materializer.rebuildAllSync();

      const home1 = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false&refresh=true', {
        token: coldUser.accessToken,
      });
      assert.equal(home1.status, 200);
      assert.equal(home1.json.meta.coldStart, true);

      const topQuickIds = home1.json.quickPicks.slice(0, 5).map((t) => t.id);
      const popSet = new Set(popularTracks);
      const freshSet = new Set(freshTracks);
      const popHitsInTop5 = topQuickIds.filter((id) => popSet.has(id)).length;
      assert.ok(
        popHitsInTop5 >= 3,
        `Expected >= 3 community-popular tracks in cold-start top 5 quickPicks, got ${popHitsInTop5} (${topQuickIds.join(', ')})`
      );
      assert.ok(
        home1.json.recommendedTracks.some((t) => freshSet.has(t.id)),
        'Expected freshly added tracks in cold-start recommendations'
      );
      assert.ok(
        !topQuickIds.every((id) => id.startsWith('00000000')),
        'Cold-start must NOT degenerate to UUID-sorted dormant tracks'
      );

      // Deterministic repeatability on same day
      const home2 = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false&refresh=true', {
        token: coldUser.accessToken,
      });
      assert.deepEqual(
        home2.json.quickPicks.map((t) => t.id),
        home1.json.quickPicks.map((t) => t.id)
      );
    } finally {
      await env.cleanup();
    }
  });

  it('builds multi-user Item-Item CF edges from co-plays, likes, and playlists to recommend unseen cross-genre tracks', async () => {
    const env = await createTestHarness();
    try {
      const admin = await env.createUser('cf-admin', 'admin');
      const targetUser = await env.createUser('cf-target', 'member');
      const peers = [
        await env.createUser('cf-peer-1', 'member'),
        await env.createUser('cf-peer-2', 'member'),
        await env.createUser('cf-peer-3', 'member'),
      ];

      const makeIsolatedTrack = (name, genre) => {
        const aid = env.seedArtist({ name: `${name} Artist`, genre });
        const alb = env.seedAlbum({ title: `${name} Album`, albumArtist: `${name} Artist` });
        return env.seedTrack({
          title: name,
          artistId: aid,
          artistName: `${name} Artist`,
          albumId: alb,
          albumTitle: `${name} Album`,
          genre,
          createdAt: isoDaysAgo(60),
        });
      };

      const seedTrackA = makeIsolatedTrack('Seed Alpha', 'Rock');
      const seedTrackB = makeIsolatedTrack('Seed Beta', 'Blues');
      // Deliberately distinct genres & artists so ONLY CF links them to seedTrackA/seedTrackB
      const cfCoplayTrack = makeIsolatedTrack('Unseen Coplay Gem', 'Bossa Nova');
      const cfLikeTrack = makeIsolatedTrack('Unseen Liked Gem', 'Afrobeat');
      const cfPlaylistTrack = makeIsolatedTrack('Unseen Playlist Gem', 'Dub Techno');

      // Filler unrelated catalog
      for (let i = 0; i < 15; i++) {
        makeIsolatedTrack(`Unrelated Filler ${i}`, `MiscGenre${i}`);
      }

      const nowIso = new Date().toISOString();
      for (let idx = 0; idx < peers.length; idx++) {
        const peer = peers[idx];
        // Signal A: session co-play within 4 minutes
        env.insertPlay({
          userId: peer.id,
          trackId: seedTrackA,
          listenedSec: 195,
          completed: 1,
          playedAt: isoDaysAgo(3, -10 * 60_000 * idx),
        });
        env.insertPlay({
          userId: peer.id,
          trackId: cfCoplayTrack,
          listenedSec: 195,
          completed: 1,
          playedAt: isoDaysAgo(3, -10 * 60_000 * idx + 4 * 60_000),
        });

        // Signal B: shared likes
        env.db.prepare('INSERT INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)').run(peer.id, seedTrackA, isoDaysAgo(5));
        env.db.prepare('INSERT INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)').run(peer.id, cfLikeTrack, isoDaysAgo(5));

        // Signal C: shared playlists
        const plId = crypto.randomUUID();
        env.db.prepare('INSERT INTO playlists (id, user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
          plId,
          peer.id,
          `Peer Mix ${idx}`,
          '',
          nowIso,
          nowIso
        );
        env.db.prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, 0, ?)').run(plId, seedTrackB, nowIso);
        env.db.prepare('INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, 1, ?)').run(plId, cfPlaylistTrack, nowIso);
      }

      // Target user interacts ONLY with seedTrackA and seedTrackB (never the 3 unseen tracks)
      env.insertPlay({ userId: targetUser.id, trackId: seedTrackA, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(4) });
      env.insertPlay({ userId: targetUser.id, trackId: seedTrackA, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(2) });
      env.insertPlay({ userId: targetUser.id, trackId: seedTrackB, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(2) });
      env.db.prepare('INSERT INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)').run(targetUser.id, seedTrackA, isoDaysAgo(4));
      env.db.prepare('INSERT INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)').run(targetUser.id, seedTrackB, isoDaysAgo(4));

      env.materializer.rebuildAllSync();

      // Verify item_similarity edges exist for all 3 signals
      const coplayEdge = env.db
        .prepare('SELECT score, coplay_score FROM item_similarity WHERE track_id = ? AND neighbor_track_id = ?')
        .get(seedTrackA, cfCoplayTrack);
      assert.ok(coplayEdge && coplayEdge.coplay_score > 0 && coplayEdge.score > 0, 'Expected co-play CF edge');

      const likeEdge = env.db
        .prepare('SELECT score, like_score FROM item_similarity WHERE track_id = ? AND neighbor_track_id = ?')
        .get(seedTrackA, cfLikeTrack);
      assert.ok(likeEdge && likeEdge.like_score > 0 && likeEdge.score > 0, 'Expected like CF edge');

      const plEdge = env.db
        .prepare('SELECT score, playlist_score FROM item_similarity WHERE track_id = ? AND neighbor_track_id = ?')
        .get(seedTrackB, cfPlaylistTrack);
      assert.ok(plEdge && plEdge.playlist_score > 0 && plEdge.score > 0, 'Expected playlist CF edge');

      const home = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: targetUser.accessToken,
      });
      assert.equal(home.status, 200);
      const recIds = new Set(home.json.recommendedTracks.map((t) => t.id));
      assert.ok(recIds.has(cfCoplayTrack), 'Expected unseen co-play track in recommendedTracks');
      assert.ok(recIds.has(cfLikeTrack), 'Expected unseen liked-CF track in recommendedTracks');
      assert.ok(recIds.has(cfPlaylistTrack), 'Expected unseen playlist-CF track in recommendedTracks');

      // Inspect score breakdowns to verify cfScore > 0
      const inspect = await env.req('POST', '/api/v1/admin/recommendations/inspect', {
        token: admin.accessToken,
        body: { userId: targetUser.id, mode: 'home', limit: 25 },
      });
      assert.equal(inspect.status, 200);
      for (const cfId of [cfCoplayTrack, cfLikeTrack, cfPlaylistTrack]) {
        const entry = inspect.json.items.find((x) => x.track.id === cfId);
        assert.ok(entry, `Expected ${cfId} in inspector output`);
        assert.ok(entry.breakdown.cfScore > 0, `Expected cfScore > 0 for ${cfId}, got ${entry.breakdown.cfScore}`);
      }
    } finally {
      await env.cleanup();
    }
  });

  it('enforces anti-monoculture and collab-aware MMR diversity across quickPicks, recommendedTracks, and daily mixes', async () => {
    const env = await createTestHarness();
    try {
      const heavyUser = await env.createUser('heavy-listener', 'member');
      const dominantArtist = env.seedArtist({ name: 'Dominant Star', genre: 'Electronic' });
      const domAlbum = env.seedAlbum({ title: 'Domination', albumArtist: 'Dominant Star' });

      const otherArtists = [];
      for (let i = 0; i < 10; i++) {
        otherArtists.push(env.seedArtist({ name: `Diverse Act ${i + 1}`, genre: 'Electronic' }));
      }

      // 6 solo tracks + 4 collab tracks featuring Dominant Star (some as primary, some as featured!)
      const domTracks = [];
      for (let i = 0; i < 6; i++) {
        domTracks.push(
          env.seedTrack({
            title: `Dom Solo ${i + 1}`,
            artistId: dominantArtist,
            artistName: 'Dominant Star',
            albumId: domAlbum,
            albumTitle: 'Domination',
            genre: 'Electronic',
            audioFeatures: { energy: 0.72, chill: 0.25, bpm: 126, tempoBucket: 'upbeat' },
          })
        );
      }
      for (let i = 0; i < 4; i++) {
        const featAlbum = env.seedAlbum({ title: `Collab EP ${i}`, albumArtist: `Diverse Act ${i + 1}` });
        domTracks.push(
          env.seedTrack({
            title: `Collab Cut ${i + 1}`,
            artistId: otherArtists[i],
            artistName: `Diverse Act ${i + 1} feat. Dominant Star`,
            extraArtistIds: [dominantArtist],
            albumId: featAlbum,
            albumTitle: `Collab EP ${i}`,
            genre: 'Electronic',
            audioFeatures: { energy: 0.70, chill: 0.28, bpm: 124, tempoBucket: 'upbeat' },
          })
        );
      }

      // Diverse non-dominant tracks in same genre
      for (let i = 0; i < otherArtists.length; i++) {
        const alb = env.seedAlbum({ title: `Diverse LP ${i + 1}`, albumArtist: `Diverse Act ${i + 1}` });
        for (let k = 0; k < 3; k++) {
          env.seedTrack({
            title: `Diverse Track ${i + 1}-${k + 1}`,
            artistId: otherArtists[i],
            artistName: `Diverse Act ${i + 1}`,
            albumId: alb,
            albumTitle: `Diverse LP ${i + 1}`,
            genre: 'Electronic',
            audioFeatures: { energy: 0.65 + (k * 0.05), chill: 0.3, bpm: 122 + k * 2, tempoBucket: 'upbeat' },
          });
        }
      }

      // 50 completed plays exclusively on Dominant Star tracks (aged 2..20 days so not all in 6h cooldown)
      for (let p = 0; p < 50; p++) {
        env.insertPlay({
          userId: heavyUser.id,
          trackId: domTracks[p % domTracks.length],
          listenedSec: 195,
          completed: 1,
          playedAt: isoDaysAgo(2 + (p % 18)),
        });
      }

      env.materializer.rebuildAllSync();

      const home = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: heavyUser.accessToken,
      });
      assert.equal(home.status, 200);

      const trackArtistMap = loadTrackArtistMap(env.db);

      // quickPicks: maxConsecutiveArtist === 1 across ALL track_artists, anti-monoculture
      assert.ok(home.json.quickPicks.length >= 6);
      assertMaxConsecutiveArtists(home.json.quickPicks, trackArtistMap, 1, 'quickPicks');
      const qpUniqueArtists = new Set(home.json.quickPicks.map((t) => t.artistId));
      assert.ok(qpUniqueArtists.size >= 5, `Expected >= 5 distinct artists in quickPicks, got ${qpUniqueArtists.size}`);

      // recommendedTracks: maxConsecutiveArtist <= 2 across ALL track_artists, Dominant Star capped
      assert.ok(home.json.recommendedTracks.length >= 12);
      assertMaxConsecutiveArtists(home.json.recommendedTracks, trackArtistMap, 2, 'recommendedTracks');
      const domCountInRec = home.json.recommendedTracks.filter((t) =>
        (trackArtistMap.get(t.id) ?? new Set([t.artistId])).has(dominantArtist)
      ).length;
      assert.ok(
        domCountInRec <= 4,
        `Anti-monoculture failed: Dominant Star appeared ${domCountInRec} times in recommendedTracks`
      );

      // Daily Mix 1..N: maxConsecutiveArtist <= 2 across ALL track_artists (including collabs)
      const dailyMixes = home.json.madeForYou.filter((m) => m.id.startsWith('daily-mix-'));
      assert.ok(dailyMixes.length >= 1);
      for (const dm of dailyMixes) {
        assertMaxConsecutiveArtists(dm.tracks, trackArtistMap, 2, dm.id);
      }
    } finally {
      await env.cleanup();
    }
  });

  it('separates fast skips from /me/stats playCount, penalizes fast-skipped tracks, and applies anti-repetition cooldown', async () => {
    const env = await createTestHarness();
    try {
      const admin = await env.createUser('skip-admin', 'admin');
      const user = await env.createUser('skip-user', 'member');

      const artist = env.seedArtist({ name: 'Pulse Band', genre: 'Rock' });
      const olderArtist = env.seedArtist({ name: 'Veteran Band', genre: 'Rock' });
      const album = env.seedAlbum({ title: 'Signals', albumArtist: 'Pulse Band' });
      const olderAlbum = env.seedAlbum({ title: 'Legacy', albumArtist: 'Veteran Band' });

      const goodTrack = env.seedTrack({ title: 'Completed Classic', artistId: artist, artistName: 'Pulse Band', albumId: album, albumTitle: 'Signals', genre: 'Rock', durationSec: 200 });
      const fastSkippedTrack = env.seedTrack({ title: 'Instant Skip Track', artistId: artist, artistName: 'Pulse Band', albumId: album, albumTitle: 'Signals', genre: 'Rock', durationSec: 200 });
      const justPlayedTrack = env.seedTrack({ title: 'Just Played Now', artistId: artist, artistName: 'Pulse Band', albumId: album, albumTitle: 'Signals', genre: 'Rock', durationSec: 200 });
      const sameArtistOlderTrack = env.seedTrack({ title: 'Same Artist 3 Days Ago', artistId: artist, artistName: 'Pulse Band', albumId: album, albumTitle: 'Signals', genre: 'Rock', durationSec: 200 });
      const diffArtistOlderTrack = env.seedTrack({ title: 'Different Artist 3 Days Ago', artistId: olderArtist, artistName: 'Veteran Band', albumId: olderAlbum, albumTitle: 'Legacy', genre: 'Rock', durationSec: 200 });

      for (let i = 0; i < 6; i++) {
        const otherA = env.seedArtist({ name: `Alt Rock ${i}`, genre: 'Rock' });
        const otherAlb = env.seedAlbum({ title: `Alt LP ${i}`, albumArtist: `Alt Rock ${i}` });
        env.seedTrack({ title: `Alt Song ${i}`, artistId: otherA, artistName: `Alt Rock ${i}`, albumId: otherAlb, albumTitle: `Alt LP ${i}`, genre: 'Rock', durationSec: 200 });
      }

      // 1 completed play on goodTrack (via API)
      const pGood = await env.req('POST', '/api/v1/me/plays', {
        token: user.accessToken,
        body: { trackId: goodTrack, listenedSec: 195, completed: true, sourceContext: 'home' },
      });
      assert.equal(pGood.status, 201);
      assert.equal(pGood.json.isFastSkip, false);

      // 3 fast skips (<10s) on fastSkippedTrack via API
      for (let i = 0; i < 3; i++) {
        const pSkip = await env.req('POST', '/api/v1/me/plays', {
          token: user.accessToken,
          body: { trackId: fastSkippedTrack, playedMs: 3000, skipped: true, sourceContext: 'home' },
        });
        assert.equal(pSkip.status, 201);
        assert.equal(pSkip.json.isFastSkip, true);
        assert.equal(pSkip.json.skipped, true);
      }

      const fastSkipRows = env.db
        .prepare('SELECT COUNT(*) AS cnt FROM play_events WHERE user_id = ? AND track_id = ? AND is_fast_skip = 1')
        .get(user.id, fastSkippedTrack);
      assert.equal(fastSkipRows.cnt, 3);

      // /me/stats MUST exclude fast skips from playCount & topTracks
      const stats = await env.req('GET', '/api/v1/me/stats?range=30d', { token: user.accessToken });
      assert.equal(stats.status, 200);
      assert.equal(stats.json.playCount, 1);
      assert.ok(!stats.json.topTracks.some((t) => t.id === fastSkippedTrack));

      // Seed older plays (72h ago, past 6h cooldown) vs just-played (1 min ago, inside cooldown)
      env.insertPlay({ userId: user.id, trackId: sameArtistOlderTrack, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(3) });
      env.insertPlay({ userId: user.id, trackId: diffArtistOlderTrack, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(3) });
      env.insertPlay({ userId: user.id, trackId: justPlayedTrack, listenedSec: 195, completed: 1, playedAt: isoMinutesAgo(1) });
      env.materializer.rebuildAllSync();

      const inspect = await env.req('POST', '/api/v1/admin/recommendations/inspect', {
        token: admin.accessToken,
        body: { userId: user.id, mode: 'home', limit: 25 },
      });
      assert.equal(inspect.status, 200);

      const skippedEntry = inspect.json.items.find((x) => x.track.id === fastSkippedTrack);
      const justEntry = inspect.json.items.find((x) => x.track.id === justPlayedTrack);
      const sameArtistOlderEntry = inspect.json.items.find((x) => x.track.id === sameArtistOlderTrack);
      const diffArtistOlderEntry = inspect.json.items.find((x) => x.track.id === diffArtistOlderTrack);

      assert.ok(diffArtistOlderEntry, 'Expected diffArtistOlderTrack in inspector results');
      assert.equal(diffArtistOlderEntry.breakdown.cooldownPenalty, 0);

      assert.ok(sameArtistOlderEntry, 'Expected sameArtistOlderTrack in inspector results');
      assert.equal(sameArtistOlderEntry.breakdown.cooldownPenalty, 0.12);

      assert.ok(justEntry, 'Expected justPlayedTrack in inspector results');
      assert.ok(justEntry.breakdown.cooldownPenalty >= 0.78, `Expected heavy track cooldown >= 0.78, got ${justEntry.breakdown.cooldownPenalty}`);
      assert.ok(diffArtistOlderEntry.breakdown.total > justEntry.breakdown.total, 'Cooldown-suppressed track must score lower than older favorite');
      assert.ok(sameArtistOlderEntry.breakdown.total > justEntry.breakdown.total, 'Same-artist older track must outscore just-played track');

      if (skippedEntry) {
        assert.ok(skippedEntry.breakdown.skipPenalty >= 0.9, `Expected strong skipPenalty, got ${skippedEntry.breakdown.skipPenalty}`);
        assert.ok(diffArtistOlderEntry.breakdown.total > skippedEntry.breakdown.total);
      }

      const home = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: user.accessToken,
      });
      assert.ok(
        !home.json.recommendedTracks.some((t) => t.id === fastSkippedTrack),
        'Fast-skipped track should be excluded from recommendedTracks'
      );
    } finally {
      await env.cleanup();
    }
  });

  it('enforces negative feedback loop (hide track/artist, dislike, less_like_this, instant cache invalidation, DELETE restore)', async () => {
    const env = await createTestHarness();
    try {
      const admin = await env.createUser('fb-admin', 'admin');
      const user = await env.createUser('fb-user', 'member');

      const artists = [];
      const tracksByArtist = new Map();
      const genres = ['Electronic', 'Electronic', 'Jazz', 'Rock', 'Synthwave', 'Indie'];
      for (let i = 0; i < genres.length; i++) {
        const aid = env.seedArtist({ name: `FB Artist ${i}`, genre: genres[i] });
        const alb = env.seedAlbum({ title: `FB Album ${i}`, albumArtist: `FB Artist ${i}` });
        artists.push(aid);
        const list = [];
        for (let k = 0; k < 3; k++) {
          list.push(
            env.seedTrack({
              title: `FB Song ${i}-${k}`,
              artistId: aid,
              artistName: `FB Artist ${i}`,
              albumId: alb,
              albumTitle: `FB Album ${i}`,
              genre: genres[i],
            })
          );
        }
        tracksByArtist.set(aid, list);
      }

      // Give user activity across first 3 artists
      for (let i = 0; i < 3; i++) {
        const t = tracksByArtist.get(artists[i])[0];
        env.insertPlay({ userId: user.id, trackId: t, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(2 + i) });
        env.db.prepare('INSERT INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)').run(user.id, t, isoDaysAgo(2 + i));
      }
      env.materializer.rebuildAllSync();

      // Warm cache
      const h1 = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', { token: user.accessToken });
      assert.equal(h1.status, 200);
      assert.equal(h1.json.meta.cached, false);
      const hCached = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', { token: user.accessToken });
      assert.equal(hCached.json.meta.cached, true);

      const hiddenTrackId = tracksByArtist.get(artists[0])[1];
      const hiddenArtistId = artists[1];
      const dislikedTrackId = tracksByArtist.get(artists[3])[0];
      const lessTrackId = tracksByArtist.get(artists[3])[1];
      const lessArtistId = artists[4];

      // 1. Hide track -> immediately removes from /home, /radio, /mixes AND invalidates cache
      const fbHideTrack = await env.req('POST', '/api/v1/recommendations/feedback', {
        token: user.accessToken,
        body: { targetType: 'track', targetId: hiddenTrackId, feedback: 'hide', reason: 'Do not play' },
      });
      assert.equal(fbHideTrack.status, 201);
      assert.equal(fbHideTrack.json.item.feedback, 'hide');

      const hAfterHideTrack = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: user.accessToken,
      });
      assert.equal(hAfterHideTrack.json.meta.cached, false, 'Home cache must be invalidated immediately on hide');
      assert.ok(!collectHomeTrackIds(hAfterHideTrack.json).has(hiddenTrackId), 'Hidden track must not appear in /home');

      const rAfterHideTrack = await env.req('GET', '/api/v1/recommendations/radio?includeExternal=false&limit=50', {
        token: user.accessToken,
      });
      assert.ok(!rAfterHideTrack.json.tracks.some((t) => t.id === hiddenTrackId), 'Hidden track must not appear in /radio');

      const mixAfterHide = await env.req('GET', '/api/v1/recommendations/mixes/daily-mix-1', { token: user.accessToken });
      assert.equal(mixAfterHide.status, 200);
      assert.ok(!mixAfterHide.json.tracks.some((t) => t.id === hiddenTrackId), 'Hidden track must not appear in /mixes');

      // 2. Hide artist -> removes ALL tracks of hiddenArtistId across /home, /radio, /mixes
      const fbHideArtist = await env.req('POST', '/api/v1/recommendations/feedback', {
        token: user.accessToken,
        body: { targetType: 'artist', targetId: hiddenArtistId, feedback: 'hide' },
      });
      assert.equal(fbHideArtist.status, 201);

      const hAfterHideArtist = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: user.accessToken,
      });
      assert.equal(hAfterHideArtist.json.meta.cached, false);
      const hiddenArtistTrackSet = new Set(tracksByArtist.get(hiddenArtistId));
      for (const tid of collectHomeTrackIds(hAfterHideArtist.json)) {
        assert.ok(!hiddenArtistTrackSet.has(tid), `Hidden artist track ${tid} leaked into /home`);
      }

      const rAfterHideArtist = await env.req('GET', '/api/v1/recommendations/radio?includeExternal=false&limit=50', {
        token: user.accessToken,
      });
      assert.ok(
        !rAfterHideArtist.json.tracks.some((t) => hiddenArtistTrackSet.has(t.id)),
        'Hidden artist tracks must not appear in /radio'
      );

      // 3. Dislike track + less_like_this track, genre & artist -> demote via feedbackPenalty
      assert.equal(
        (
          await env.req('POST', '/api/v1/recommendations/feedback', {
            token: user.accessToken,
            body: { targetType: 'track', targetId: dislikedTrackId, feedback: 'dislike' },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await env.req('POST', '/api/v1/recommendations/feedback', {
            token: user.accessToken,
            body: { targetType: 'track', targetId: lessTrackId, feedback: 'less_like_this' },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await env.req('POST', '/api/v1/recommendations/feedback', {
            token: user.accessToken,
            body: { targetType: 'genre', targetId: 'Jazz', feedback: 'less_like_this' },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await env.req('POST', '/api/v1/recommendations/feedback', {
            token: user.accessToken,
            body: { targetType: 'artist', targetId: lessArtistId, feedback: 'less_like_this' },
          })
        ).status,
        201
      );

      const inspect = await env.req('POST', '/api/v1/admin/recommendations/inspect', {
        token: admin.accessToken,
        body: { userId: user.id, mode: 'home', limit: 50 },
      });
      assert.equal(inspect.status, 200);
      assert.ok(inspect.json.filteredByFeedbackCount >= 4, 'Expected hidden track + hidden artist tracks counted as filtered');
      const dislikedItem = inspect.json.items.find((x) => x.track.id === dislikedTrackId);
      assert.ok(dislikedItem && dislikedItem.breakdown.feedbackPenalty >= 1.25);
      const lessTrackItem = inspect.json.items.find((x) => x.track.id === lessTrackId);
      assert.ok(lessTrackItem && lessTrackItem.breakdown.feedbackPenalty >= 0.55);
      const jazzItem = inspect.json.items.find((x) => x.track.artistId === artists[2]);
      assert.ok(jazzItem && jazzItem.breakdown.feedbackPenalty >= 0.25);
      const lessArtistItem = inspect.json.items.find((x) => x.track.artistId === lessArtistId);
      assert.ok(lessArtistItem && lessArtistItem.breakdown.feedbackPenalty >= 0.45);

      // List feedback & filter
      const fbList = await env.req('GET', '/api/v1/recommendations/feedback', { token: user.accessToken });
      assert.equal(fbList.status, 200);
      assert.equal(fbList.json.items.length, 6);
      const fbArtistList = await env.req('GET', '/api/v1/recommendations/feedback?targetType=artist', { token: user.accessToken });
      assert.equal(fbArtistList.json.items.length, 2);

      // 4. DELETE feedback restores eligibility and invalidates cache
      const del1 = await env.req('DELETE', `/api/v1/recommendations/feedback/track/${hiddenTrackId}`, {
        token: user.accessToken,
      });
      assert.equal(del1.status, 204);
      const del2 = await env.req('DELETE', `/api/v1/recommendations/feedback/artist/${hiddenArtistId}`, {
        token: user.accessToken,
      });
      assert.equal(del2.status, 204);

      const inspectRestored = await env.req('POST', '/api/v1/admin/recommendations/inspect', {
        token: admin.accessToken,
        body: { userId: user.id, mode: 'home', limit: 50 },
      });
      assert.equal(inspectRestored.json.filteredByFeedbackCount, 0);
      assert.ok(
        inspectRestored.json.items.some((x) => x.track.id === hiddenTrackId),
        'Restored track should be eligible again'
      );
      assert.ok(
        inspectRestored.json.items.some((x) => hiddenArtistTrackSet.has(x.track.id)),
        'Restored artist tracks should be eligible again'
      );
    } finally {
      await env.cleanup();
    }
  });

  it('generates clustered Daily Mix 1..N, surfaces 45-90d Rediscover tracks, serves /mixes/:mixId, and saves mix as playlist', async () => {
    const env = await createTestHarness();
    try {
      const user = await env.createUser('mix-user', 'member');

      // 3 distinct taste clusters (disjoint genres & energy profiles)
      const clusterDefs = [
        { name: 'Metal', genre: 'Heavy Metal', energy: 0.9, chill: 0.1, bpm: 150 },
        { name: 'Jazz', genre: 'Cool Jazz', energy: 0.25, chill: 0.85, bpm: 84 },
        { name: 'Synth', genre: 'Synthwave', energy: 0.68, chill: 0.35, bpm: 118 },
      ];

      const clusterTracks = [];
      for (let c = 0; c < clusterDefs.length; c++) {
        const def = clusterDefs[c];
        const tracks = [];
        for (let a = 0; a < 2; a++) {
          const aid = env.seedArtist({ name: `${def.name} Artist ${a + 1}`, genre: def.genre });
          const alb = env.seedAlbum({ title: `${def.name} LP ${a + 1}`, albumArtist: `${def.name} Artist ${a + 1}` });
          for (let k = 0; k < 3; k++) {
            tracks.push(
              env.seedTrack({
                title: `${def.name} Cut ${a + 1}-${k + 1}`,
                artistId: aid,
                artistName: `${def.name} Artist ${a + 1}`,
                albumId: alb,
                albumTitle: `${def.name} LP ${a + 1}`,
                genre: def.genre,
                bpm: def.bpm,
                audioFeatures: { energy: def.energy, chill: def.chill, bpm: def.bpm, tempoBucket: def.bpm > 140 ? 'fast' : def.bpm < 90 ? 'slow' : 'upbeat' },
              })
            );
          }
        }
        clusterTracks.push(tracks);
        // Recent listens for each cluster
        for (let j = 0; j < 3; j++) {
          env.insertPlay({
            userId: user.id,
            trackId: tracks[j],
            listenedSec: 195,
            completed: 1,
            playedAt: isoDaysAgo(2 + j),
          });
          env.insertPlay({
            userId: user.id,
            trackId: tracks[j],
            listenedSec: 195,
            completed: 1,
            playedAt: isoDaysAgo(5 + j),
          });
        }
      }

      // 4 loved tracks last played 50..80 days ago (inside 45..90d Rediscover window)
      const rediscoverIds = [];
      for (let r = 0; r < 4; r++) {
        const aid = env.seedArtist({ name: `Nostalgia Act ${r + 1}`, genre: 'Indie Folk' });
        const alb = env.seedAlbum({ title: `Memories ${r + 1}`, albumArtist: `Nostalgia Act ${r + 1}` });
        const tid = env.seedTrack({
          title: `Old Favorite ${r + 1}`,
          artistId: aid,
          artistName: `Nostalgia Act ${r + 1}`,
          albumId: alb,
          albumTitle: `Memories ${r + 1}`,
          genre: 'Indie Folk',
          createdAt: isoDaysAgo(120),
        });
        rediscoverIds.push(tid);
        const daysAgo = 50 + r * 10; // 50, 60, 70, 80 days ago
        env.insertPlay({ userId: user.id, trackId: tid, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(daysAgo) });
        env.insertPlay({ userId: user.id, trackId: tid, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(daysAgo + 3) });
        env.db.prepare('INSERT INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)').run(user.id, tid, isoDaysAgo(daysAgo));
      }

      env.materializer.rebuildAllSync();

      const home = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: user.accessToken,
      });
      assert.equal(home.status, 200);

      const dailyMixes = home.json.madeForYou.filter((m) => m.id.startsWith('daily-mix-'));
      assert.ok(dailyMixes.length >= 2, `Expected >= 2 clustered daily mixes, got ${dailyMixes.length}`);
      assert.equal(dailyMixes[0].id, 'daily-mix-1');
      assert.equal(dailyMixes[1].id, 'daily-mix-2');

      // Verify daily-mix-1 & daily-mix-2 preserve distinct ranked ordering (not identical copies)
      assert.notDeepEqual(dailyMixes[0].trackIds, dailyMixes[1].trackIds);

      // Verify Rediscover mix surfaces the 45-90d loved tracks
      const rediscoverMix = home.json.madeForYou.find((m) => m.id === 'rediscover');
      assert.ok(rediscoverMix, 'Expected rediscover mix card in madeForYou');
      assert.equal(rediscoverMix.kind, 'rediscover');
      const redHits = rediscoverIds.filter((id) => rediscoverMix.trackIds.includes(id));
      assert.ok(redHits.length >= 2, `Expected loved 45-90d tracks in rediscover mix, found ${redHits.length}`);

      // GET /mixes/:mixId
      const detail = await env.req('GET', '/api/v1/recommendations/mixes/daily-mix-1', {
        token: user.accessToken,
      });
      assert.equal(detail.status, 200);
      assert.equal(detail.json.id, 'daily-mix-1');
      assert.equal(detail.json.canSaveAsPlaylist, true);
      assert.ok(detail.json.tracks.length > 0);
      assert.ok(Array.isArray(detail.json.seedArtists) && detail.json.seedArtists.length > 0);

      const missingMix = await env.req('GET', '/api/v1/recommendations/mixes/does-not-exist', {
        token: user.accessToken,
      });
      assert.equal(missingMix.status, 404);

      // POST /mixes/:mixId/save -> real playlist in /me/playlists
      const saved = await env.req('POST', '/api/v1/recommendations/mixes/daily-mix-1/save', {
        token: user.accessToken,
        body: { name: 'My Daily Mix Snapshot', description: 'Saved from test' },
      });
      assert.equal(saved.status, 201);
      assert.equal(saved.json.name, 'My Daily Mix Snapshot');
      assert.equal(saved.json.mixId, 'daily-mix-1');
      assert.equal(saved.json.trackCount, detail.json.tracks.length);

      const plList = await env.req('GET', '/api/v1/me/playlists', { token: user.accessToken });
      assert.equal(plList.status, 200);
      assert.ok(plList.json.items.some((p) => p.id === saved.json.playlistId));

      const plDetail = await env.req('GET', `/api/v1/me/playlists/${saved.json.playlistId}`, {
        token: user.accessToken,
      });
      assert.equal(plDetail.status, 200);
      assert.deepEqual(
        plDetail.json.tracks.map((t) => t.id),
        detail.json.tracks.map((t) => t.id)
      );
    } finally {
      await env.cleanup();
    }
  });

  it('supports endless radio sessionToken pagination, excludeTrackIds, live skip pivoting, external seeding, interleaving, and flacOnlySearch', async () => {
    const env = await createTestHarness();
    try {
      const admin = await env.createUser('radio-admin', 'admin');
      const user = await env.createUser('radio-user', 'member');

      const seedArtist = env.seedArtist({ name: 'Bonobo', genre: 'Downtempo' });
      const skippedArtist = env.seedArtist({ name: 'Skipped Band', genre: 'Downtempo' });
      const seedAlbum = env.seedAlbum({ title: 'Black Sands', albumArtist: 'Bonobo' });
      const skippedAlbum = env.seedAlbum({ title: 'Skip LP', albumArtist: 'Skipped Band' });

      const seedTrack = env.seedTrack({
        title: 'Kiara',
        artistId: seedArtist,
        artistName: 'Bonobo',
        albumId: seedAlbum,
        albumTitle: 'Black Sands',
        genre: 'Downtempo',
        audioFeatures: { energy: 0.48, chill: 0.65, bpm: 108, tempoBucket: 'mid' },
      });

      const skippedTracks = [];
      for (let i = 0; i < 4; i++) {
        skippedTracks.push(
          env.seedTrack({
            title: `Skip Track ${i + 1}`,
            artistId: skippedArtist,
            artistName: 'Skipped Band',
            albumId: skippedAlbum,
            albumTitle: 'Skip LP',
            genre: 'Downtempo',
            audioFeatures: { energy: 0.48, chill: 0.65, bpm: 108, tempoBucket: 'mid' },
          })
        );
      }

      const poolTracks = [];
      for (let i = 0; i < 24; i++) {
        const aid = env.seedArtist({ name: `Chill Peer ${i + 1}`, genre: 'Downtempo' });
        const alb = env.seedAlbum({ title: `Peer Album ${i + 1}`, albumArtist: `Chill Peer ${i + 1}` });
        poolTracks.push(
          env.seedTrack({
            title: `Downtempo Cut ${i + 1}`,
            artistId: aid,
            artistName: `Chill Peer ${i + 1}`,
            albumId: alb,
            albumTitle: `Peer Album ${i + 1}`,
            genre: 'Downtempo',
            audioFeatures: { energy: 0.45 + (i % 4) * 0.04, chill: 0.62, bpm: 105 + (i % 10), tempoBucket: 'mid' },
          })
        );
      }

      env.insertPlay({ userId: user.id, trackId: seedTrack, listenedSec: 195, completed: 1, playedAt: isoDaysAgo(2) });
      env.materializer.rebuildAllSync();

      // 1. sessionToken pagination yields non-overlapping pages
      const page1 = await env.req(
        'GET',
        `/api/v1/recommendations/radio?trackId=${seedTrack}&limit=8&includeExternal=false`,
        { token: user.accessToken }
      );
      assert.equal(page1.status, 200);
      assert.equal(page1.json.tracks.length, 8);
      assert.ok(page1.json.sessionToken);
      assert.equal(page1.json.hasMore, true);
      const p1Ids = new Set(page1.json.tracks.map((t) => t.id));
      assert.ok(!p1Ids.has(seedTrack));

      const page2 = await env.req(
        'GET',
        `/api/v1/recommendations/radio?sessionToken=${encodeURIComponent(page1.json.sessionToken)}&limit=8&includeExternal=false`,
        { token: user.accessToken }
      );
      assert.equal(page2.status, 200);
      assert.equal(page2.json.tracks.length, 8);
      for (const t of page2.json.tracks) {
        assert.ok(!p1Ids.has(t.id), `Radio page 2 repeated track ${t.id} from page 1`);
        assert.notEqual(t.id, seedTrack);
      }

      const page3 = await env.req(
        'GET',
        `/api/v1/recommendations/radio?sessionToken=${encodeURIComponent(page2.json.sessionToken)}&limit=8&includeExternal=false`,
        { token: user.accessToken }
      );
      assert.equal(page3.status, 200);
      assert.ok(page3.json.tracks.length > 0);
      const seen12 = new Set([...p1Ids, ...page2.json.tracks.map((t) => t.id)]);
      for (const t of page3.json.tracks) {
        assert.ok(!seen12.has(t.id), `Radio page 3 repeated track ${t.id}`);
      }

      // 2. excludeTrackIds excludes explicitly passed IDs
      const excluded = [poolTracks[0], poolTracks[1], poolTracks[2]];
      const exRes = await env.req(
        'GET',
        `/api/v1/recommendations/radio?trackId=${seedTrack}&limit=20&includeExternal=false&excludeTrackIds=${excluded.join(',')}`,
        { token: user.accessToken }
      );
      assert.equal(exRes.status, 200);
      for (const exId of excluded) {
        assert.ok(!exRes.json.tracks.some((t) => t.id === exId), `Excluded track ${exId} appeared in radio`);
      }

      // 3. Live session skips pivot away from skippedArtist
      for (const st of skippedTracks.slice(0, 2)) {
        const sk = await env.req('POST', '/api/v1/me/plays', {
          token: user.accessToken,
          body: { trackId: st, playedMs: 2500, skipped: true, sourceContext: 'radio' },
        });
        assert.equal(sk.status, 201);
      }
      const inspectAfterSkip = await env.req('POST', '/api/v1/admin/recommendations/inspect', {
        token: admin.accessToken,
        body: { userId: user.id, mode: 'radio', seedTrackId: seedTrack, limit: 40 },
      });
      assert.equal(inspectAfterSkip.status, 200);
      const remainingSkippedArtistTrack = inspectAfterSkip.json.items.find(
        (x) => x.track.id === skippedTracks[2]
      );
      assert.ok(remainingSkippedArtistTrack, 'Expected unskipped track by skippedArtist in candidate pool');
      assert.ok(
        remainingSkippedArtistTrack.breakdown.skipPenalty >= 0.25,
        `Expected live session artist skip penalty >= 0.25, got ${remainingSkippedArtistTrack.breakdown.skipPenalty}`
      );

      // 4. External seeding (ext:deezer:... AND seedProvider+seedExternalId) + smooth interleaving + flacOnlySearch
      const mockExtRadio = async (urlStr) => {
        if (urlStr.includes('api.deezer.com/track/555111')) {
          return new Response(
            JSON.stringify({
              id: 555111,
              title: 'Cirrus',
              duration: 352,
              artist: { name: 'Bonobo' },
              album: { title: 'The North Borders', cover_big: 'https://e-cdns-images.dzcdn.net/nb.jpg' },
            }),
            { status: 200 }
          );
        }
        if (urlStr.includes('api.deezer.com/search/artist')) {
          return new Response(JSON.stringify({ data: [{ id: 81, name: 'Bonobo' }] }), { status: 200 });
        }
        if (urlStr.includes('api.deezer.com/artist/81/related')) {
          return new Response(
            JSON.stringify({ data: [{ id: 82, name: 'Tycho' }, { id: 83, name: 'Emancipator' }] }),
            { status: 200 }
          );
        }
        if (urlStr.includes('/top')) {
          return new Response(
            JSON.stringify({
              data: [
                { id: 601, title: 'Awake', duration: 280, artist: { name: 'Tycho' }, album: { title: 'Awake' } },
                { id: 602, title: 'Dive', duration: 300, artist: { name: 'Tycho' }, album: { title: 'Dive' } },
                { id: 603, title: 'Soon It Will Be Cold Enough', duration: 250, artist: { name: 'Emancipator' }, album: { title: 'SIWBCE' } },
                { id: 604, title: 'Safe in Steep Cliffs', duration: 260, artist: { name: 'Emancipator' }, album: { title: 'SISC' } },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      };

      await env.withMockFetch(mockExtRadio, async () => {
        const extRadio1 = await env.req(
          'GET',
          '/api/v1/recommendations/radio?trackId=ext:deezer:555111&limit=15&includeExternal=true',
          { token: user.accessToken }
        );
        assert.equal(extRadio1.status, 200);
        assert.equal(extRadio1.json.seed.type, 'external');
        assert.equal(extRadio1.json.seed.provider, 'deezer');
        assert.equal(extRadio1.json.seed.externalId, '555111');
        assert.ok(extRadio1.json.meta.localCount > 0);
        assert.ok(extRadio1.json.meta.externalCount >= 2, `Expected >= 2 interleaved external tracks, got ${extRadio1.json.meta.externalCount}`);

        // Verify smooth interleaving (first track is local, external tracks are spread out rather than clustered consecutively)
        assert.ok(!extRadio1.json.tracks[0].isExternal, 'First radio slot should be local when local pool exists');
        const extIndices = extRadio1.json.tracks
          .map((t, idx) => (t.isExternal ? idx : -1))
          .filter((idx) => idx >= 0);
        assert.ok(extIndices[0] >= 3, `Expected first external track interleaved at index >= 3, got ${extIndices[0]}`);
        for (let i = 1; i < extIndices.length; i++) {
          assert.ok(extIndices[i] - extIndices[i - 1] >= 2, 'External tracks should be smoothly interleaved');
        }

        // Seed via explicit seedProvider + seedExternalId
        const extRadio2 = await env.req(
          'GET',
          '/api/v1/recommendations/radio?seedProvider=deezer&seedExternalId=555111&limit=10&includeExternal=true',
          { token: user.accessToken }
        );
        assert.equal(extRadio2.status, 200);
        assert.equal(extRadio2.json.seed.type, 'external');
        assert.equal(extRadio2.json.seed.id, 'ext:deezer:555111');

        // Enable flacOnlySearch -> lossy external tracks must be filtered out (0 external tracks)
        const patchFlac = await env.req('PATCH', '/api/v1/admin/settings', {
          token: admin.accessToken,
          body: { flacOnlySearch: true },
        });
        assert.equal(patchFlac.status, 200);

        const flacRadio = await env.req(
          'GET',
          `/api/v1/recommendations/radio?trackId=${seedTrack}&limit=15&includeExternal=true`,
          { token: user.accessToken }
        );
        assert.equal(flacRadio.status, 200);
        assert.equal(flacRadio.json.meta.externalCount, 0, 'flacOnlySearch must exclude lossy external radio tracks');
        assert.ok(flacRadio.json.tracks.every((t) => !t.isExternal));

        const flacHome = await env.req(
          'GET',
          '/api/v1/recommendations/home?includeExternal=true&refresh=true',
          { token: user.accessToken }
        );
        assert.equal(flacHome.status, 200);
        assert.equal(flacHome.json.discoverOnline.length, 0, 'flacOnlySearch must exclude lossy discoverOnline tracks');
      });
    } finally {
      await env.cleanup();
    }
  });

  it('supports user preferences, taste profile, telemetry events, and track explainability (reason + reasonCode)', async () => {
    const env = await createTestHarness();
    try {
      const user = await env.createUser('pref-user', 'member');
      const aid = env.seedArtist({ name: 'Floating Points', genre: 'Electronic' });
      const alb = env.seedAlbum({ title: 'Crush', albumArtist: 'Floating Points' });
      const tids = [];
      for (let i = 0; i < 6; i++) {
        tids.push(
          env.seedTrack({
            title: `Crush Cut ${i + 1}`,
            artistId: aid,
            artistName: 'Floating Points',
            albumId: alb,
            albumTitle: 'Crush',
            genre: 'Electronic',
            mood: 'Chill',
            audioFeatures: { energy: 0.42, chill: 0.72, bpm: 112, tempoBucket: 'mid', moodTags: ['chill', 'night'] },
          })
        );
      }
      env.insertPlay({ userId: user.id, trackId: tids[0], listenedSec: 195, completed: 1, localHour: 23, playedAt: isoDaysAgo(2) });
      env.insertPlay({ userId: user.id, trackId: tids[1], listenedSec: 195, completed: 1, localHour: 23, playedAt: isoDaysAgo(3) });
      env.insertPlay({ userId: user.id, trackId: tids[2], listenedSec: 195, completed: 1, localHour: 23, playedAt: isoDaysAgo(4) });
      env.materializer.rebuildAllSync();

      // GET /preferences (defaults)
      const p0 = await env.req('GET', '/api/v1/recommendations/preferences', { token: user.accessToken });
      assert.equal(p0.status, 200);
      assert.equal(p0.json.userId, user.id);

      // PATCH /preferences
      const p1 = await env.req('PATCH', '/api/v1/recommendations/preferences', {
        token: user.accessToken,
        body: {
          explorationWeight: 0.72,
          diversityStrength: 0.68,
          externalRatio: 0.25,
          timezoneOffsetMin: 180,
          preferredMoods: ['Chill', 'Night'],
        },
      });
      assert.equal(p1.status, 200);
      assert.equal(p1.json.explorationWeight, 0.72);
      assert.equal(p1.json.diversityStrength, 0.68);
      assert.equal(p1.json.externalRatio, 0.25);
      assert.equal(p1.json.timezoneOffsetMin, 180);
      assert.deepEqual(p1.json.preferredMoods, ['chill', 'night']);

      const p2 = await env.req('GET', '/api/v1/recommendations/preferences', { token: user.accessToken });
      assert.deepEqual(p2.json.preferredMoods, ['chill', 'night']);
      assert.equal(p2.json.explorationWeight, 0.72);

      // GET /profile
      const prof = await env.req('GET', '/api/v1/recommendations/profile', { token: user.accessToken });
      assert.equal(prof.status, 200);
      assert.equal(prof.json.userId, user.id);
      assert.equal(prof.json.isColdStart, false);
      assert.ok(prof.json.topArtists.some((a) => a.id === aid));
      assert.ok(prof.json.hourlyProfile.night.playShare > 0.5);

      // POST /events (single + batch including dismiss -> less_like_this feedback)
      const evSingle = await env.req('POST', '/api/v1/recommendations/events', {
        token: user.accessToken,
        body: { eventType: 'impression', surface: 'home_quick_picks', trackId: tids[0], position: 0 },
      });
      assert.equal(evSingle.status, 202);
      assert.equal(evSingle.json.accepted, 1);

      const evBatch = await env.req('POST', '/api/v1/recommendations/events', {
        token: user.accessToken,
        body: {
          events: [
            { eventType: 'click', surface: 'home_recommended', trackId: tids[1], position: 1 },
            { eventType: 'dismiss', surface: 'home_recommended', trackId: tids[5], position: 4 },
          ],
        },
      });
      assert.equal(evBatch.status, 202);
      assert.equal(evBatch.json.accepted, 2);

      const fbAfterDismiss = env.db
        .prepare("SELECT feedback FROM user_feedback WHERE user_id = ? AND target_type = 'track' AND target_id = ?")
        .get(user.id, tids[5]);
      assert.equal(fbAfterDismiss?.feedback, 'less_like_this');

      // Explainability on /home and /radio
      const home = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', { token: user.accessToken });
      assert.equal(home.status, 200);
      for (const t of [...home.json.quickPicks, ...home.json.recommendedTracks]) {
        assert.equal(typeof t.reason, 'string');
        assert.ok(t.reason.length > 0, 'Track must carry non-empty reason');
        assert.equal(typeof t.reasonCode, 'string');
        assert.ok(t.reasonCode.length > 0, 'Track must carry non-empty reasonCode');
      }

      const radio = await env.req('GET', `/api/v1/recommendations/radio?trackId=${tids[0]}&includeExternal=false`, {
        token: user.accessToken,
      });
      assert.equal(radio.status, 200);
      for (const t of radio.json.tracks) {
        assert.equal(typeof t.reason, 'string');
        assert.ok(t.reason.length > 0);
        assert.equal(typeof t.reasonCode, 'string');
        assert.ok(t.reasonCode.length > 0);
      }
    } finally {
      await env.cleanup();
    }
  });
});

describe('3. Hybrid Enrichment, Audio Analyzer & Privacy/Security', () => {
  it('guarantees zero outbound HTTP calls in air-gapped mode (externalMetadataEnabled=false, discoverEnabled=false)', async () => {
    const env = await createTestHarness({
      EXTERNAL_METADATA_ENABLED: '0',
      DISCOVER_ENABLED: '0',
      LASTFM_API_KEY: 'airgap-secret-key-should-never-be-called',
    });
    try {
      const admin = await env.createUser('airgap-admin', 'admin');
      const aid = env.seedArtist({ name: 'Airgap Artist', genre: 'Ambient' });
      const alb = env.seedAlbum({ title: 'Airgap LP', albumArtist: 'Airgap Artist' });
      const tid = env.seedTrack({ title: 'Offline Track', artistId: aid, artistName: 'Airgap Artist', albumId: alb, albumTitle: 'Airgap LP', genre: 'Ambient' });
      env.insertPlay({ userId: admin.id, trackId: tid, listenedSec: 180, completed: 1, playedAt: isoDaysAgo(1) });
      env.materializer.rebuildAllSync();

      const outboundUrls = [];
      await env.withMockFetch(
        async (urlStr) => {
          outboundUrls.push(urlStr);
          throw new Error(`Unexpected outbound fetch in air-gapped mode: ${urlStr}`);
        },
        async () => {
          const home = await env.req('GET', '/api/v1/recommendations/home?includeExternal=true&refresh=true', {
            token: admin.accessToken,
          });
          assert.equal(home.status, 200);
          assert.equal(home.json.discoverOnline.length, 0);

          const radio = await env.req('GET', `/api/v1/recommendations/radio?trackId=${tid}&includeExternal=true`, {
            token: admin.accessToken,
          });
          assert.equal(radio.status, 200);
          assert.equal(radio.json.meta.externalCount, 0);

          const sim = await env.req('GET', `/api/v1/recommendations/similar-artists/${aid}?includeExternal=true`, {
            token: admin.accessToken,
          });
          assert.equal(sim.status, 200);
          assert.deepEqual(sim.json.external, []);

          const info = await env.req('GET', `/api/v1/artists/${aid}/info`, { token: admin.accessToken });
          assert.equal(info.status, 200);
          assert.equal(info.json.id, aid);

          const enrich = await env.req('POST', '/api/v1/admin/recommendations/enrich-metadata', {
            token: admin.accessToken,
            body: { force: true, includeArtists: true, includeTracks: true },
          });
          assert.equal(enrich.status, 202);
          const finished = await env.waitForJob(admin.accessToken, enrich.json.id);
          assert.equal(finished.status, 'completed');
          assert.match(finished.message, /disabled/i);
        }
      );

      assert.equal(outboundUrls.length, 0, `Expected 0 outbound fetch calls, got: ${outboundUrls.join(', ')}`);
    } finally {
      await env.cleanup();
    }
  });

  it('runs hybrid metadata enrichment across all 5 providers, relinks local artists, and never leaks LASTFM_API_KEY', async () => {
    const FAKE_LASTFM_SECRET = 'SUPER_SECRET_LASTFM_KEY_987654321';
    const env = await createTestHarness({
      EXTERNAL_METADATA_ENABLED: '1',
      LASTFM_API_KEY: FAKE_LASTFM_SECRET,
      MUSICBRAINZ_CONTACT: 'MWL-Test/2.0 (test@local)',
    });
    try {
      const admin = await env.createUser('enrich-admin', 'admin');
      const bocId = env.seedArtist({ name: 'Boards of Canada' });
      const aphexId = env.seedArtist({ name: 'Aphex Twin' });
      const albBoc = env.seedAlbum({ title: 'Music Has the Right to Children', albumArtist: 'Boards of Canada', year: 1998 });
      const albAphex = env.seedAlbum({ title: 'Selected Ambient Works', albumArtist: 'Aphex Twin', year: 1992 });

      const roygbivId = env.seedTrack({
        title: 'Roygbiv',
        artistId: bocId,
        artistName: 'Boards of Canada',
        albumId: albBoc,
        albumTitle: 'Music Has the Right to Children',
        genre: null,
        bpm: null,
        durationSec: 151,
      });
      env.seedTrack({
        title: 'Xtal',
        artistId: aphexId,
        artistName: 'Aphex Twin',
        albumId: albAphex,
        albumTitle: 'Selected Ambient Works',
        genre: 'Ambient',
        bpm: 112,
        durationSec: 294,
      });

      const observedUserAgents = [];
      const mockProviders = async (urlStr, init) => {
        const ua = init?.headers?.['User-Agent'] ?? init?.headers?.['user-agent'] ?? '';
        if (urlStr.includes('musicbrainz.org') || urlStr.includes('listenbrainz.org')) {
          observedUserAgents.push({ url: urlStr, ua });
        }

        if (urlStr.includes('api.deezer.com/search/artist')) {
          if (urlStr.includes('Boards')) {
            return new Response(
              JSON.stringify({
                data: [{ id: 4242, name: 'Boards of Canada', picture_xl: 'https://e-cdns-images.dzcdn.net/boc.jpg' }],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        if (urlStr.includes('api.deezer.com/artist/4242/related')) {
          return new Response(
            JSON.stringify({
              data: [
                { id: 101, name: 'Aphex Twin' },
                { id: 102, name: 'Autechre' },
              ],
            }),
            { status: 200 }
          );
        }
        if (urlStr.includes('theaudiodb.com/api/v1/json/123/search.php')) {
          if (urlStr.includes('Boards')) {
            return new Response(
              JSON.stringify({
                artists: [
                  {
                    strArtist: 'Boards of Canada',
                    strGenre: 'Electronic',
                    strStyle: 'IDM',
                    strMood: 'Atmospheric',
                    strCountry: 'Scotland',
                    intFormedYear: '1986',
                    strBiographyEN: 'Scottish electronic duo.',
                    strMusicBrainzID: '',
                  },
                ],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ artists: null }), { status: 200 });
        }
        if (urlStr.includes('musicbrainz.org/ws/2/artist')) {
          if (urlStr.includes('Boards')) {
            return new Response(
              JSON.stringify({
                artists: [
                  {
                    id: '69158f97-4c07-4c4e-baf8-4e4ab1ed666e',
                    name: 'Boards of Canada',
                    score: 100,
                    country: 'GB',
                    'life-span': { begin: '1986' },
                    tags: [
                      { name: 'idm', count: 50 },
                      { name: 'downtempo', count: 35 },
                    ],
                  },
                ],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ artists: [] }), { status: 200 });
        }
        if (urlStr.includes('labs.api.listenbrainz.org/similar-artists/json')) {
          return new Response(
            JSON.stringify([
              {
                similar_artist_name: 'Tycho',
                similar_artist_mbid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
                score: 0.91,
              },
            ]),
            { status: 200 }
          );
        }
        if (urlStr.includes('ws.audioscrobbler.com/2.0/')) {
          const u = new URL(urlStr);
          const method = u.searchParams.get('method');
          if (method === 'artist.getsimilar' && (u.searchParams.get('artist') ?? '').includes('Boards')) {
            return new Response(
              JSON.stringify({
                similarartists: {
                  artist: [{ name: 'Four Tet', mbid: '11111111-2222-3333-4444-555555555555', match: '0.84' }],
                },
              }),
              { status: 200 }
            );
          }
          if (method === 'artist.gettoptags' && (u.searchParams.get('artist') ?? '').includes('Boards')) {
            return new Response(
              JSON.stringify({
                toptags: {
                  tag: [
                    { name: 'ambient', count: 100 },
                    { name: 'seen live', count: 95 },
                    { name: 'psychedelic', count: 70 },
                  ],
                },
              }),
              { status: 200 }
            );
          }
          if (method === 'track.gettoptags') {
            return new Response(
              JSON.stringify({
                toptags: {
                  tag: [
                    { name: 'analog', count: 90 },
                    { name: 'classic idm', count: 75 },
                  ],
                },
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({}), { status: 200 });
        }
        if (urlStr.includes('api.deezer.com/search?')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 7771,
                  title: 'Roygbiv',
                  artist: { name: 'Boards of Canada' },
                  album: { id: 9901, title: 'Music Has the Right to Children' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (urlStr.includes('api.deezer.com/track/7771')) {
          return new Response(
            JSON.stringify({ id: 7771, bpm: 84, gain: -8.5, isrc: 'GBBKS9800012', album: { id: 9901 } }),
            { status: 200 }
          );
        }
        if (urlStr.includes('api.deezer.com/album/9901')) {
          return new Response(
            JSON.stringify({ genres: { data: [{ name: 'Electronic' }, { name: 'Ambient' }] } }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      };

      await env.withMockFetch(mockProviders, async () => {
        const start = await env.req('POST', '/api/v1/admin/recommendations/enrich-metadata', {
          token: admin.accessToken,
          body: { limit: 20, force: true, includeArtists: true, includeTracks: true },
        });
        assert.equal(start.status, 202);
        const done = await env.waitForJob(admin.accessToken, start.json.id);
        assert.equal(done.status, 'completed');
        assert.equal(done.failedItems, 0);
      });

      // Verify MusicBrainz / ListenBrainz User-Agent
      assert.ok(observedUserAgents.length >= 2);
      for (const item of observedUserAgents) {
        assert.equal(item.ua, 'MWL-Test/2.0 (test@local)');
      }

      // Verify AudioDB + MusicBrainz extended fields persisted on artist
      const bocRow = env.db.prepare('SELECT genre, style, mood, country, formed_year, mb_artist_id FROM artists WHERE id = ?').get(bocId);
      assert.equal(bocRow.genre, 'Electronic');
      assert.equal(bocRow.style, 'IDM');
      assert.equal(bocRow.mood, 'Atmospheric');
      assert.equal(bocRow.country, 'Scotland');
      assert.equal(bocRow.formed_year, 1986);
      assert.equal(bocRow.mb_artist_id, '69158f97-4c07-4c4e-baf8-4e4ab1ed666e');

      // Verify artist_relations from deezer, listenbrainz, lastfm
      const rels = env.db
        .prepare('SELECT related_norm_name, source, related_local_artist_id FROM artist_relations WHERE artist_id = ?')
        .all(bocId);
      const aphexRel = rels.find((r) => r.related_norm_name === 'aphex twin' && r.source === 'deezer');
      assert.ok(aphexRel && aphexRel.related_local_artist_id === aphexId, 'Expected Aphex Twin linked to local artist ID');
      const autechreRel = rels.find((r) => r.related_norm_name === 'autechre' && r.source === 'deezer');
      assert.ok(autechreRel && autechreRel.related_local_artist_id === null, 'Autechre should be unlinked before adding to library');
      assert.ok(rels.some((r) => r.related_norm_name === 'tycho' && r.source === 'listenbrainz'));
      assert.ok(rels.some((r) => r.related_norm_name === 'four tet' && r.source === 'lastfm'));

      // Verify artist_tags (and generic 'seen live' filtered out)
      const aTags = env.db.prepare('SELECT tag, source FROM artist_tags WHERE artist_id = ?').all(bocId);
      assert.ok(aTags.some((t) => t.tag === 'idm' && t.source === 'theaudiodb'));
      assert.ok(aTags.some((t) => t.tag === 'downtempo' && t.source === 'musicbrainz'));
      assert.ok(aTags.some((t) => t.tag === 'ambient' && t.source === 'lastfm'));
      assert.ok(!aTags.some((t) => t.tag === 'seen live'), 'Ignored tag "seen live" must not be persisted');

      // Verify track enrichment & track_tags
      const trackRow = env.db.prepare('SELECT bpm, replaygain_db, isrc, genre FROM tracks WHERE id = ?').get(roygbivId);
      assert.equal(trackRow.bpm, 84);
      assert.equal(trackRow.replaygain_db, -8.5);
      assert.equal(trackRow.isrc, 'GBBKS9800012');
      assert.equal(trackRow.genre, 'Electronic');
      const tTags = env.db.prepare('SELECT tag, source FROM track_tags WHERE track_id = ?').all(roygbivId);
      assert.ok(tTags.some((t) => t.tag === 'electronic' && t.source === 'deezer'));
      assert.ok(tTags.some((t) => t.tag === 'analog' && t.source === 'lastfm'));

      // Verify relinkLocalArtists() resolves newly added local artists
      const autechreId = env.seedArtist({ name: 'Autechre' });
      const relinked = env.enrichment.relinkLocalArtists();
      assert.ok(relinked >= 1);
      const autechreAfter = env.db
        .prepare("SELECT related_local_artist_id FROM artist_relations WHERE artist_id = ? AND related_norm_name = 'autechre'")
        .get(bocId);
      assert.equal(autechreAfter.related_local_artist_id, autechreId);

      // Secret hygiene: FAKE_LASTFM_SECRET must NEVER appear in API responses or SQLite tables
      const settingsRes = await env.req('GET', '/api/v1/admin/settings', { token: admin.accessToken });
      assert.equal(settingsRes.status, 200);
      assert.equal(settingsRes.json.lastfmConfigured, true);
      assert.equal(settingsRes.json.lastfmApiKey, undefined);

      const overviewRes = await env.req('GET', '/api/v1/admin/recommendations/overview', { token: admin.accessToken });
      const jobsRes = await env.req('GET', '/api/v1/admin/recommendations/jobs', { token: admin.accessToken });
      const auditRes = await env.req('GET', '/api/v1/admin/audit-logs', { token: admin.accessToken });
      const infoRes = await env.req('GET', `/api/v1/artists/${bocId}/info`, { token: admin.accessToken });

      for (const blob of [settingsRes.text, overviewRes.text, jobsRes.text, auditRes.text, infoRes.text]) {
        assert.ok(!blob.includes(FAKE_LASTFM_SECRET), 'LASTFM_API_KEY leaked in API response!');
      }

      const extCacheDump = JSON.stringify(env.db.prepare('SELECT cache_key, payload_json FROM external_cache').all());
      const recJobsDump = JSON.stringify(env.db.prepare('SELECT * FROM rec_jobs').all());
      const auditDump = JSON.stringify(env.db.prepare('SELECT * FROM audit_logs').all());
      for (const tableDump of [extCacheDump, recJobsDump, auditDump]) {
        assert.ok(!tableDump.includes(FAKE_LASTFM_SECRET), 'LASTFM_API_KEY leaked into SQLite table!');
      }
    } finally {
      await env.cleanup();
    }
  });

  it('validates parseEbur128Summary, deriveAudioFeatures, disabled audioAnalysis fallback, and job lifecycle', async () => {
    // 1. Pure parseEbur128Summary tests
    const sampleStderr = `
      [Parsed_ebur128_0 @ 0x1] t: 120.0   M: -10.2 S: -11.0     I: -11.3 LUFS       LRA:  6.1 LU
      [Parsed_ebur128_0 @ 0x1] Summary:

        Integrated loudness:
          I:         -11.4 LUFS
          Threshold: -21.8 LUFS

        Loudness range:
          LRA:         6.2 LU
          Threshold: -31.8 LUFS
          LRA low:   -14.9 LUFS
          LRA high:   -8.7 LUFS

        True peak:
          Peak:       -0.8 dBFS
    `;
    const parsed = parseEbur128Summary(sampleStderr);
    assert.deepEqual(parsed, { lufs: -11.4, lra: 6.2, truePeakDb: -0.8 });
    assert.deepEqual(parseEbur128Summary(''), { lufs: null, lra: null, truePeakDb: null });
    assert.deepEqual(parseEbur128Summary('no metrics here'), { lufs: null, lra: null, truePeakDb: null });

    // 2. Pure deriveAudioFeatures tests
    const intense = deriveAudioFeatures({
      lufs: -7.5,
      lra: 3.0,
      truePeakDb: -0.2,
      bpm: 148,
      genres: ['Metal', 'Industrial'],
      mood: 'Aggressive',
    });
    assert.ok(intense.energy > 0.75, `Expected high energy > 0.75, got ${intense.energy}`);
    assert.ok(intense.chill < 0.3, `Expected low chill < 0.3, got ${intense.chill}`);
    assert.equal(intense.tempoBucket, 'fast');
    assert.ok(intense.moodTags.includes('energetic'));
    assert.ok(intense.moodTags.includes('aggressive'));

    const calm = deriveAudioFeatures({
      lufs: -22.5,
      lra: 13.5,
      truePeakDb: -3.2,
      bpm: 74,
      genres: ['Ambient', 'Piano'],
      mood: 'Calm',
    });
    assert.ok(calm.energy < 0.3, `Expected low energy < 0.3, got ${calm.energy}`);
    assert.ok(calm.chill > 0.75, `Expected high chill > 0.75, got ${calm.chill}`);
    assert.equal(calm.tempoBucket, 'slow');
    assert.ok(calm.moodTags.includes('chill'));
    assert.ok(calm.moodTags.includes('calm'));
    assert.ok(calm.moodTags.includes('dynamic'));

    const rgFallback = deriveAudioFeatures({ replayGainDb: -9, bpm: 124, genres: ['House'] });
    assert.equal(rgFallback.tempoBucket, 'upbeat');
    assert.ok(rgFallback.energy > 0.65);

    // 3. Fallback behavior when audioAnalysisEnabled=false + job lifecycle
    const env = await createTestHarness({ AUDIO_ANALYSIS_ENABLED: '0' });
    try {
      const admin = await env.createUser('audio-admin', 'admin');
      const aid = env.seedArtist({ name: 'Tag Artist', genre: 'Drum and Bass' });
      const alb = env.seedAlbum({ title: 'Tag LP', albumArtist: 'Tag Artist' });
      const t1 = env.seedTrack({
        title: 'Fast Tag Track',
        artistId: aid,
        artistName: 'Tag Artist',
        albumId: alb,
        albumTitle: 'Tag LP',
        genre: 'Drum and Bass',
        bpm: 172,
        mood: 'Energetic',
      });
      const t2 = env.seedTrack({
        title: 'Calm Tag Track',
        artistId: aid,
        artistName: 'Tag Artist',
        albumId: alb,
        albumTitle: 'Tag LP',
        genre: 'Ambient',
        bpm: 76,
        mood: 'Relaxed',
      });

      const started = await env.req('POST', '/api/v1/admin/recommendations/analyze-audio', {
        token: admin.accessToken,
        body: { force: true },
      });
      assert.equal(started.status, 202);
      assert.equal(started.json.kind, 'audio_analysis');

      const done = await env.waitForJob(admin.accessToken, started.json.id);
      assert.equal(done.status, 'completed');
      assert.equal(done.totalItems, 2);
      assert.equal(done.succeededItems, 2);
      assert.equal(done.failedItems, 0);
      assert.match(done.message, /disabled|tag-derived/i);

      const f1 = env.db.prepare('SELECT source, energy, chill, tempo_bucket FROM track_audio_features WHERE track_id = ?').get(t1);
      const f2 = env.db.prepare('SELECT source, energy, chill, tempo_bucket FROM track_audio_features WHERE track_id = ?').get(t2);
      assert.equal(f1.source, 'tags');
      assert.equal(f1.tempo_bucket, 'fast');
      assert.equal(f2.source, 'tags');
      assert.equal(f2.tempo_bucket, 'slow');
      assert.ok(f1.energy > f2.energy);
      assert.ok(f2.chill > f1.chill);

      // Job listing + cancel lifecycle (idempotent on completed job, 404 on unknown)
      const list = await env.req('GET', '/api/v1/admin/recommendations/jobs?kind=audio_analysis', {
        token: admin.accessToken,
      });
      assert.equal(list.status, 200);
      assert.ok(list.json.items.some((j) => j.id === done.id));

      const cancelDone = await env.req('POST', `/api/v1/admin/recommendations/jobs/${done.id}/cancel`, {
        token: admin.accessToken,
      });
      assert.equal(cancelDone.status, 200);
      assert.equal(cancelDone.json.status, 'completed');

      const cancelMissing = await env.req('POST', '/api/v1/admin/recommendations/jobs/missing-id/cancel', {
        token: admin.accessToken,
      });
      assert.equal(cancelMissing.status, 404);
    } finally {
      await env.cleanup();
    }
  });

  it('verifies Admin Recommendations API, ScoreBreakdown Inspector, preset auto-application, lastfmConfigured, and strict CSRF enforcement', async () => {
    const env = await createTestHarness({ LASTFM_API_KEY: '' });
    try {
      const admin = await env.createUser('ops-admin', 'admin', 'web');
      const member = await env.createUser('ops-member', 'member', 'desktop');

      const aid = env.seedArtist({ name: 'Inspector Artist', genre: 'Electronic' });
      const alb = env.seedAlbum({ title: 'Inspector LP', albumArtist: 'Inspector Artist' });
      const tids = [];
      for (let i = 0; i < 6; i++) {
        tids.push(
          env.seedTrack({
            title: `Inspect Cut ${i + 1}`,
            artistId: aid,
            artistName: 'Inspector Artist',
            albumId: alb,
            albumTitle: 'Inspector LP',
            genre: 'Electronic',
            audioFeatures: { energy: 0.6, chill: 0.4, bpm: 120, tempoBucket: 'upbeat', moodTags: ['focus'] },
          })
        );
      }
      env.insertPlay({ userId: member.id, trackId: tids[0], listenedSec: 195, completed: 1, sourceContext: 'quick_picks', playedAt: isoDaysAgo(1) });
      env.insertPlay({ userId: member.id, trackId: tids[1], listenedSec: 4, completed: 0, skipped: 1, isFastSkip: 1, sourceContext: 'radio', playedAt: isoDaysAgo(1) });
      env.materializer.rebuildAllSync();

      // Non-admin blocked from admin recommendation endpoints
      assert.equal(
        (await env.req('GET', '/api/v1/admin/recommendations/overview', { token: member.accessToken })).status,
        403
      );

      // Overview
      const overview = await env.req('GET', '/api/v1/admin/recommendations/overview', {
        token: admin.accessToken,
      });
      assert.equal(overview.status, 200);
      assert.equal(overview.json.coverage.totalAvailableTracks, 6);
      assert.equal(overview.json.enrichment.lastfmConfigured, false);
      assert.equal(typeof overview.json.graph.trackStatsRows, 'number');

      // Analytics
      const analytics = await env.req('GET', '/api/v1/admin/recommendations/analytics?days=14', {
        token: admin.accessToken,
      });
      assert.equal(analytics.status, 200);
      assert.equal(analytics.json.days, 14);
      assert.equal(analytics.json.totals.plays, 2);
      assert.equal(analytics.json.totals.fastSkipped, 1);
      assert.equal(analytics.json.dailyQuality.length, 14);
      assert.ok(analytics.json.bySurface.some((s) => s.surface === 'quick_picks'));

      // Score Inspector (full 14-field ScoreBreakdown)
      const inspect = await env.req('POST', '/api/v1/admin/recommendations/inspect', {
        token: admin.accessToken,
        body: { userId: member.id, mode: 'home', limit: 10 },
      });
      assert.equal(inspect.status, 200);
      assert.equal(inspect.json.userId, member.id);
      assert.equal(inspect.json.username, member.username);
      assert.ok(inspect.json.items.length > 0);
      const breakdownKeys = [
        'total',
        'userAffinity',
        'cfScore',
        'contentScore',
        'graphScore',
        'audioScore',
        'timeContextBoost',
        'noveltyBoost',
        'popularityPrior',
        'cooldownPenalty',
        'skipPenalty',
        'feedbackPenalty',
        'diversityPenalty',
        'explorationJitter',
      ];
      for (const entry of inspect.json.items) {
        assert.equal(typeof entry.rank, 'number');
        assert.equal(typeof entry.reason, 'string');
        assert.equal(typeof entry.reasonCode, 'string');
        for (const key of breakdownKeys) {
          assert.equal(typeof entry.breakdown[key], 'number', `ScoreBreakdown.${key} must be number`);
          assert.ok(Number.isFinite(entry.breakdown[key]), `ScoreBreakdown.${key} must be finite`);
        }
      }

      // Rebuild-index job
      const rebuild = await env.req('POST', '/api/v1/admin/recommendations/rebuild-index', {
        token: admin.accessToken,
        body: { force: true },
      });
      assert.equal(rebuild.status, 202);
      const rebuildDone = await env.waitForJob(admin.accessToken, rebuild.json.id);
      assert.equal(rebuildDone.status, 'completed');

      // Clear-cache
      const homeBeforeClear = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: member.accessToken,
      });
      assert.equal(homeBeforeClear.json.meta.cached, false);
      const homeWarm = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: member.accessToken,
      });
      assert.equal(homeWarm.json.meta.cached, true);

      const cleared = await env.req('POST', '/api/v1/admin/recommendations/clear-cache', {
        token: admin.accessToken,
        body: {},
      });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.json.ok, true);
      assert.ok(cleared.json.deletedHomeCacheRows >= 1);

      const homeAfterClear = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: member.accessToken,
      });
      assert.equal(homeAfterClear.json.meta.cached, false);

      // PATCH /admin/settings preset auto-application + explicit override + lastfmConfigured boolean
      const presetDiscovery = await env.req('PATCH', '/api/v1/admin/settings', {
        token: admin.accessToken,
        body: { recPreset: 'discovery' },
      });
      assert.equal(presetDiscovery.status, 200);
      assert.equal(presetDiscovery.json.recPreset, 'discovery');
      assert.equal(presetDiscovery.json.lastfmConfigured, false);
      for (const [k, v] of Object.entries(REC_PRESETS.discovery)) {
        assert.equal(presetDiscovery.json[k], v, `Expected preset field ${k} = ${v}`);
      }

      const presetOverride = await env.req('PATCH', '/api/v1/admin/settings', {
        token: admin.accessToken,
        body: { recPreset: 'familiar', recCooldownHours: 14 },
      });
      assert.equal(presetOverride.status, 200);
      assert.equal(presetOverride.json.recPreset, 'familiar');
      assert.equal(presetOverride.json.recExplorationWeight, REC_PRESETS.familiar.recExplorationWeight);
      assert.equal(presetOverride.json.recCooldownHours, 14);

      // Strict CSRF enforcement on cookie-authenticated admin mutations
      assert.ok(admin.cookie.includes('mwl_access='), 'Expected web login to set auth cookie');

      const csrfMissingHeader = await env.req('POST', '/api/v1/admin/recommendations/clear-cache', {
        cookie: admin.cookie,
        headers: { Origin: env.baseUrl },
        body: {},
      });
      assert.equal(csrfMissingHeader.status, 403);

      const csrfCrossOrigin = await env.req('PATCH', '/api/v1/admin/settings', {
        cookie: admin.cookie,
        headers: { Origin: 'https://evil.example', 'X-MWL-Admin': '1' },
        body: { recDailyMixCount: 3 },
      });
      assert.equal(csrfCrossOrigin.status, 403);

      const csrfValid = await env.req('POST', '/api/v1/admin/recommendations/clear-cache', {
        cookie: admin.cookie,
        headers: { Origin: env.baseUrl, 'X-MWL-Admin': '1' },
        body: {},
      });
      assert.equal(csrfValid.status, 200);
      assert.equal(csrfValid.json.ok, true);
    } finally {
      await env.cleanup();
    }
  });
});

describe('4. Scale & Latency Benchmark (1,500 tracks + 12 users)', () => {
  it('rebuilds index cleanly and serves uncached /home < 400ms and cached /home < 50ms', async (t) => {
    const env = await createTestHarness();
    try {
      const users = [];
      for (let u = 0; u < 12; u++) {
        users.push(await env.createUser(`bench-user-${u}`, u === 0 ? 'admin' : 'member'));
      }

      const genres = [
        'Electronic', 'Indie Rock', 'Jazz', 'Hip-Hop', 'Synthwave',
        'Ambient', 'Metal', 'Folk', 'Funk', 'Classical',
      ];
      const moods = ['Energetic', 'Chill', 'Focus', 'Night', 'Upbeat', 'Melancholic'];
      const now = new Date().toISOString();

      const artistIds = [];
      const albumIds = [];
      const trackIds = [];

      // Deterministic PRNG (LCG) for reproducible scale seed
      let rngState = 0x5eed1234;
      const rand = () => {
        rngState = (Math.imul(1664525, rngState) + 1013904223) >>> 0;
        return rngState / 0x100000000;
      };
      const randInt = (n) => Math.floor(rand() * n);

      const seedTx = env.db.transaction(() => {
        const insArtist = env.db.prepare(
          'INSERT INTO artists (id, name, norm_name, genre, updated_at) VALUES (?, ?, ?, ?, ?)'
        );
        for (let a = 0; a < 75; a++) {
          const aid = `artist-${String(a).padStart(3, '0')}`;
          const g = genres[a % genres.length];
          insArtist.run(aid, `Scale Artist ${a}`, `scale artist ${a}`, g, now);
          artistIds.push(aid);
        }

        const insAlbum = env.db.prepare(
          'INSERT INTO albums (id, title, norm_key, album_artist, year, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        );
        for (let al = 0; al < 150; al++) {
          const alId = `album-${String(al).padStart(3, '0')}`;
          const aIdx = al % 75;
          insAlbum.run(alId, `Scale Album ${al}`, `scale album ${al}::scale artist ${aIdx}`, `Scale Artist ${aIdx}`, 2000 + (al % 26), now);
          albumIds.push(alId);
        }

        const insTrack = env.db.prepare(`
          INSERT INTO tracks (
            id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
            year, genre, genres_json, bpm, mood, duration_sec, bitrate_kbps, sample_rate,
            mime_type, file_size, mtime_ms, content_etag, is_available, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        `);
        const insTa = env.db.prepare(
          'INSERT OR IGNORE INTO track_artists (track_id, artist_id, position) VALUES (?, ?, ?)'
        );
        const insFeat = env.db.prepare(`
          INSERT INTO track_audio_features (
            track_id, bpm, energy, chill, tempo_bucket, mood_tags_json, source, analyzed_at, file_mtime_ms
          ) VALUES (?, ?, ?, ?, ?, ?, 'tags', ?, 1000)
        `);

        for (let t = 0; t < 1500; t++) {
          const tid = `track-${String(t).padStart(4, '0')}`;
          const alIdx = t % 150;
          const aIdx = alIdx % 75;
          const aid = artistIds[aIdx];
          const g1 = genres[aIdx % genres.length];
          const g2 = genres[(aIdx + 3) % genres.length];
          const mood = moods[t % moods.length];
          const bpm = 75 + (t % 90);
          const energy = Number((0.15 + ((t * 37) % 80) / 100).toFixed(2));
          const chill = Number((1 - energy * 0.85).toFixed(2));
          const tempoBucket = bpm < 90 ? 'slow' : bpm < 118 ? 'mid' : bpm < 142 ? 'upbeat' : 'fast';
          const createdAt = isoDaysAgo(t % 120);

          insTrack.run(
            tid,
            env.rootId,
            `bench/${tid}.mp3`,
            `Scale Track ${t}`,
            aid,
            `Scale Artist ${aIdx}`,
            albumIds[alIdx],
            `Scale Album ${alIdx}`,
            2000 + (alIdx % 26),
            g1,
            JSON.stringify([g1, g2]),
            bpm,
            mood,
            180 + (t % 120),
            320,
            44100,
            'audio/mpeg',
            4_500_000,
            1000,
            `etag-${t}`,
            createdAt,
            createdAt
          );
          insTa.run(tid, aid, 0);
          if (t % 7 === 0) {
            insTa.run(tid, artistIds[(aIdx + 1) % 75], 1);
          }
          insFeat.run(tid, bpm, energy, chill, tempoBucket, JSON.stringify([mood.toLowerCase()]), now);
          trackIds.push(tid);
        }

        // Seed 2,400 realistic play events, 360 likes, and 24 playlists across 12 users
        const insPlayStmt = env.db.prepare(`
          INSERT INTO play_events (
            user_id, track_id, listened_sec, duration_played_sec, played_ms,
            completed, skipped, is_fast_skip, source_context, local_hour, played_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const insLike = env.db.prepare(
          'INSERT OR IGNORE INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)'
        );
        const insPl = env.db.prepare(
          'INSERT INTO playlists (id, user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        );
        const insPlTrack = env.db.prepare(
          'INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?)'
        );

        for (let uIdx = 0; uIdx < users.length; uIdx++) {
          const u = users[uIdx];
          // Each user has preferred taste pockets (overlapping with neighbors for CF!)
          const baseOffset = (uIdx % 4) * 200;

          for (let s = 0; s < 25; s++) {
            const sessionStartDaysAgo = 1 + (s * 3) + rand();
            const localHour = (8 + (s + uIdx * 3) % 16) % 24;
            for (let k = 0; k < 8; k++) {
              const tIdx = (baseOffset + randInt(320)) % 1500;
              const isFastSkip = k === 7 && s % 3 === 0 ? 1 : 0;
              const listenedSec = isFastSkip ? 3 : 190;
              const playedAt = isoDaysAgo(sessionStartDaysAgo, k * 3 * 60_000);
              insPlayStmt.run(
                u.id,
                trackIds[tIdx],
                listenedSec,
                listenedSec,
                listenedSec * 1000,
                isFastSkip ? 0 : 1,
                isFastSkip,
                isFastSkip,
                k % 2 === 0 ? 'home' : 'radio',
                localHour,
                playedAt
              );
            }
          }

          for (let l = 0; l < 30; l++) {
            const tIdx = (baseOffset + randInt(260)) % 1500;
            insLike.run(u.id, trackIds[tIdx], isoDaysAgo(2 + l));
          }

          for (let p = 0; p < 2; p++) {
            const plId = `pl-${uIdx}-${p}`;
            insPl.run(plId, u.id, `User ${uIdx} Mix ${p}`, '', now, now);
            for (let pos = 0; pos < 16; pos++) {
              const tIdx = (baseOffset + p * 80 + randInt(120)) % 1500;
              insPlTrack.run(plId, trackIds[tIdx], pos, now);
            }
          }
        }
      });
      seedTx();

      const rebuildStart = performance.now();
      env.materializer.rebuildAllSync();
      const rebuildMs = performance.now() - rebuildStart;

      const benchUser = users[1];

      // Measure uncached /home
      const t0 = performance.now();
      const uncached = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false&refresh=true', {
        token: benchUser.accessToken,
      });
      const uncachedMs = performance.now() - t0;

      assert.equal(uncached.status, 200);
      assert.equal(uncached.json.meta.cached, false);
      assert.equal(uncached.json.quickPicks.length, 8);
      assert.equal(uncached.json.recommendedTracks.length, 20);
      assert.ok(uncached.json.madeForYou.length >= 3);
      assert.ok(
        uncachedMs < 400,
        `Uncached /home at 1,500 tracks took ${uncachedMs.toFixed(1)}ms (budget < 400ms; rebuild=${rebuildMs.toFixed(1)}ms)`
      );

      // Measure cached /home
      const t1 = performance.now();
      const cached = await env.req('GET', '/api/v1/recommendations/home?includeExternal=false', {
        token: benchUser.accessToken,
      });
      const cachedMs = performance.now() - t1;

      assert.equal(cached.status, 200);
      assert.equal(cached.json.meta.cached, true);
      assert.ok(
        cachedMs < 50,
        `Cached /home at 1,500 tracks took ${cachedMs.toFixed(1)}ms (budget < 50ms)`
      );
      t.diagnostic(
        `Benchmark (1,500 tracks, 12 users): rebuildAllSync=${rebuildMs.toFixed(1)}ms, uncached /home=${uncachedMs.toFixed(1)}ms, cached /home=${cachedMs.toFixed(1)}ms`
      );
    } finally {
      await env.cleanup();
    }
  });
});
