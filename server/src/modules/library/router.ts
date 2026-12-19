import { Router } from 'express';
import { z } from 'zod';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';

const tracksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
  sort: z.enum(['title', 'recent', 'added']).default('title'),
  artistId: z.string().optional(),
  albumId: z.string().optional(),
  likedOnly: z.enum(['true', 'false']).default('false'),
});

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
  artistId: z.string().optional(),
});

const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(120),
  types: z.string().default('tracks,albums,artists'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

function decodeOffsetCursor(cursor?: string): number {
  if (!cursor) return 0;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

function encodeOffsetCursor(offset: number): string {
  return Buffer.from(String(offset), 'utf8').toString('base64url');
}

function toFtsQuery(input: string): string {
  const tokens = input
    .replace(/["'*():^~]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

export interface TrackRow {
  id: string;
  title: string;
  artist_id: string;
  artist_name: string;
  album_id: string;
  album_title: string;
  track_number: number | null;
  disc_number: number | null;
  year: number | null;
  genre: string | null;
  duration_sec: number;
  bitrate_kbps: number | null;
  sample_rate: number | null;
  mime_type: string;
  file_size: number;
  content_etag: string;
  cover_hash: string | null;
  is_available: number;
  updated_at: string;
  is_liked?: number;
}

export function formatTrack(row: TrackRow) {
  return {
    id: row.id,
    title: row.title,
    artistId: row.artist_id,
    artistName: row.artist_name,
    albumId: row.album_id,
    albumTitle: row.album_title,
    trackNumber: row.track_number,
    discNumber: row.disc_number,
    year: row.year,
    genre: row.genre,
    durationSec: row.duration_sec,
    bitrateKbps: row.bitrate_kbps,
    sampleRate: row.sample_rate,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    contentEtag: row.content_etag,
    coverHash: row.cover_hash,
    isAvailable: row.is_available === 1,
    isLiked: Boolean(row.is_liked),
    updatedAt: row.updated_at,
  };
}

export function createLibraryRouter(config: AppConfig, db: SqliteDb) {
  const router = Router();

  router.get(
    '/tracks',
    asyncHandler(async (req, res) => {
      const q = tracksQuerySchema.parse(req.query);
      const offset = decodeOffsetCursor(q.cursor);
      const userId = req.user!.id;

      const conditions: string[] = ['t.is_available = 1'];
      const params: unknown[] = [userId];

      if (q.artistId) {
        conditions.push('t.artist_id = ?');
        params.push(q.artistId);
      }
      if (q.albumId) {
        conditions.push('t.album_id = ?');
        params.push(q.albumId);
      }
      if (q.likedOnly === 'true') {
        conditions.push('l.track_id IS NOT NULL');
      }

      const orderBy =
        q.sort === 'added'
          ? 't.created_at DESC, t.id ASC'
          : q.sort === 'recent'
            ? 't.updated_at DESC, t.id ASC'
            : 't.title COLLATE NOCASE ASC, t.id ASC';

      const sql = `
        SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
               t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
               t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
               t.cover_hash, t.is_available, t.updated_at,
               CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
        FROM tracks t
        LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
        WHERE ${conditions.join(' AND ')}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?
      `;

      const rows = db.prepare(sql).all(...params, q.limit + 1, offset) as TrackRow[];
      const hasMore = rows.length > q.limit;
      const items = (hasMore ? rows.slice(0, q.limit) : rows).map(formatTrack);

      res.json({
        items,
        nextCursor: hasMore ? encodeOffsetCursor(offset + q.limit) : null,
      });
    })
  );

  router.get(
    '/tracks/:id',
    asyncHandler(async (req, res) => {
      const row = db
        .prepare(`
          SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                 t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                 t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                 t.cover_hash, t.is_available, t.updated_at,
                 CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
          FROM tracks t
          LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
          WHERE t.id = ?
        `)
        .get(req.user!.id, req.params.id) as TrackRow | undefined;

      if (!row) throw Errors.notFound('Track not found');
      res.json(formatTrack(row));
    })
  );

  router.get(
    '/albums',
    asyncHandler(async (req, res) => {
      const q = listQuerySchema.parse(req.query);
      const offset = decodeOffsetCursor(q.cursor);
      const params: unknown[] = [];
      let where = 'HAVING track_count > 0';
      let joinCond = 't.album_id = al.id AND t.is_available = 1';
      if (q.artistId) {
        joinCond += ' AND t.artist_id = ?';
        params.push(q.artistId);
      }

      const rows = db
        .prepare(`
          SELECT al.id, al.title, al.album_artist, al.year, al.cover_hash, al.updated_at,
                 COUNT(t.id) AS track_count,
                 COALESCE(SUM(t.duration_sec), 0) AS total_duration_sec
          FROM albums al
          JOIN tracks t ON ${joinCond}
          GROUP BY al.id
          ${where}
          ORDER BY al.title COLLATE NOCASE ASC, al.id ASC
          LIMIT ? OFFSET ?
        `)
        .all(...params, q.limit + 1, offset) as Array<{
        id: string;
        title: string;
        album_artist: string;
        year: number | null;
        cover_hash: string | null;
        updated_at: string;
        track_count: number;
        total_duration_sec: number;
      }>;

      const hasMore = rows.length > q.limit;
      const items = (hasMore ? rows.slice(0, q.limit) : rows).map((r) => ({
        id: r.id,
        title: r.title,
        albumArtist: r.album_artist,
        year: r.year,
        coverHash: r.cover_hash,
        trackCount: r.track_count,
        totalDurationSec: r.total_duration_sec,
        updatedAt: r.updated_at,
      }));

      res.json({
        items,
        nextCursor: hasMore ? encodeOffsetCursor(offset + q.limit) : null,
      });
    })
  );

  router.get(
    '/albums/:id',
    asyncHandler(async (req, res) => {
      const album = db
        .prepare('SELECT id, title, album_artist, year, cover_hash, updated_at FROM albums WHERE id = ?')
        .get(req.params.id) as
        | {
            id: string;
            title: string;
            album_artist: string;
            year: number | null;
            cover_hash: string | null;
            updated_at: string;
          }
        | undefined;
      if (!album) throw Errors.notFound('Album not found');

      const tracks = (
        db
          .prepare(`
            SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                   t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                   t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                   t.cover_hash, t.is_available, t.updated_at,
                   CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
            FROM tracks t
            LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
            WHERE t.album_id = ? AND t.is_available = 1
            ORDER BY COALESCE(t.disc_number, 1) ASC, COALESCE(t.track_number, 9999) ASC, t.title COLLATE NOCASE ASC
          `)
          .all(req.user!.id, album.id) as TrackRow[]
      ).map(formatTrack);

      res.json({
        id: album.id,
        title: album.title,
        albumArtist: album.album_artist,
        year: album.year,
        coverHash: album.cover_hash,
        trackCount: tracks.length,
        totalDurationSec: tracks.reduce((sum, t) => sum + t.durationSec, 0),
        updatedAt: album.updated_at,
        tracks,
      });
    })
  );

  router.get(
    '/artists',
    asyncHandler(async (req, res) => {
      const q = listQuerySchema.parse(req.query);
      const offset = decodeOffsetCursor(q.cursor);

      const rows = db
        .prepare(`
          SELECT ar.id, ar.name, ar.thumb_url, ar.banner_url, ar.genre, ar.updated_at,
                 COUNT(DISTINCT t.album_id) AS album_count,
                 COUNT(t.id) AS track_count
          FROM artists ar
          JOIN tracks t ON t.artist_id = ar.id AND t.is_available = 1
          GROUP BY ar.id
          HAVING track_count > 0
          ORDER BY ar.name COLLATE NOCASE ASC, ar.id ASC
          LIMIT ? OFFSET ?
        `)
        .all(q.limit + 1, offset) as Array<{
        id: string;
        name: string;
        thumb_url: string | null;
        banner_url: string | null;
        genre: string | null;
        updated_at: string;
        album_count: number;
        track_count: number;
      }>;

      const hasMore = rows.length > q.limit;
      const items = (hasMore ? rows.slice(0, q.limit) : rows).map((r) => ({
        id: r.id,
        name: r.name,
        thumbUrl: r.thumb_url,
        bannerUrl: r.banner_url,
        genre: r.genre,
        albumCount: r.album_count,
        trackCount: r.track_count,
        updatedAt: r.updated_at,
      }));

      res.json({
        items,
        nextCursor: hasMore ? encodeOffsetCursor(offset + q.limit) : null,
      });
    })
  );

  router.get(
    '/artists/:id',
    asyncHandler(async (req, res) => {
      const artist = db
        .prepare(
          'SELECT id, name, bio_en, bio_ru, banner_url, thumb_url, genre, updated_at FROM artists WHERE id = ?'
        )
        .get(req.params.id) as
        | {
            id: string;
            name: string;
            bio_en: string | null;
            bio_ru: string | null;
            banner_url: string | null;
            thumb_url: string | null;
            genre: string | null;
            updated_at: string;
          }
        | undefined;
      if (!artist) throw Errors.notFound('Artist not found');

      const albums = db
        .prepare(`
          SELECT al.id, al.title, al.album_artist, al.year, al.cover_hash, al.updated_at,
                 COUNT(t.id) AS track_count,
                 COALESCE(SUM(t.duration_sec), 0) AS total_duration_sec
          FROM albums al
          JOIN tracks t ON t.album_id = al.id AND t.artist_id = ? AND t.is_available = 1
          GROUP BY al.id
          ORDER BY COALESCE(al.year, 0) DESC, al.title COLLATE NOCASE ASC
        `)
        .all(artist.id) as Array<{
        id: string;
        title: string;
        album_artist: string;
        year: number | null;
        cover_hash: string | null;
        updated_at: string;
        track_count: number;
        total_duration_sec: number;
      }>;

      const tracks = (
        db
          .prepare(`
            SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                   t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                   t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                   t.cover_hash, t.is_available, t.updated_at,
                   CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
            FROM tracks t
            LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
            WHERE t.artist_id = ? AND t.is_available = 1
            ORDER BY t.album_title COLLATE NOCASE ASC, COALESCE(t.track_number, 9999) ASC, t.title COLLATE NOCASE ASC
          `)
          .all(req.user!.id, artist.id) as TrackRow[]
      ).map(formatTrack);

      res.json({
        id: artist.id,
        name: artist.name,
        bioEn: artist.bio_en,
        bioRu: artist.bio_ru,
        bannerUrl: artist.banner_url,
        thumbUrl: artist.thumb_url,
        genre: artist.genre,
        updatedAt: artist.updated_at,
        albums: albums.map((r) => ({
          id: r.id,
          title: r.title,
          albumArtist: r.album_artist,
          year: r.year,
          coverHash: r.cover_hash,
          trackCount: r.track_count,
          totalDurationSec: r.total_duration_sec,
          updatedAt: r.updated_at,
        })),
        tracks,
      });
    })
  );

  router.get(
    '/artists/:id/info',
    asyncHandler(async (req, res) => {
      const artist = db
        .prepare(
          'SELECT id, name, bio_en, bio_ru, banner_url, thumb_url, genre, info_synced_at FROM artists WHERE id = ?'
        )
        .get(req.params.id) as
        | {
            id: string;
            name: string;
            bio_en: string | null;
            bio_ru: string | null;
            banner_url: string | null;
            thumb_url: string | null;
            genre: string | null;
            info_synced_at: string | null;
          }
        | undefined;
      if (!artist) throw Errors.notFound('Artist not found');

      if (!artist.info_synced_at) {
        try {
          const url = new URL('https://www.theaudiodb.com/api/v1/json/2/search.php');
          url.searchParams.set('s', artist.name);
          const upstream = await fetch(url.toString(), {
            signal: AbortSignal.timeout(config.upstreamTimeoutMs),
          });
          if (upstream.ok) {
            const data = (await upstream.json()) as {
              artists?: Array<{
                strArtist?: string;
                strArtistFanart?: string;
                strArtistBanner?: string;
                strArtistWideThumb?: string;
                strArtistThumb?: string;
                strBiographyEN?: string;
                strBiographyRU?: string;
                strGenre?: string;
              }>;
            };
            const list = data.artists ?? [];
            const match =
              list.find((a) => a.strArtist?.toLowerCase() === artist.name.toLowerCase()) ?? list[0];
            const nowIso = new Date().toISOString();
            const banner =
              match?.strArtistFanart ?? match?.strArtistBanner ?? match?.strArtistWideThumb ?? null;
            const thumb = match?.strArtistThumb ?? null;
            const bioEn = match?.strBiographyEN ?? null;
            const bioRu = match?.strBiographyRU ?? null;
            const genre = match?.strGenre ?? null;

            db.prepare(`
              UPDATE artists
              SET banner_url = ?, thumb_url = ?, bio_en = ?, bio_ru = ?, genre = ?, info_synced_at = ?, updated_at = ?
              WHERE id = ?
            `).run(banner, thumb, bioEn, bioRu, genre, nowIso, nowIso, artist.id);

            res.json({
              id: artist.id,
              name: artist.name,
              bannerUrl: banner,
              thumbUrl: thumb,
              bioEn,
              bioRu,
              genre,
            });
            return;
          }
        } catch (err) {
          console.error('Artist metadata fetch failed:', (err as Error).message);
        }
      }

      res.json({
        id: artist.id,
        name: artist.name,
        bannerUrl: artist.banner_url,
        thumbUrl: artist.thumb_url,
        bioEn: artist.bio_en,
        bioRu: artist.bio_ru,
        genre: artist.genre,
      });
    })
  );

  router.get(
    '/search',
    asyncHandler(async (req, res) => {
      const q = searchQuerySchema.parse(req.query);
      const wanted = new Set(q.types.split(',').map((t) => t.trim()));
      const ftsQuery = toFtsQuery(q.q);
      const likePattern = `%${q.q}%`;

      const tracks =
        wanted.has('tracks') && ftsQuery
          ? (
              db
                .prepare(`
                  SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                         t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                         t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                         t.cover_hash, t.is_available, t.updated_at,
                         CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
                  FROM tracks_fts fts
                  JOIN tracks t ON t.rowid = fts.rowid
                  LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
                  WHERE tracks_fts MATCH ? AND t.is_available = 1
                  ORDER BY bm25(tracks_fts)
                  LIMIT ?
                `)
                .all(req.user!.id, ftsQuery, q.limit) as TrackRow[]
            ).map(formatTrack)
          : [];

      const albums = wanted.has('albums')
        ? (
            db
              .prepare(`
                SELECT al.id, al.title, al.album_artist, al.year, al.cover_hash, al.updated_at,
                       COUNT(t.id) AS track_count,
                       COALESCE(SUM(t.duration_sec), 0) AS total_duration_sec
                FROM albums al
                JOIN tracks t ON t.album_id = al.id AND t.is_available = 1
                WHERE al.title LIKE ? OR al.album_artist LIKE ?
                GROUP BY al.id
                ORDER BY al.title COLLATE NOCASE ASC
                LIMIT ?
              `)
              .all(likePattern, likePattern, q.limit) as Array<{
              id: string;
              title: string;
              album_artist: string;
              year: number | null;
              cover_hash: string | null;
              updated_at: string;
              track_count: number;
              total_duration_sec: number;
            }>
          ).map((r) => ({
            id: r.id,
            title: r.title,
            albumArtist: r.album_artist,
            year: r.year,
            coverHash: r.cover_hash,
            trackCount: r.track_count,
            totalDurationSec: r.total_duration_sec,
            updatedAt: r.updated_at,
          }))
        : [];

      const artists = wanted.has('artists')
        ? (
            db
              .prepare(`
                SELECT ar.id, ar.name, ar.thumb_url, ar.banner_url, ar.genre, ar.updated_at,
                       COUNT(DISTINCT t.album_id) AS album_count,
                       COUNT(t.id) AS track_count
                FROM artists ar
                JOIN tracks t ON t.artist_id = ar.id AND t.is_available = 1
                WHERE ar.name LIKE ?
                GROUP BY ar.id
                ORDER BY ar.name COLLATE NOCASE ASC
                LIMIT ?
              `)
              .all(likePattern, q.limit) as Array<{
              id: string;
              name: string;
              thumb_url: string | null;
              banner_url: string | null;
              genre: string | null;
              updated_at: string;
              album_count: number;
              track_count: number;
            }>
          ).map((r) => ({
            id: r.id,
            name: r.name,
            thumbUrl: r.thumb_url,
            bannerUrl: r.banner_url,
            genre: r.genre,
            albumCount: r.album_count,
            trackCount: r.track_count,
            updatedAt: r.updated_at,
          }))
        : [];

      res.json({ tracks, albums, artists });
    })
  );

  router.get(
    '/sync',
    asyncHandler(async (req, res) => {
      const since = typeof req.query.since === 'string' ? req.query.since : '1970-01-01T00:00:00.000Z';
      const userId = req.user!.id;
      const serverTime = new Date().toISOString();

      const tracks = (
        db
          .prepare(`
            SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                   t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                   t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                   t.cover_hash, t.is_available, t.updated_at,
                   CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
            FROM tracks t
            LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
            WHERE t.updated_at > ?
            ORDER BY t.updated_at ASC
          `)
          .all(userId, since) as TrackRow[]
      ).map(formatTrack);

      const likes = (
        db.prepare('SELECT track_id FROM likes WHERE user_id = ?').all(userId) as Array<{
          track_id: string;
        }>
      ).map((r) => r.track_id);

      const playlists = db
        .prepare(`
          SELECT p.id, p.name, p.description, p.cover_hash, p.created_at, p.updated_at,
                 COUNT(pt.track_id) AS track_count
          FROM playlists p
          LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
          WHERE p.user_id = ?
          GROUP BY p.id
          ORDER BY p.updated_at DESC
        `)
        .all(userId) as Array<{
        id: string;
        name: string;
        description: string;
        cover_hash: string | null;
        created_at: string;
        updated_at: string;
        track_count: number;
      }>;

      res.json({
        serverTime,
        tracks,
        likes,
        playlists: playlists.map((p) => ({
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

  return router;
}
