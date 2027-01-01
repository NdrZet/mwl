import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { generateId } from '../../utils/crypto';
import { formatTrack, TrackRow } from '../library/router';

const createPlaylistSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).default(''),
});

const updatePlaylistSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).optional(),
});

const replacePlaylistTracksSchema = z.object({
  trackIds: z.array(z.string().min(1)).max(5000),
});

const appendPlaylistTracksSchema = z
  .object({
    trackId: z.string().min(1).optional(),
    trackIds: z.array(z.string().min(1)).min(1).max(500).optional(),
  })
  .refine((d) => Boolean(d.trackId || (d.trackIds && d.trackIds.length > 0)), {
    message: 'trackId or trackIds is required',
  });

export interface UserActivityEvent {
  kind: 'play' | 'like' | 'unlike' | 'playlist' | 'feedback' | 'preferences' | 'event';
  trackId?: string;
  listenedSec?: number;
  durationSec?: number;
  completed?: boolean;
  skipped?: boolean;
  isFastSkip?: boolean;
  playedAt?: string;
  localHour?: number | null;
}

export type UserActivityCallback = (userId: string, event: UserActivityEvent) => void;

function notifyUserActivity(
  callback: UserActivityCallback | undefined,
  userId: string,
  event: UserActivityEvent
): void {
  if (!callback) return;
  try {
    callback(userId, event);
  } catch (err) {
    console.warn('[UserActivity] hook failed:', (err as Error).message);
  }
}

export const recordPlaySchema = z
  .object({
    trackId: z.string().min(1).optional(),
    listenedSec: z.number().finite().min(0).max(86400).optional(),
    durationPlayedSec: z.number().finite().min(0).max(86400).optional(),
    playedMs: z.number().finite().min(0).max(86_400_000).optional(),
    completed: z.boolean().optional(),
    skipped: z.boolean().optional(),
    sourceContext: z.string().trim().max(120).optional(),
    playedAt: z.string().datetime().optional(),
    sessionId: z.string().trim().min(1).max(120).optional(),
    localHour: z.coerce.number().int().min(0).max(23).nullable().optional(),
    provider: z.enum(['deezer', 'itunes']).optional(),
    externalId: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
    artistName: z.string().trim().max(200).optional(),
    trackTitle: z.string().trim().max(300).optional(),
    genre: z.string().trim().max(120).optional(),
  })
  .refine((d) => Boolean(d.trackId || (d.provider && d.externalId)), {
    message: 'trackId (or provider + externalId) is required',
  });

const statsQuerySchema = z.object({
  range: z.enum(['7d', '30d', 'all']).default('30d'),
});

const MAX_FUTURE_SKEW_MS = 5 * 60_000;

function readCachedExternalMeta(
  db: SqliteDb,
  provider: string,
  externalId: string
): { artist?: string; title?: string; genre?: string } | null {
  try {
    const row = db
      .prepare('SELECT payload_json FROM external_cache WHERE cache_key = ?')
      .get(`discover:track:${provider}:${externalId}`) as { payload_json: string } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.payload_json) as {
      artist?: unknown;
      title?: unknown;
      genre?: unknown;
    };
    return {
      artist: typeof parsed.artist === 'string' ? parsed.artist : undefined,
      title: typeof parsed.title === 'string' ? parsed.title : undefined,
      genre: typeof parsed.genre === 'string' ? parsed.genre : undefined,
    };
  } catch {
    return null;
  }
}

export function createRecordPlayHandler(db: SqliteDb, onUserActivity?: UserActivityCallback) {
  return asyncHandler(async (req, res) => {
    const body = recordPlaySchema.parse(req.body);
    const rawSec =
      body.durationPlayedSec ??
      body.listenedSec ??
      (body.playedMs !== undefined ? body.playedMs / 1000 : 0);
    if (!Number.isFinite(rawSec) || rawSec <= 0) {
      throw Errors.validation('Play duration must be greater than 0 seconds');
    }

    const nowMs = Date.now();
    let playedAtIso = new Date(nowMs).toISOString();
    if (body.playedAt) {
      const parsedMs = Date.parse(body.playedAt);
      if (!Number.isFinite(parsedMs)) {
        throw Errors.validation('Invalid playedAt timestamp');
      }
      if (parsedMs > nowMs + MAX_FUTURE_SKEW_MS) {
        throw Errors.validation('playedAt cannot be more than 5 minutes in the future');
      }
      playedAtIso = new Date(parsedMs).toISOString();
    }

    const localHour = body.localHour ?? null;

    let effectiveTrackId = body.trackId ?? '';
    const extMatch = body.trackId
      ? /^ext:(deezer|itunes):([a-zA-Z0-9_-]{1,64})$/.exec(body.trackId)
      : null;
    const extProvider = extMatch?.[1] ?? (!body.trackId ? body.provider : undefined);
    const extId = extMatch?.[2] ?? (!body.trackId ? body.externalId : undefined);

    if (extProvider && extId) {
      const link = db
        .prepare(`
          SELECT l.track_id
          FROM external_track_links l
          JOIN tracks t ON t.id = l.track_id AND t.is_available = 1
          WHERE l.provider = ? AND l.external_id = ?
        `)
        .get(extProvider, extId) as { track_id: string } | undefined;
      if (!link) {
        const clampedExtSec = Math.min(rawSec, 86400);
        const extCompleted = Boolean(body.completed);
        const extSkipped = Boolean(body.skipped) || (!extCompleted && clampedExtSec < 15);
        const cachedMeta =
          !body.artistName || !body.trackTitle || !body.genre
            ? readCachedExternalMeta(db, extProvider, extId)
            : null;

        db.prepare(`
          INSERT INTO external_play_events (
            user_id, provider, external_id, artist_name, track_title, genre,
            listened_sec, completed, skipped, source_context, played_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          req.user!.id,
          extProvider,
          extId,
          body.artistName ?? cachedMeta?.artist ?? null,
          body.trackTitle ?? cachedMeta?.title ?? null,
          body.genre ?? cachedMeta?.genre ?? null,
          clampedExtSec,
          extCompleted ? 1 : 0,
          extSkipped ? 1 : 0,
          body.sourceContext ?? null,
          playedAtIso
        );

        notifyUserActivity(onUserActivity, req.user!.id, {
          kind: 'play',
          listenedSec: clampedExtSec,
          completed: extCompleted,
          skipped: extSkipped,
          isFastSkip: !extCompleted && clampedExtSec < 10,
          playedAt: playedAtIso,
          localHour,
        });

        res.status(204).end();
        return;
      }
      effectiveTrackId = link.track_id;
    }

    const track = db
      .prepare('SELECT id, duration_sec FROM tracks WHERE id = ?')
      .get(effectiveTrackId) as { id: string; duration_sec: number } | undefined;
    if (!track) throw Errors.notFound('Track not found');

    const duration = track.duration_sec;
    const maxAllowed = duration > 0 ? Math.max(duration * 1.5, 60) : 86400;
    const clampedSec = Math.min(rawSec, maxAllowed);
    const playedMs = Math.round(
      body.playedMs !== undefined ? Math.min(body.playedMs, maxAllowed * 1000) : clampedSec * 1000
    );
    const completed = Boolean(body.completed) || (duration > 0 && clampedSec >= duration * 0.8);
    const isFastSkip =
      !completed &&
      (Boolean(body.skipped) || (clampedSec > 0 && clampedSec < 10)) &&
      clampedSec < Math.min(10, duration > 0 ? duration * 0.25 : 10);
    const skipped =
      Boolean(body.skipped) ||
      (!completed && clampedSec < Math.min(25, duration > 0 ? duration * 0.3 : 25));

    const info = db
      .prepare(`
        INSERT INTO play_events (
          user_id, track_id, listened_sec, duration_played_sec, played_ms,
          completed, skipped, is_fast_skip, source_context, session_id, local_hour, played_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        req.user!.id,
        effectiveTrackId,
        clampedSec,
        clampedSec,
        playedMs,
        completed ? 1 : 0,
        skipped ? 1 : 0,
        isFastSkip ? 1 : 0,
        body.sourceContext ?? null,
        body.sessionId ?? null,
        localHour,
        playedAtIso
      );

    notifyUserActivity(onUserActivity, req.user!.id, {
      kind: 'play',
      trackId: effectiveTrackId,
      listenedSec: clampedSec,
      durationSec: duration,
      completed,
      skipped,
      isFastSkip,
      playedAt: playedAtIso,
      localHour,
    });

    res.status(201).json({
      success: true,
      id: Number(info.lastInsertRowid),
      completed,
      skipped,
      isFastSkip,
      listenedSec: clampedSec,
      playedMs,
      playedAt: playedAtIso,
    });
  });
}

export function createPlayEventsLimiter(config: AppConfig) {
  return rateLimit({
    windowMs: 60_000,
    limit: config.nodeEnv === 'test' ? 5000 : 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many play events' } },
  });
}

export function createUserRouter(
  db: SqliteDb,
  config: AppConfig,
  onUserActivity?: UserActivityCallback
) {
  const router = Router();
  const playLimiter = createPlayEventsLimiter(config);

  router.get(
    '/likes',
    asyncHandler(async (req, res) => {
      const rows = db
        .prepare('SELECT track_id FROM likes WHERE user_id = ? ORDER BY created_at DESC')
        .all(req.user!.id) as Array<{ track_id: string }>;
      res.json({ trackIds: rows.map((r) => r.track_id) });
    })
  );

  router.put(
    '/likes/:trackId',
    asyncHandler(async (req, res) => {
      const trackId = String(req.params.trackId);
      const track = db.prepare('SELECT id FROM tracks WHERE id = ?').get(trackId);
      if (!track) throw Errors.notFound('Track not found');
      const info = db
        .prepare('INSERT OR IGNORE INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)')
        .run(req.user!.id, trackId, new Date().toISOString());
      if (info.changes > 0) {
        notifyUserActivity(onUserActivity, req.user!.id, { kind: 'like', trackId });
      }
      res.status(204).end();
    })
  );

  router.delete(
    '/likes/:trackId',
    asyncHandler(async (req, res) => {
      const trackId = String(req.params.trackId);
      const info = db
        .prepare('DELETE FROM likes WHERE user_id = ? AND track_id = ?')
        .run(req.user!.id, trackId);
      if (info.changes > 0) {
        notifyUserActivity(onUserActivity, req.user!.id, { kind: 'unlike', trackId });
      }
      res.status(204).end();
    })
  );

  router.get(
    '/playlists',
    asyncHandler(async (req, res) => {
      const rows = db
        .prepare(`
          SELECT p.id, p.name, p.description, p.cover_hash, p.created_at, p.updated_at,
                 COUNT(t.id) AS track_count
          FROM playlists p
          LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
          LEFT JOIN tracks t ON t.id = pt.track_id AND t.is_available = 1
          WHERE p.user_id = ?
          GROUP BY p.id
          ORDER BY p.updated_at DESC
        `)
        .all(req.user!.id) as Array<{
        id: string;
        name: string;
        description: string;
        cover_hash: string | null;
        created_at: string;
        updated_at: string;
        track_count: number;
      }>;

      res.json({
        items: rows.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          coverHash: p.cover_hash,
          trackCount: p.track_count,
          createdAt: p.created_at,
          updatedAt: p.updated_at,
        })),
      });
    })
  );

  router.post(
    '/playlists',
    asyncHandler(async (req, res) => {
      const body = createPlaylistSchema.parse(req.body);
      const id = generateId();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO playlists (id, user_id, name, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, req.user!.id, body.name, body.description, now, now);

      res.status(201).json({
        id,
        name: body.name,
        description: body.description,
        coverHash: null,
        trackCount: 0,
        createdAt: now,
        updatedAt: now,
      });
    })
  );

  router.get(
    '/playlists/:id',
    asyncHandler(async (req, res) => {
      const playlist = db
        .prepare('SELECT id, name, description, cover_hash, created_at, updated_at FROM playlists WHERE id = ? AND user_id = ?')
        .get(req.params.id, req.user!.id) as
        | {
            id: string;
            name: string;
            description: string;
            cover_hash: string | null;
            created_at: string;
            updated_at: string;
          }
        | undefined;
      if (!playlist) throw Errors.notFound('Playlist not found');

      const tracks = (
        db
          .prepare(`
            SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                   t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                   t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                   t.cover_hash, t.is_available, t.created_at, t.updated_at,
                   CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
            FROM playlist_tracks pt
            JOIN tracks t ON t.id = pt.track_id AND t.is_available = 1
            LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC
          `)
          .all(req.user!.id, playlist.id) as TrackRow[]
      ).map(formatTrack);

      res.json({
        id: playlist.id,
        name: playlist.name,
        description: playlist.description,
        coverHash: playlist.cover_hash,
        trackCount: tracks.length,
        createdAt: playlist.created_at,
        updatedAt: playlist.updated_at,
        tracks,
      });
    })
  );

  router.patch(
    '/playlists/:id',
    asyncHandler(async (req, res) => {
      const body = updatePlaylistSchema.parse(req.body);
      const existing = db
        .prepare('SELECT id, name, description, cover_hash, created_at FROM playlists WHERE id = ? AND user_id = ?')
        .get(req.params.id, req.user!.id) as
        | { id: string; name: string; description: string; cover_hash: string | null; created_at: string }
        | undefined;
      if (!existing) throw Errors.notFound('Playlist not found');

      const name = body.name ?? existing.name;
      const description = body.description ?? existing.description;
      const now = new Date().toISOString();

      db.prepare('UPDATE playlists SET name = ?, description = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(name, description, now, existing.id, req.user!.id);

      const countRow = db
        .prepare(`
          SELECT COUNT(t.id) AS cnt
          FROM playlist_tracks pt
          JOIN tracks t ON t.id = pt.track_id AND t.is_available = 1
          WHERE pt.playlist_id = ?
        `)
        .get(existing.id) as { cnt: number };

      res.json({
        id: existing.id,
        name,
        description,
        coverHash: existing.cover_hash,
        trackCount: countRow.cnt,
        createdAt: existing.created_at,
        updatedAt: now,
      });
    })
  );

  router.delete(
    '/playlists/:id',
    asyncHandler(async (req, res) => {
      const info = db
        .prepare('DELETE FROM playlists WHERE id = ? AND user_id = ?')
        .run(req.params.id, req.user!.id);
      if (info.changes === 0) throw Errors.notFound('Playlist not found');
      notifyUserActivity(onUserActivity, req.user!.id, { kind: 'playlist' });
      res.status(204).end();
    })
  );

  router.put(
    '/playlists/:id/tracks',
    asyncHandler(async (req, res) => {
      const body = replacePlaylistTracksSchema.parse(req.body);
      const playlist = db
        .prepare('SELECT id FROM playlists WHERE id = ? AND user_id = ?')
        .get(req.params.id, req.user!.id) as { id: string } | undefined;
      if (!playlist) throw Errors.notFound('Playlist not found');

      const uniqueIds = [...new Set(body.trackIds)];
      const deduplicatedCount = body.trackIds.length - uniqueIds.length;
      const now = new Date().toISOString();

      const replaceTx = db.transaction(() => {
        db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(playlist.id);
        const checkTrack = db.prepare('SELECT id, cover_hash FROM tracks WHERE id = ?');
        const insert = db.prepare(`
          INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
          VALUES (?, ?, ?, ?)
        `);

        let position = 0;
        let firstCover: string | null = null;
        for (const trackId of uniqueIds) {
          const t = checkTrack.get(trackId) as { id: string; cover_hash: string | null } | undefined;
          if (!t) throw Errors.validation(`Track not found: ${trackId}`);
          if (firstCover === null && t.cover_hash) firstCover = t.cover_hash;
          insert.run(playlist.id, trackId, position++, now);
        }

        db.prepare('UPDATE playlists SET cover_hash = ?, updated_at = ? WHERE id = ?')
          .run(firstCover, now, playlist.id);
        return position;
      });

      const trackCount = replaceTx();
      notifyUserActivity(onUserActivity, req.user!.id, { kind: 'playlist' });
      res.json({ id: playlist.id, trackCount, deduplicatedCount, updatedAt: now });
    })
  );

  router.post(
    '/playlists/:id/tracks',
    asyncHandler(async (req, res) => {
      const body = appendPlaylistTracksSchema.parse(req.body ?? {});
      const playlist = db
        .prepare('SELECT id, cover_hash FROM playlists WHERE id = ? AND user_id = ?')
        .get(req.params.id, req.user!.id) as { id: string; cover_hash: string | null } | undefined;
      if (!playlist) throw Errors.notFound('Playlist not found');

      const incoming = body.trackIds ?? (body.trackId ? [body.trackId] : []);
      const uniqueIds = [...new Set(incoming)];
      const now = new Date().toISOString();

      const appendTx = db.transaction(() => {
        const checkTrack = db.prepare('SELECT id, cover_hash FROM tracks WHERE id = ?');
        const existsInPl = db.prepare(
          'SELECT 1 FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?'
        );
        const maxPosRow = db
          .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_tracks WHERE playlist_id = ?')
          .get(playlist.id) as { max_pos: number };
        const insert = db.prepare(`
          INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
          VALUES (?, ?, ?, ?)
        `);

        let pos = maxPosRow.max_pos + 1;
        let addedCount = 0;
        let coverHash = playlist.cover_hash;

        for (const trackId of uniqueIds) {
          const t = checkTrack.get(trackId) as { id: string; cover_hash: string | null } | undefined;
          if (!t) throw Errors.validation(`Track not found: ${trackId}`);
          if (existsInPl.get(playlist.id, trackId)) continue;
          insert.run(playlist.id, trackId, pos++, now);
          if (!coverHash && t.cover_hash) coverHash = t.cover_hash;
          addedCount++;
        }

        if (addedCount > 0) {
          db.prepare('UPDATE playlists SET cover_hash = ?, updated_at = ? WHERE id = ?')
            .run(coverHash, now, playlist.id);
        }

        const totalRow = db
          .prepare('SELECT COUNT(*) AS cnt FROM playlist_tracks WHERE playlist_id = ?')
          .get(playlist.id) as { cnt: number };

        return { addedCount, trackCount: totalRow.cnt };
      });

      const { addedCount, trackCount } = appendTx();
      if (addedCount > 0) {
        notifyUserActivity(onUserActivity, req.user!.id, {
          kind: 'playlist',
          trackId: uniqueIds[0],
        });
      }
      res.status(200).json({ id: playlist.id, addedCount, trackCount, updatedAt: now });
    })
  );

  router.post('/plays', playLimiter, createRecordPlayHandler(db, onUserActivity));

  router.get(
    '/stats',
    asyncHandler(async (req, res) => {
      const q = statsQuerySchema.parse(req.query);
      const params: unknown[] = [req.user!.id];
      let timeFilter = '';
      if (q.range === '7d') {
        timeFilter = 'AND pe.played_at >= ?';
        params.push(new Date(Date.now() - 7 * 86_400_000).toISOString());
      } else if (q.range === '30d') {
        timeFilter = 'AND pe.played_at >= ?';
        params.push(new Date(Date.now() - 30 * 86_400_000).toISOString());
      }

      const totals = db
        .prepare(`
          SELECT COUNT(*) AS play_count, COALESCE(SUM(pe.listened_sec), 0) AS total_sec
          FROM play_events pe
          WHERE pe.user_id = ? AND COALESCE(pe.is_fast_skip, 0) = 0 ${timeFilter}
        `)
        .get(...params) as { play_count: number; total_sec: number };

      const topTracks = db
        .prepare(`
          SELECT t.id, t.title, t.artist_name, t.cover_hash,
                 COUNT(*) AS play_count, COALESCE(SUM(pe.listened_sec), 0) AS listened_sec
          FROM play_events pe
          JOIN tracks t ON t.id = pe.track_id
          WHERE pe.user_id = ? AND COALESCE(pe.is_fast_skip, 0) = 0 ${timeFilter}
          GROUP BY t.id
          ORDER BY play_count DESC, listened_sec DESC
          LIMIT 20
        `)
        .all(...params) as Array<{
        id: string;
        title: string;
        artist_name: string;
        cover_hash: string | null;
        play_count: number;
        listened_sec: number;
      }>;

      const topArtists = db
        .prepare(`
          SELECT ar.id, ar.name, COUNT(DISTINCT pe.id) AS play_count,
                 COALESCE(SUM(pe.listened_sec), 0) AS listened_sec
          FROM play_events pe
          JOIN track_artists ta ON ta.track_id = pe.track_id
          JOIN artists ar ON ar.id = ta.artist_id
          WHERE pe.user_id = ? AND COALESCE(pe.is_fast_skip, 0) = 0 ${timeFilter}
          GROUP BY ar.id
          ORDER BY play_count DESC, listened_sec DESC
          LIMIT 20
        `)
        .all(...params) as Array<{
        id: string;
        name: string;
        play_count: number;
        listened_sec: number;
      }>;

      res.json({
        range: q.range,
        playCount: totals.play_count,
        totalListenedSec: totals.total_sec,
        topTracks: topTracks.map((r) => ({
          id: r.id,
          title: r.title,
          artistName: r.artist_name,
          coverHash: r.cover_hash,
          playCount: r.play_count,
          listenedSec: r.listened_sec,
        })),
        topArtists: topArtists.map((r) => ({
          id: r.id,
          name: r.name,
          playCount: r.play_count,
          listenedSec: r.listened_sec,
        })),
      });
    })
  );

  return router;
}
