import { Router } from 'express';
import { z } from 'zod';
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

const recordPlaySchema = z.object({
  trackId: z.string().min(1),
  listenedSec: z.number().finite().min(0).max(86400),
  playedAt: z.string().datetime().optional(),
});

const statsQuerySchema = z.object({
  range: z.enum(['7d', '30d', 'all']).default('30d'),
});

export function createUserRouter(db: SqliteDb) {
  const router = Router();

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
      const track = db.prepare('SELECT id FROM tracks WHERE id = ?').get(req.params.trackId);
      if (!track) throw Errors.notFound('Track not found');
      db.prepare('INSERT OR IGNORE INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)')
        .run(req.user!.id, req.params.trackId, new Date().toISOString());
      res.status(204).end();
    })
  );

  router.delete(
    '/likes/:trackId',
    asyncHandler(async (req, res) => {
      db.prepare('DELETE FROM likes WHERE user_id = ? AND track_id = ?')
        .run(req.user!.id, req.params.trackId);
      res.status(204).end();
    })
  );

  router.get(
    '/playlists',
    asyncHandler(async (req, res) => {
      const rows = db
        .prepare(`
          SELECT p.id, p.name, p.description, p.cover_hash, p.created_at, p.updated_at,
                 COUNT(pt.track_id) AS track_count
          FROM playlists p
          LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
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
                   t.cover_hash, t.is_available, t.updated_at,
                   CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
            FROM playlist_tracks pt
            JOIN tracks t ON t.id = pt.track_id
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
        .prepare('SELECT COUNT(*) AS cnt FROM playlist_tracks WHERE playlist_id = ?')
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
      res.json({ id: playlist.id, trackCount, updatedAt: now });
    })
  );

  router.post(
    '/plays',
    asyncHandler(async (req, res) => {
      const body = recordPlaySchema.parse(req.body);
      const track = db
        .prepare('SELECT id, duration_sec FROM tracks WHERE id = ?')
        .get(body.trackId) as { id: string; duration_sec: number } | undefined;
      if (!track) throw Errors.notFound('Track not found');

      const maxAllowed = track.duration_sec > 0 ? track.duration_sec * 1.5 : 86400;
      const clampedSec = Math.min(body.listenedSec, maxAllowed);
      const playedAt = body.playedAt ?? new Date().toISOString();

      db.prepare(`
        INSERT INTO play_events (user_id, track_id, listened_sec, played_at)
        VALUES (?, ?, ?, ?)
      `).run(req.user!.id, body.trackId, clampedSec, playedAt);

      res.status(201).json({ success: true });
    })
  );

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
          WHERE pe.user_id = ? ${timeFilter}
        `)
        .get(...params) as { play_count: number; total_sec: number };

      const topTracks = db
        .prepare(`
          SELECT t.id, t.title, t.artist_name, t.cover_hash,
                 COUNT(*) AS play_count, COALESCE(SUM(pe.listened_sec), 0) AS listened_sec
          FROM play_events pe
          JOIN tracks t ON t.id = pe.track_id
          WHERE pe.user_id = ? ${timeFilter}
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
          SELECT ar.id, ar.name, COUNT(*) AS play_count,
                 COALESCE(SUM(pe.listened_sec), 0) AS listened_sec
          FROM play_events pe
          JOIN tracks t ON t.id = pe.track_id
          JOIN artists ar ON ar.id = t.artist_id
          WHERE pe.user_id = ? ${timeFilter}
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
