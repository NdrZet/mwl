import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { normalizeKey } from '../../utils/crypto';
import { SingleFlight } from '../../utils/http';
import { sanitizeExternalHttpsUrl } from '../../utils/paths';
import {
  buildAlbumDedupeKey,
  buildArtistDedupeKey,
  buildTrackDedupeKey,
  isFlacMimeOrPath,
  scoreSearchMatch,
} from '../../utils/search';
import { getServerSettings } from '../../utils/settings';
import type {
  DiscoverProvider,
  DiscoverService,
  ExternalAlbumDto,
  ExternalArtistDto,
  ExternalTrackDto,
} from '../discover/service';
import {
  parseFormedYear,
  sanitizeMbid,
  splitAndNormalizeTags,
  upsertArtistTags,
} from '../recommendations/enrichment';
import type { UserActivityCallback } from '../user/router';

const ARTIST_INFO_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const ARTIST_INFO_MISS_RETRY_MS = 6 * 60 * 60 * 1000;
const ALLOWED_SEARCH_TYPES = new Set(['tracks', 'albums', 'artists']);

function nonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function safeHttps(value: string | null | undefined): string | null {
  return sanitizeExternalHttpsUrl(nonEmpty(value));
}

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

const albumsQuerySchema = listQuerySchema.extend({
  sort: z.enum(['title', 'year_desc', 'year_asc', 'artist']).default('title'),
});

const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(120),
  types: z.string().default('tracks,albums,artists'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  includeExternal: z.enum(['0', '1', 'true', 'false']).default('true'),
  quality: z.enum(['any', 'flac']).optional(),
  flacOnly: z.enum(['0', '1', 'true', 'false']).optional(),
});

const resolveExternalBodySchema = z.object({
  provider: z.enum(['deezer', 'itunes']),
  externalId: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  title: z.string().trim().min(1).max(200).optional(),
  artist: z.string().trim().min(1).max(200).optional(),
  album: z.string().trim().max(200).optional(),
  coverUrl: z.string().max(1000).optional(),
  like: z.boolean().optional(),
  playlistId: z.string().min(1).max(128).optional(),
  quality: z.enum(['any', 'flac']).optional(),
});

const EXTERNAL_ENTITY_ID_RE = /^ext:(deezer|itunes):([a-zA-Z0-9_-]{1,64})$/;

export function parseExternalEntityId(
  id: string
): { provider: DiscoverProvider; externalId: string } | null {
  const m = EXTERNAL_ENTITY_ID_RE.exec(id);
  if (!m?.[1] || !m[2]) return null;
  return { provider: m[1] as DiscoverProvider, externalId: m[2] };
}

const LOSSLESS_MIMES = new Set([
  'audio/flac',
  'audio/x-flac',
  'audio/wav',
  'audio/x-wav',
  'audio/aiff',
  'audio/x-aiff',
  'audio/alac',
]);
const LOSSLESS_EXTS = new Set(['flac', 'wav', 'aiff', 'alac']);

export function computeTrackQuality(
  mimeType: string,
  relPath?: string | null,
  bitrateKbps?: number | null
): { isFlac: boolean; isLossless: boolean; qualityLabel: string | null } {
  const mime = (mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const cleanRel = (relPath ?? '').trim().toLowerCase();
  const dotIdx = cleanRel.lastIndexOf('.');
  const ext = dotIdx >= 0 ? cleanRel.slice(dotIdx + 1) : '';
  const isFlac = mime === 'audio/flac' || mime === 'audio/x-flac' || ext === 'flac';
  const isLossless = isFlac || LOSSLESS_MIMES.has(mime) || LOSSLESS_EXTS.has(ext);
  let qualityLabel: string | null = null;
  if (isFlac) {
    qualityLabel = 'FLAC';
  } else if (isLossless) {
    qualityLabel = ext ? ext.toUpperCase() : 'Lossless';
  } else if (bitrateKbps && bitrateKbps > 0) {
    qualityLabel = `${bitrateKbps} kbps`;
  } else if (ext === 'mp3' || ext === 'm4a' || ext === 'ogg' || ext === 'opus' || ext === 'aac') {
    qualityLabel = ext.toUpperCase();
  }
  return { isFlac, isLossless, qualityLabel };
}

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
  rel_path?: string;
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
  created_at: string;
  updated_at: string;
  is_liked?: number;
}

export function formatTrack(row: TrackRow) {
  const { isLossless, qualityLabel } = computeTrackQuality(
    row.mime_type,
    row.rel_path,
    row.bitrate_kbps
  );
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
    isLossless,
    qualityLabel,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function formatExternalAsUnifiedTrack(t: ExternalTrackDto) {
  const mimeType = t.isLossless
    ? 'audio/flac'
    : t.losslessAvailable
      ? 'audio/flac'
      : t.provider === 'itunes'
        ? 'audio/mp4'
        : 'audio/mpeg';
  const qualityLabel = t.isLossless ? 'FLAC' : t.isPreview ? 'Preview' : null;
  return {
    id: `ext:${t.provider}:${t.externalId}`,
    title: t.title,
    artistId: '',
    artistName: t.artistName || t.artist,
    albumId: '',
    albumTitle: t.albumTitle || t.album,
    trackNumber: null,
    discNumber: null,
    year: t.releaseYear,
    genre: t.genre,
    durationSec: t.durationSec,
    bitrateKbps: null,
    sampleRate: null,
    mimeType,
    fileSize: 0,
    contentEtag: '',
    coverHash: null,
    coverUrl: t.coverUrl,
    isAvailable: true,
    isLiked: false,
    isLossless: t.isLossless,
    qualityLabel,
    createdAt: '',
    updatedAt: '',
    isExternal: true as const,
    provider: t.provider,
    externalId: t.externalId,
    artist: t.artist,
    album: t.album,
    isPreview: t.isPreview,
    streamUrl: t.streamUrl,
    canImport: t.canImport,
    inLibrary: t.inLibrary,
    localTrackId: t.localTrackId,
    releaseYear: t.releaseYear,
    explicit: t.explicit,
    qualityTier: t.qualityTier,
    audioFormat: t.audioFormat,
    losslessAvailable: t.losslessAvailable,
  };
}

export function formatExternalAlbum(a: ExternalAlbumDto) {
  return {
    id: `ext:${a.provider}:${a.externalId}`,
    title: a.title,
    albumArtist: a.artistName,
    albumArtistId: null,
    year: a.releaseYear,
    coverHash: null,
    coverUrl: a.coverUrl,
    trackCount: a.trackCount ?? 0,
    totalDurationSec: 0,
    updatedAt: '',
    isExternal: true as const,
    provider: a.provider,
    externalId: a.externalId,
  };
}

export function formatExternalArtist(a: ExternalArtistDto) {
  return {
    id: `ext:${a.provider}:${a.externalId}`,
    name: a.name,
    thumbUrl: a.imageUrl,
    bannerUrl: null,
    genre: a.genre,
    coverHash: null,
    albumCount: 0,
    trackCount: 0,
    updatedAt: '',
    isExternal: true as const,
    provider: a.provider,
    externalId: a.externalId,
  };
}

export function createLibraryRouter(
  config: AppConfig,
  db: SqliteDb,
  discover?: DiscoverService,
  onUserActivity?: UserActivityCallback
) {
  const router = Router();
  const resolveLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.nodeEnv === 'test' ? 1000 : 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Resolve rate limit exceeded' } },
  });
  const artistInfoFlight = new SingleFlight<{
    id: string;
    name: string;
    bannerUrl: string | null;
    thumbUrl: string | null;
    bioEn: string | null;
    bioRu: string | null;
    genre: string | null;
  }>();

  router.get(
    '/tracks',
    asyncHandler(async (req, res) => {
      const q = tracksQuerySchema.parse(req.query);
      const offset = decodeOffsetCursor(q.cursor);
      const userId = req.user!.id;

      const joins: string[] = ['LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?'];
      const conditions: string[] = ['t.is_available = 1'];
      const params: unknown[] = [userId];

      if (q.artistId) {
        joins.push('JOIN track_artists ta ON ta.track_id = t.id AND ta.artist_id = ?');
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
               t.cover_hash, t.is_available, t.created_at, t.updated_at,
               CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
        FROM tracks t
        ${joins.join('\n        ')}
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
          SELECT t.id, t.rel_path, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                 t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                 t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                 t.cover_hash, t.is_available, t.created_at, t.updated_at,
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

  router.post(
    '/tracks/resolve-external',
    resolveLimiter,
    asyncHandler(async (req, res) => {
      if (!discover) {
        throw Errors.serviceUnavailable('IMPORTER_UNAVAILABLE', 'External catalog resolver is unavailable.');
      }
      const body = resolveExternalBodySchema.parse(req.body);
      const userId = req.user!.id;

      if (body.playlistId) {
        const pl = db
          .prepare('SELECT id FROM playlists WHERE id = ? AND user_id = ?')
          .get(body.playlistId, userId) as { id: string } | undefined;
        if (!pl) throw Errors.notFound('Playlist not found');
      }

      const settings = getServerSettings(db, config);
      const requireFlac =
        body.quality === 'flac' ? true : body.quality === 'any' ? false : settings.flacOnlySearch;

      const resolved = await discover.resolveExternalToLocalTrack(userId, {
        provider: body.provider,
        externalId: body.externalId,
        title: body.title,
        artist: body.artist,
        album: body.album,
        coverUrl: body.coverUrl,
        requireFlac,
      });

      if (!resolved.ok) {
        if (resolved.code === 'NOT_FOUND') {
          throw Errors.notFound(resolved.message);
        }
        throw Errors.serviceUnavailable(resolved.code, resolved.message);
      }

      const nowIso = new Date().toISOString();
      let likedInserted = false;
      let playlistAdded = false;
      const applyTx = db.transaction(() => {
        if (body.like) {
          const likeInfo = db
            .prepare('INSERT OR IGNORE INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)')
            .run(userId, resolved.localTrackId, nowIso);
          if (likeInfo.changes > 0) likedInserted = true;
        }
        if (body.playlistId) {
          const already = db
            .prepare('SELECT 1 FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?')
            .get(body.playlistId, resolved.localTrackId);
          if (!already) {
            const maxPosRow = db
              .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_tracks WHERE playlist_id = ?')
              .get(body.playlistId) as { max_pos: number };
            db.prepare(
              'INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?)'
            ).run(body.playlistId, resolved.localTrackId, maxPosRow.max_pos + 1, nowIso);
            const tCover = db
              .prepare('SELECT cover_hash FROM tracks WHERE id = ?')
              .get(resolved.localTrackId) as { cover_hash: string | null } | undefined;
            db.prepare(
              'UPDATE playlists SET cover_hash = COALESCE(cover_hash, ?), updated_at = ? WHERE id = ?'
            ).run(tCover?.cover_hash ?? null, nowIso, body.playlistId);
            playlistAdded = true;
          }
        }
      });
      applyTx();

      if (onUserActivity) {
        if (likedInserted) {
          try {
            onUserActivity(userId, { kind: 'like', trackId: resolved.localTrackId });
          } catch (err) {
            console.warn('[UserActivity] resolve-external like hook failed:', (err as Error).message);
          }
        }
        if (playlistAdded) {
          try {
            onUserActivity(userId, { kind: 'playlist', trackId: resolved.localTrackId });
          } catch (err) {
            console.warn('[UserActivity] resolve-external playlist hook failed:', (err as Error).message);
          }
        }
      }

      const row = db
        .prepare(`
          SELECT t.id, t.rel_path, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                 t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                 t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                 t.cover_hash, t.is_available, t.created_at, t.updated_at,
                 CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
          FROM tracks t
          LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
          WHERE t.id = ?
        `)
        .get(userId, resolved.localTrackId) as TrackRow | undefined;
      if (!row) throw Errors.notFound('Resolved track not found');

      res.status(resolved.existed ? 200 : 201).json({
        track: formatTrack(row),
        persisted: true,
        existed: resolved.existed,
        quality: resolved.quality,
      });
    })
  );

  router.get(
    '/albums',
    asyncHandler(async (req, res) => {
      const q = albumsQuerySchema.parse(req.query);
      const offset = decodeOffsetCursor(q.cursor);
      const params: unknown[] = [];
      const where = 'HAVING track_count > 0';
      let extraJoin = '';
      if (q.artistId) {
        extraJoin = 'JOIN track_artists ta ON ta.track_id = t.id AND ta.artist_id = ?';
        params.push(q.artistId);
      }

      const orderBy =
        q.sort === 'year_desc'
          ? 'COALESCE(al.year, 0) DESC, al.title COLLATE NOCASE ASC, al.id ASC'
          : q.sort === 'year_asc'
            ? 'CASE WHEN al.year IS NULL THEN 1 ELSE 0 END ASC, al.year ASC, al.title COLLATE NOCASE ASC, al.id ASC'
            : q.sort === 'artist'
              ? 'al.album_artist COLLATE NOCASE ASC, al.title COLLATE NOCASE ASC, al.id ASC'
              : 'al.title COLLATE NOCASE ASC, al.id ASC';

      const rows = db
        .prepare(`
          SELECT al.id, al.title, al.album_artist, al.year, al.cover_hash, al.updated_at,
                 COUNT(DISTINCT t.id) AS track_count,
                 COALESCE(SUM(t.duration_sec), 0) AS total_duration_sec
          FROM albums al
          JOIN tracks t ON t.album_id = al.id AND t.is_available = 1
          ${extraJoin}
          GROUP BY al.id
          ${where}
          ORDER BY ${orderBy}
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
      const pageRows = hasMore ? rows.slice(0, q.limit) : rows;
      const normNames = [...new Set(pageRows.map((r) => normalizeKey(r.album_artist)))];
      const artistIdByNorm = new Map<string, string>();
      if (normNames.length > 0) {
        const placeholders = normNames.map(() => '?').join(', ');
        const artistRows = db
          .prepare(`SELECT id, norm_name FROM artists WHERE norm_name IN (${placeholders})`)
          .all(...normNames) as Array<{ id: string; norm_name: string }>;
        for (const a of artistRows) {
          artistIdByNorm.set(a.norm_name, a.id);
        }
      }

      const items = pageRows.map((r) => ({
        id: r.id,
        title: r.title,
        albumArtist: r.album_artist,
        albumArtistId: artistIdByNorm.get(normalizeKey(r.album_artist)) ?? null,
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
      const rawId = String(req.params.id);
      const extRef = parseExternalEntityId(rawId);
      if (extRef) {
        if (!discover) throw Errors.notFound('Album not found');
        const detail = await discover.fetchExternalAlbumDetail(extRef.provider, extRef.externalId);
        if (!detail) throw Errors.notFound('Album not found');
        const localIds = detail.tracks
          .map((t) => t.localTrackId)
          .filter((id): id is string => Boolean(id));
        const localById = new Map<string, ReturnType<typeof formatTrack>>();
        if (localIds.length > 0) {
          const ph = localIds.map(() => '?').join(', ');
          const localRows = db
            .prepare(`
              SELECT t.id, t.rel_path, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                     t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                     t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                     t.cover_hash, t.is_available, t.created_at, t.updated_at,
                     CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
              FROM tracks t
              LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
              WHERE t.id IN (${ph}) AND t.is_available = 1
            `)
            .all(req.user!.id, ...localIds) as TrackRow[];
          for (const lr of localRows) localById.set(lr.id, formatTrack(lr));
        }
        res.json({
          ...detail,
          tracks: detail.tracks.map((t) =>
            t.localTrackId && localById.has(t.localTrackId)
              ? localById.get(t.localTrackId)!
              : formatExternalAsUnifiedTrack(t)
          ),
        });
        return;
      }

      const album = db
        .prepare('SELECT id, title, album_artist, year, cover_hash, updated_at FROM albums WHERE id = ?')
        .get(rawId) as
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

      const albumArtistRow = db
        .prepare('SELECT id FROM artists WHERE norm_name = ?')
        .get(normalizeKey(album.album_artist)) as { id: string } | undefined;

      const tracks = (
        db
          .prepare(`
            SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                   t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                   t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                   t.cover_hash, t.is_available, t.created_at, t.updated_at,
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
        albumArtistId: albumArtistRow?.id ?? null,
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
                 COUNT(DISTINCT t.id) AS track_count,
                 COALESCE(
                   (SELECT al.cover_hash
                    FROM albums al
                    JOIN tracks t2 ON t2.album_id = al.id
                    JOIN track_artists ta2 ON ta2.track_id = t2.id
                    WHERE ta2.artist_id = ar.id AND t2.is_available = 1 AND al.cover_hash IS NOT NULL
                    ORDER BY COALESCE(al.year, 0) DESC, al.title COLLATE NOCASE ASC
                    LIMIT 1),
                   (SELECT t3.cover_hash
                    FROM tracks t3
                    JOIN track_artists ta3 ON ta3.track_id = t3.id
                    WHERE ta3.artist_id = ar.id AND t3.is_available = 1 AND t3.cover_hash IS NOT NULL
                    ORDER BY COALESCE(t3.year, 0) DESC, t3.title COLLATE NOCASE ASC
                    LIMIT 1)
                 ) AS cover_hash
          FROM artists ar
          JOIN track_artists ta ON ta.artist_id = ar.id
          JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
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
        cover_hash: string | null;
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
        coverHash: r.cover_hash,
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
      const rawId = String(req.params.id);
      const extRef = parseExternalEntityId(rawId);
      if (extRef) {
        if (!discover) throw Errors.notFound('Artist not found');
        const detail = await discover.fetchExternalArtistDetail(extRef.provider, extRef.externalId);
        if (!detail) throw Errors.notFound('Artist not found');
        const localIds = detail.tracks
          .map((t) => t.localTrackId)
          .filter((id): id is string => Boolean(id));
        const localById = new Map<string, ReturnType<typeof formatTrack>>();
        if (localIds.length > 0) {
          const ph = localIds.map(() => '?').join(', ');
          const localRows = db
            .prepare(`
              SELECT t.id, t.rel_path, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                     t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                     t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                     t.cover_hash, t.is_available, t.created_at, t.updated_at,
                     CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
              FROM tracks t
              LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
              WHERE t.id IN (${ph}) AND t.is_available = 1
            `)
            .all(req.user!.id, ...localIds) as TrackRow[];
          for (const lr of localRows) localById.set(lr.id, formatTrack(lr));
        }
        res.json({
          ...detail,
          tracks: detail.tracks.map((t) =>
            t.localTrackId && localById.has(t.localTrackId)
              ? localById.get(t.localTrackId)!
              : formatExternalAsUnifiedTrack(t)
          ),
        });
        return;
      }

      const artist = db
        .prepare(
          'SELECT id, name, bio_en, bio_ru, banner_url, thumb_url, genre, updated_at FROM artists WHERE id = ?'
        )
        .get(rawId) as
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
                 COUNT(DISTINCT t.id) AS track_count,
                 COALESCE(SUM(t.duration_sec), 0) AS total_duration_sec
          FROM albums al
          JOIN tracks t ON t.album_id = al.id AND t.is_available = 1
          JOIN track_artists ta ON ta.track_id = t.id AND ta.artist_id = ?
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
                   t.cover_hash, t.is_available, t.created_at, t.updated_at,
                   CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
            FROM tracks t
            JOIN track_artists ta ON ta.track_id = t.id AND ta.artist_id = ?
            LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
            WHERE t.is_available = 1
            ORDER BY t.album_title COLLATE NOCASE ASC, t.album_id ASC, COALESCE(t.disc_number, 1) ASC, COALESCE(t.track_number, 9999) ASC, t.title COLLATE NOCASE ASC
          `)
          .all(artist.id, req.user!.id) as TrackRow[]
      ).map(formatTrack);

      const fallbackCoverHash =
        albums.find((a) => a.cover_hash)?.cover_hash ?? tracks.find((t) => t.coverHash)?.coverHash ?? null;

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
        coverHash: fallbackCoverHash,
      });
    })
  );

  router.get(
    '/artists/:id/info',
    asyncHandler(async (req, res) => {
      const artistId = String(req.params.id);
      const settings = getServerSettings(db, config);
      const extRef = parseExternalEntityId(artistId);
      if (extRef) {
        if (!settings.externalMetadataEnabled || !discover) {
          throw Errors.notFound('Artist not found');
        }
        const detail = await discover.fetchExternalArtistDetail(extRef.provider, extRef.externalId);
        if (!detail) throw Errors.notFound('Artist not found');
        res.json({
          id: detail.id,
          name: detail.name,
          bannerUrl: detail.bannerUrl,
          thumbUrl: detail.thumbUrl,
          bioEn: detail.bioEn,
          bioRu: detail.bioRu,
          genre: detail.genre,
        });
        return;
      }

      const artist = db
        .prepare(`
          SELECT id, name, bio_en, bio_ru, banner_url, thumb_url, genre,
                 style, mood, country, formed_year, mb_artist_id, info_synced_at
          FROM artists
          WHERE id = ?
        `)
        .get(artistId) as
        | {
            id: string;
            name: string;
            bio_en: string | null;
            bio_ru: string | null;
            banner_url: string | null;
            thumb_url: string | null;
            genre: string | null;
            style: string | null;
            mood: string | null;
            country: string | null;
            formed_year: number | null;
            mb_artist_id: string | null;
            info_synced_at: string | null;
          }
        | undefined;
      if (!artist) throw Errors.notFound('Artist not found');

      if (!settings.externalMetadataEnabled) {
        res.json({
          id: artist.id,
          name: artist.name,
          bannerUrl: safeHttps(artist.banner_url),
          thumbUrl: safeHttps(artist.thumb_url),
          bioEn: nonEmpty(artist.bio_en),
          bioRu: nonEmpty(artist.bio_ru),
          genre: nonEmpty(artist.genre),
        });
        return;
      }

      const result = await artistInfoFlight.run(artist.id, async () => {
        if (!getServerSettings(db, config).externalMetadataEnabled) {
          return {
            id: artist.id,
            name: artist.name,
            bannerUrl: safeHttps(artist.banner_url),
            thumbUrl: safeHttps(artist.thumb_url),
            bioEn: nonEmpty(artist.bio_en),
            bioRu: nonEmpty(artist.bio_ru),
            genre: nonEmpty(artist.genre),
          };
        }

        const hasAudioDbDetails = Boolean(
          nonEmpty(artist.bio_en) || nonEmpty(artist.bio_ru) || nonEmpty(artist.genre)
        );
        const hasThumb = Boolean(nonEmpty(artist.thumb_url));
        const syncedAtMs = artist.info_synced_at ? Date.parse(artist.info_synced_at) : Number.NaN;
        const missCacheKey = `artist_info_miss:${artist.id}`;
        const missRow = db
          .prepare('SELECT expires_at FROM external_cache WHERE cache_key = ?')
          .get(missCacheKey) as { expires_at: string } | undefined;
        const recentlyMissed =
          missRow !== undefined && Date.parse(missRow.expires_at) > Date.now();
        const isStale =
          !Number.isFinite(syncedAtMs) || Date.now() - syncedAtMs > ARTIST_INFO_RETRY_MS;

        // Retry TheAudioDB whenever bio/genre are still missing even if Deezer filled thumb_url.
        const shouldFetch =
          !recentlyMissed && (!artist.info_synced_at || !hasThumb || !hasAudioDbDetails || isStale);

        if (!shouldFetch) {
          return {
            id: artist.id,
            name: artist.name,
            bannerUrl: safeHttps(artist.banner_url),
            thumbUrl: safeHttps(artist.thumb_url),
            bioEn: nonEmpty(artist.bio_en),
            bioRu: nonEmpty(artist.bio_ru),
            genre: nonEmpty(artist.genre),
          };
        }

        let banner: string | null = safeHttps(artist.banner_url);
        let thumb: string | null = safeHttps(artist.thumb_url);
        let bioEn: string | null = nonEmpty(artist.bio_en);
        let bioRu: string | null = nonEmpty(artist.bio_ru);
        let genre: string | null = nonEmpty(artist.genre);
        let style: string | null = nonEmpty(artist.style);
        let mood: string | null = nonEmpty(artist.mood);
        let country: string | null = nonEmpty(artist.country);
        let formedYear: number | null = artist.formed_year;
        let mbArtistId: string | null = sanitizeMbid(artist.mb_artist_id);
        let matchedAny = false;
        let audioDbMatched = false;
        let audioDbSucceeded = false;
        let deezerSucceeded = false;
        const audioDbTagEntries: Array<{ tag: string; weight: number }> = [];
        const targetKey = normalizeKey(artist.name);

        if (!hasAudioDbDetails || !hasThumb || isStale) {
          try {
            // TheAudioDB public key is 123 (legacy key "2" returns HTTP 404).
            const url = new URL('https://www.theaudiodb.com/api/v1/json/123/search.php');
            url.searchParams.set('s', artist.name);
            const upstream = await fetch(url.toString(), {
              headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
              signal: AbortSignal.timeout(config.upstreamTimeoutMs),
            });
            if (upstream.ok) {
              audioDbSucceeded = true;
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
                  strStyle?: string;
                  strMood?: string;
                  strCountry?: string;
                  intFormedYear?: string | number | null;
                  strMusicBrainzID?: string;
                }> | null;
              };
              const list = Array.isArray(data.artists) ? data.artists : [];
              const match = list.find((a) => a.strArtist && normalizeKey(a.strArtist) === targetKey);
              if (match) {
                const nextBanner =
                  safeHttps(match.strArtistFanart) ??
                  safeHttps(match.strArtistBanner) ??
                  safeHttps(match.strArtistWideThumb);
                const nextThumb = safeHttps(match.strArtistThumb);
                const nextBioEn = nonEmpty(match.strBiographyEN);
                const nextBioRu = nonEmpty(match.strBiographyRU);
                const nextGenre = nonEmpty(match.strGenre);
                const nextStyle = nonEmpty(match.strStyle);
                const nextMood = nonEmpty(match.strMood);
                const nextCountry = nonEmpty(match.strCountry);
                const nextFormedYear = parseFormedYear(match.intFormedYear);
                const nextMbid = sanitizeMbid(match.strMusicBrainzID);

                banner = nextBanner ?? banner;
                thumb = nextThumb ?? thumb;
                bioEn = nextBioEn ?? bioEn;
                bioRu = nextBioRu ?? bioRu;
                genre = nextGenre ?? genre;
                style = nextStyle ?? style;
                mood = nextMood ?? mood;
                country = nextCountry ?? country;
                formedYear = nextFormedYear ?? formedYear;
                mbArtistId = nextMbid ?? mbArtistId;

                for (const tag of splitAndNormalizeTags(nextGenre)) {
                  audioDbTagEntries.push({ tag, weight: 1.0 });
                }
                for (const tag of splitAndNormalizeTags(nextStyle)) {
                  audioDbTagEntries.push({ tag, weight: 0.85 });
                }
                for (const tag of splitAndNormalizeTags(nextMood)) {
                  audioDbTagEntries.push({ tag, weight: 0.75 });
                }
                audioDbMatched = true;
                matchedAny = true;
              }
            }
          } catch (err) {
            console.error('Artist metadata fetch failed:', (err as Error).message);
          }
        }

        // Fallback to Deezer public search when no photo is available yet.
        if (!thumb) {
          try {
            const dzUrl = new URL('https://api.deezer.com/search/artist');
            dzUrl.searchParams.set('q', artist.name);
            dzUrl.searchParams.set('limit', '5');
            const dzRes = await fetch(dzUrl.toString(), {
              headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
              signal: AbortSignal.timeout(config.upstreamTimeoutMs),
            });
            if (dzRes.ok) {
              deezerSucceeded = true;
              const dzData = (await dzRes.json()) as {
                data?: Array<{
                  name?: string;
                  picture_xl?: string;
                  picture_big?: string;
                  picture_medium?: string;
                }>;
              };
              const dzList = Array.isArray(dzData.data) ? dzData.data : [];
              const dzMatch = dzList.find(
                (a) => a.name && normalizeKey(a.name) === targetKey
              );
              const dzPic =
                safeHttps(dzMatch?.picture_xl) ??
                safeHttps(dzMatch?.picture_big) ??
                safeHttps(dzMatch?.picture_medium);
              if (dzPic) {
                thumb = dzPic;
                banner = banner ?? dzPic;
                matchedAny = true;
              }
            }
          } catch (err) {
            console.error('Deezer artist image fetch failed:', (err as Error).message);
          }
        }

        const nowIso = new Date().toISOString();
        if (matchedAny) {
          const saveTx = db.transaction(() => {
            db.prepare(`
              UPDATE artists
              SET banner_url = ?, thumb_url = ?, bio_en = ?, bio_ru = ?, genre = ?,
                  style = ?, mood = ?, country = ?, formed_year = ?, mb_artist_id = ?,
                  info_synced_at = ?, updated_at = ?
              WHERE id = ?
            `).run(
              banner,
              thumb,
              bioEn,
              bioRu,
              genre,
              style,
              mood,
              country,
              formedYear,
              mbArtistId,
              nowIso,
              nowIso,
              artist.id
            );
            if (audioDbMatched && audioDbTagEntries.length > 0) {
              upsertArtistTags(db, artist.id, audioDbTagEntries, 'theaudiodb', nowIso);
            }
            db.prepare('DELETE FROM external_cache WHERE cache_key = ?').run(missCacheKey);
          });
          saveTx();
        } else if (audioDbSucceeded || deezerSucceeded) {
          // Avoid locking out metadata for 7 days on empty/no-match lookups; retry in 6 hours.
          const expiresAt = new Date(Date.now() + ARTIST_INFO_MISS_RETRY_MS).toISOString();
          db.prepare(`
            INSERT OR REPLACE INTO external_cache (cache_key, payload_json, expires_at, created_at)
            VALUES (?, ?, ?, ?)
          `).run(missCacheKey, JSON.stringify({ missed: true }), expiresAt, nowIso);
        }

        return {
          id: artist.id,
          name: artist.name,
          bannerUrl: banner,
          thumbUrl: thumb,
          bioEn,
          bioRu,
          genre,
        };
      });

      res.json(result);
    })
  );

  router.get(
    '/search',
    asyncHandler(async (req, res) => {
      const q = searchQuerySchema.parse(req.query);
      const rawTypes = q.types
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      if (rawTypes.length === 0) {
        throw Errors.validation('types must contain at least one of: tracks, albums, artists');
      }
      for (const t of rawTypes) {
        if (!ALLOWED_SEARCH_TYPES.has(t)) {
          throw Errors.validation(`Unsupported search type: ${t}`);
        }
      }
      const wanted = new Set(rawTypes);
      const settings = getServerSettings(db, config);
      const includeExternal =
        (q.includeExternal === '1' || q.includeExternal === 'true') &&
        settings.discoverEnabled &&
        Boolean(discover);
      const requireFlac =
        q.quality === 'flac' || q.flacOnly === '1' || q.flacOnly === 'true'
          ? true
          : q.quality === 'any' || q.flacOnly === '0' || q.flacOnly === 'false'
            ? false
            : settings.flacOnlySearch;
      const losslessExternalAvailable = discover ? discover.isLosslessConfigured() : false;
      const flacSqlFilter = requireFlac
        ? " AND (LOWER(t.mime_type) IN ('audio/flac', 'audio/x-flac') OR LOWER(t.rel_path) LIKE '%.flac')"
        : '';

      const ftsQuery = toFtsQuery(q.q);

      // 1. Local tracks: FTS5 prefix match + Unicode/Cyrillic/transliteration/infix/fuzzy fallback.
      let localTrackRows: TrackRow[] = [];
      if (wanted.has('tracks')) {
        const seenIds = new Set<string>();
        if (ftsQuery) {
          try {
            localTrackRows = db
              .prepare(`
                SELECT t.id, t.rel_path, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                       t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                       t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                       t.cover_hash, t.is_available, t.created_at, t.updated_at,
                       CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
                FROM tracks_fts fts
                JOIN tracks t ON t.id = fts.track_id
                LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
                WHERE tracks_fts MATCH ? AND t.is_available = 1${flacSqlFilter}
                ORDER BY bm25(tracks_fts)
                LIMIT ?
              `)
              .all(req.user!.id, ftsQuery, q.limit) as TrackRow[];
            for (const row of localTrackRows) seenIds.add(row.id);
          } catch {
            localTrackRows = [];
          }
        }

        if (localTrackRows.length < q.limit) {
          const allCandidates = db
            .prepare(`
              SELECT t.id, t.title, t.artist_name, t.album_title, t.mime_type, t.rel_path
              FROM tracks t
              WHERE t.is_available = 1${flacSqlFilter}
            `)
            .all() as Array<{
            id: string;
            title: string;
            artist_name: string;
            album_title: string;
            mime_type: string;
            rel_path: string;
          }>;

          const scoredFallback = allCandidates
            .filter((c) => !seenIds.has(c.id))
            .map((c) => ({
              id: c.id,
              score: scoreSearchMatch(q.q, [
                { text: c.title, weight: 1.2 },
                { text: c.artist_name, weight: 1.0 },
                { text: c.album_title, weight: 0.7 },
              ]),
            }))
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, q.limit - localTrackRows.length);

          if (scoredFallback.length > 0) {
            const ph = scoredFallback.map(() => '?').join(', ');
            const fallbackRows = db
              .prepare(`
                SELECT t.id, t.rel_path, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                       t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                       t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                       t.cover_hash, t.is_available, t.created_at, t.updated_at,
                       CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
                FROM tracks t
                LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
                WHERE t.id IN (${ph}) AND t.is_available = 1
              `)
              .all(req.user!.id, ...scoredFallback.map((x) => x.id)) as TrackRow[];
            const byId = new Map(fallbackRows.map((r) => [r.id, r]));
            for (const entry of scoredFallback) {
              const hit = byId.get(entry.id);
              if (hit) localTrackRows.push(hit);
            }
          }
        }
      }

      const localTracks = localTrackRows.map(formatTrack);

      // 2. Local albums: score-ranked with ё/е, transliteration, substring, and fuzzy matching.
      type AlbumSearchRow = {
        id: string;
        title: string;
        album_artist: string;
        year: number | null;
        cover_hash: string | null;
        updated_at: string;
        track_count: number;
        total_duration_sec: number;
      };

      let albumRows: AlbumSearchRow[] = [];
      if (wanted.has('albums')) {
        const albumCandidates = db
          .prepare(`
            SELECT DISTINCT al.id, al.title, al.album_artist
            FROM albums al
            JOIN tracks t ON t.album_id = al.id AND t.is_available = 1${flacSqlFilter}
            ORDER BY al.title COLLATE NOCASE ASC
          `)
          .all() as Array<{ id: string; title: string; album_artist: string }>;

        const matchedAlbumIds = albumCandidates
          .map((r) => ({
            id: r.id,
            score: scoreSearchMatch(q.q, [
              { text: r.title, weight: 1.2 },
              { text: r.album_artist, weight: 0.9 },
            ]),
          }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, q.limit)
          .map((x) => x.id);

        if (matchedAlbumIds.length > 0) {
          const ph = matchedAlbumIds.map(() => '?').join(', ');
          const fetched = db
            .prepare(`
              SELECT al.id, al.title, al.album_artist, al.year, al.cover_hash, al.updated_at,
                     COUNT(t.id) AS track_count,
                     COALESCE(SUM(t.duration_sec), 0) AS total_duration_sec
              FROM albums al
              JOIN tracks t ON t.album_id = al.id AND t.is_available = 1${flacSqlFilter}
              WHERE al.id IN (${ph})
              GROUP BY al.id
            `)
            .all(...matchedAlbumIds) as AlbumSearchRow[];
          const byId = new Map(fetched.map((r) => [r.id, r]));
          albumRows = matchedAlbumIds
            .map((id) => byId.get(id))
            .filter((r): r is AlbumSearchRow => Boolean(r));
        }
      }

      const albumArtistIdByNorm = new Map<string, string>();
      if (albumRows.length > 0) {
        const norms = [...new Set(albumRows.map((r) => normalizeKey(r.album_artist)))];
        const ph = norms.map(() => '?').join(', ');
        const matchedArtists = db
          .prepare(`SELECT id, norm_name FROM artists WHERE norm_name IN (${ph})`)
          .all(...norms) as Array<{ id: string; norm_name: string }>;
        for (const a of matchedArtists) albumArtistIdByNorm.set(a.norm_name, a.id);
      }

      const localAlbums = albumRows.map((r) => ({
        id: r.id,
        title: r.title,
        albumArtist: r.album_artist,
        albumArtistId: albumArtistIdByNorm.get(normalizeKey(r.album_artist)) ?? null,
        year: r.year,
        coverHash: r.cover_hash,
        trackCount: r.track_count,
        totalDurationSec: r.total_duration_sec,
        updatedAt: r.updated_at,
      }));

      // 3. Local artists: two-step match before correlated cover subqueries.
      type ArtistSearchRow = {
        id: string;
        name: string;
        thumb_url: string | null;
        banner_url: string | null;
        genre: string | null;
        updated_at: string;
        album_count: number;
        track_count: number;
        cover_hash: string | null;
      };

      let artistRows: ArtistSearchRow[] = [];
      if (wanted.has('artists')) {
        const artistCandidates = db
          .prepare(`
            SELECT DISTINCT ar.id, ar.name
            FROM artists ar
            JOIN track_artists ta ON ta.artist_id = ar.id
            JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1${flacSqlFilter}
            ORDER BY ar.name COLLATE NOCASE ASC
          `)
          .all() as Array<{ id: string; name: string }>;

        const matchedArtistIds = artistCandidates
          .map((r) => ({
            id: r.id,
            score: scoreSearchMatch(q.q, [{ text: r.name, weight: 1.0 }]),
          }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, q.limit)
          .map((x) => x.id);

        if (matchedArtistIds.length > 0) {
          const ph = matchedArtistIds.map(() => '?').join(', ');
          const fetched = db
            .prepare(`
              SELECT ar.id, ar.name, ar.thumb_url, ar.banner_url, ar.genre, ar.updated_at,
                     COUNT(DISTINCT t.album_id) AS album_count,
                     COUNT(DISTINCT t.id) AS track_count,
                     COALESCE(
                       (SELECT al.cover_hash
                        FROM albums al
                        JOIN tracks t2 ON t2.album_id = al.id
                        JOIN track_artists ta2 ON ta2.track_id = t2.id
                        WHERE ta2.artist_id = ar.id AND t2.is_available = 1 AND al.cover_hash IS NOT NULL
                        ORDER BY COALESCE(al.year, 0) DESC, al.title COLLATE NOCASE ASC
                        LIMIT 1),
                       (SELECT t3.cover_hash
                        FROM tracks t3
                        JOIN track_artists ta3 ON ta3.track_id = t3.id
                        WHERE ta3.artist_id = ar.id AND t3.is_available = 1 AND t3.cover_hash IS NOT NULL
                        ORDER BY COALESCE(t3.year, 0) DESC, t3.title COLLATE NOCASE ASC
                        LIMIT 1)
                     ) AS cover_hash
              FROM artists ar
              JOIN track_artists ta ON ta.artist_id = ar.id
              JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1${flacSqlFilter}
              WHERE ar.id IN (${ph})
              GROUP BY ar.id
            `)
            .all(...matchedArtistIds) as ArtistSearchRow[];
          const byId = new Map(fetched.map((r) => [r.id, r]));
          artistRows = matchedArtistIds
            .map((id) => byId.get(id))
            .filter((r): r is ArtistSearchRow => Boolean(r));
        }
      }

      const localArtists = artistRows.map((r) => ({
        id: r.id,
        name: r.name,
        thumbUrl: r.thumb_url,
        bannerUrl: r.banner_url,
        genre: r.genre,
        albumCount: r.album_count,
        trackCount: r.track_count,
        updatedAt: r.updated_at,
        coverHash: r.cover_hash,
      }));

      // 4. Unified merge with external catalog when enabled (and lossless-capable in strict FLAC mode).
      const shouldQueryExternal =
        includeExternal && (!requireFlac || losslessExternalAvailable);
      let externalIncluded = false;
      const mergedTracks: Array<ReturnType<typeof formatTrack> | ReturnType<typeof formatExternalAsUnifiedTrack>> = [
        ...localTracks,
      ];
      const mergedAlbums: Array<(typeof localAlbums)[number] | ReturnType<typeof formatExternalAlbum>> = [
        ...localAlbums,
      ];
      const mergedArtists: Array<(typeof localArtists)[number] | ReturnType<typeof formatExternalArtist>> = [
        ...localArtists,
      ];

      if (shouldQueryExternal && discover) {
        const typeParam =
          wanted.size === 1
            ? wanted.has('tracks')
              ? 'track'
              : wanted.has('albums')
                ? 'album'
                : 'artist'
            : 'all';

        try {
          const ext = await discover.search(q.q, typeParam, q.limit);
          externalIncluded = true;

          if (wanted.has('tracks') && mergedTracks.length < q.limit) {
            const seenTrackKeys = new Set(
              localTracks.map((t) => buildTrackDedupeKey(t.title, t.artistName))
            );
            const seenTrackIds = new Set(localTracks.map((t) => t.id));
            for (const et of ext.tracks) {
              if (mergedTracks.length >= q.limit) break;
              if (et.localTrackId && seenTrackIds.has(et.localTrackId)) continue;
              const dedupeKey = buildTrackDedupeKey(et.title, et.artistName);
              if (seenTrackKeys.has(dedupeKey)) continue;
              if (et.inLibrary && et.localTrackId) {
                // Local match exists even if query/FTS ranked it lower: skip duplicate external row.
                if (requireFlac && !et.isLossless) continue;
                seenTrackKeys.add(dedupeKey);
                seenTrackIds.add(et.localTrackId);
                const row = db
                  .prepare(`
                    SELECT t.id, t.rel_path, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                           t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                           t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                           t.cover_hash, t.is_available, t.created_at, t.updated_at,
                           CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
                    FROM tracks t
                    LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
                    WHERE t.id = ? AND t.is_available = 1
                  `)
                  .get(req.user!.id, et.localTrackId) as TrackRow | undefined;
                if (row && (!requireFlac || isFlacMimeOrPath(row.mime_type, row.rel_path))) {
                  mergedTracks.push(formatTrack(row));
                  continue;
                }
              }
              seenTrackKeys.add(dedupeKey);
              mergedTracks.push(formatExternalAsUnifiedTrack(et));
            }
          }

          if (wanted.has('albums') && mergedAlbums.length < q.limit) {
            const seenAlbumKeys = new Set(
              localAlbums.map((a) => buildAlbumDedupeKey(a.title, a.albumArtist))
            );
            for (const ea of ext.albums) {
              if (mergedAlbums.length >= q.limit) break;
              const key = buildAlbumDedupeKey(ea.title, ea.artistName);
              if (seenAlbumKeys.has(key)) continue;
              seenAlbumKeys.add(key);
              mergedAlbums.push(formatExternalAlbum(ea));
            }
          }

          if (wanted.has('artists') && mergedArtists.length < q.limit) {
            const seenArtistKeys = new Set(localArtists.map((a) => buildArtistDedupeKey(a.name)));
            for (const ear of ext.artists) {
              if (mergedArtists.length >= q.limit) break;
              if (ear.inLibrary && ear.localArtistId) continue;
              const key = buildArtistDedupeKey(ear.name);
              if (seenArtistKeys.has(key)) continue;
              seenArtistKeys.add(key);
              mergedArtists.push(formatExternalArtist(ear));
            }
          }
        } catch (err) {
          console.warn('Unified external search failed:', (err as Error).message);
        }
      }

      res.json({
        tracks: mergedTracks,
        albums: mergedAlbums,
        artists: mergedArtists,
        meta: {
          quality: requireFlac ? 'flac' : 'any',
          includeExternal,
          externalIncluded,
          losslessExternalAvailable,
        },
      });
    })
  );

  const syncQuerySchema = z.object({
    since: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(2000).default(500),
    cursor: z.string().optional(),
  });

  router.get(
    '/sync',
    asyncHandler(async (req, res) => {
      const q = syncQuerySchema.parse(req.query);
      const since = q.since ?? '1970-01-01T00:00:00.000Z';
      const offset = decodeOffsetCursor(q.cursor);
      const userId = req.user!.id;
      const serverTime = new Date().toISOString();

      const trackRows = db
        .prepare(`
          SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                 t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                 t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                 t.cover_hash, t.is_available, t.created_at, t.updated_at,
                 CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
          FROM tracks t
          LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
          WHERE t.updated_at > ?
          ORDER BY t.updated_at ASC, t.id ASC
          LIMIT ? OFFSET ?
        `)
        .all(userId, since, q.limit + 1, offset) as TrackRow[];

      const hasMore = trackRows.length > q.limit;
      const tracks = (hasMore ? trackRows.slice(0, q.limit) : trackRows).map(formatTrack);

      const albums = (
        db
          .prepare(`
            SELECT al.id, al.title, al.album_artist, al.year, al.cover_hash, al.updated_at
            FROM albums al
            WHERE al.updated_at > ?
            ORDER BY al.updated_at ASC, al.id ASC
            LIMIT ?
          `)
          .all(since, q.limit) as Array<{
          id: string;
          title: string;
          album_artist: string;
          year: number | null;
          cover_hash: string | null;
          updated_at: string;
        }>
      ).map((a) => ({
        id: a.id,
        title: a.title,
        albumArtist: a.album_artist,
        year: a.year,
        coverHash: a.cover_hash,
        updatedAt: a.updated_at,
      }));

      const artists = (
        db
          .prepare(`
            SELECT id, name, thumb_url, banner_url, genre, updated_at
            FROM artists
            WHERE updated_at > ?
            ORDER BY updated_at ASC, id ASC
            LIMIT ?
          `)
          .all(since, q.limit) as Array<{
          id: string;
          name: string;
          thumb_url: string | null;
          banner_url: string | null;
          genre: string | null;
          updated_at: string;
        }>
      ).map((ar) => ({
        id: ar.id,
        name: ar.name,
        thumbUrl: ar.thumb_url,
        bannerUrl: ar.banner_url,
        genre: ar.genre,
        updatedAt: ar.updated_at,
      }));

      const deletedTrackIds = (
        db
          .prepare(`
            SELECT entity_id FROM sync_tombstones
            WHERE entity_type = 'track' AND deleted_at > ?
            ORDER BY deleted_at ASC
          `)
          .all(since) as Array<{ entity_id: string }>
      ).map((r) => r.entity_id);

      const deletedPlaylistIds = (
        db
          .prepare(`
            SELECT entity_id FROM sync_tombstones
            WHERE entity_type = 'playlist' AND user_id = ? AND deleted_at > ?
            ORDER BY deleted_at ASC
          `)
          .all(userId, since) as Array<{ entity_id: string }>
      ).map((r) => r.entity_id);

      const likes = (
        db.prepare('SELECT track_id FROM likes WHERE user_id = ?').all(userId) as Array<{
          track_id: string;
        }>
      ).map((r) => r.track_id);

      const playlists = db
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
        albums,
        artists,
        deletedTrackIds,
        deletedPlaylistIds,
        hasMore,
        nextCursor: hasMore ? encodeOffsetCursor(offset + q.limit) : null,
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
