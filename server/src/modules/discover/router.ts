import fs from 'fs';
import { pipeline, Readable } from 'stream';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { parseIfNoneMatch } from '../../utils/http';
import { getServerSettings } from '../../utils/settings';
import { sendAudioFileStream } from '../../utils/streaming';
import { formatExternalAsUnifiedTrack } from '../library/router';
import {
  DiscoverProvider,
  DiscoverService,
  formatImportJob,
  ImportJobRow,
  safeAllowlistedFetch,
} from './service';

const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(120),
  type: z.enum(['all', 'track', 'artist', 'album']).default('all'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  quality: z.enum(['any', 'flac']).optional(),
  flacOnly: z.enum(['0', '1', 'true', 'false']).optional(),
});

const trendingQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  quality: z.enum(['any', 'flac']).optional(),
  flacOnly: z.enum(['0', '1', 'true', 'false']).optional(),
});

const relatedQuerySchema = z.object({
  artist: z.string().trim().max(120).default(''),
  track: z.string().trim().max(120).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  quality: z.enum(['any', 'flac']).optional(),
  flacOnly: z.enum(['0', '1', 'true', 'false']).optional(),
});

const importBodySchema = z.object({
  provider: z.enum(['deezer', 'itunes']),
  externalId: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200),
  album: z.string().trim().max(200).optional(),
  coverUrl: z.string().max(1000).optional(),
  genre: z.string().trim().max(120).optional(),
  releaseYear: z.coerce.number().int().min(1900).max(2100).optional(),
  allowPreviewFallback: z.boolean().optional(),
});

function resolveRequireFlacFlag(
  quality: unknown,
  flacOnly: unknown,
  defaultFlacOnly: boolean
): boolean {
  if (quality === 'flac' || flacOnly === '1' || flacOnly === 'true') return true;
  if (quality === 'any' || flacOnly === '0' || flacOnly === 'false') return false;
  return defaultFlacOnly;
}

function sanitizeAudioContentType(raw: string | null, provider: DiscoverProvider): string {
  const ct = (raw ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (ct === 'audio/mpeg' || ct === 'audio/mp3') return 'audio/mpeg';
  if (ct === 'audio/mp4' || ct === 'audio/x-m4a' || ct === 'audio/aac' || ct === 'audio/x-m4p') {
    return 'audio/mp4';
  }
  if (ct.startsWith('audio/')) return ct;
  return provider === 'itunes' ? 'audio/mp4' : 'audio/mpeg';
}

export function createDiscoverRouter(
  config: AppConfig,
  db: SqliteDb,
  discover: DiscoverService
) {
  const router = Router();

  const discoverLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.nodeEnv === 'test' ? 1000 : 90,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Discovery rate limit exceeded' } },
  });

  router.get(
    '/capabilities',
    asyncHandler(async (_req, res) => {
      res.json(await discover.getCapabilities());
    })
  );

  router.get(
    '/search',
    discoverLimiter,
    asyncHandler(async (req, res) => {
      const q = searchQuerySchema.parse(req.query);
      const settings = getServerSettings(db, config);
      const requireFlac = resolveRequireFlacFlag(q.quality, q.flacOnly, settings.flacOnlySearch);
      const losslessAvailable = discover.isLosslessConfigured();
      const raw = await discover.search(q.q, q.type, q.limit);
      const tracks = discover
        .filterTracksByFlacPolicy(raw.tracks, { requireFlac })
        .map(formatExternalAsUnifiedTrack);
      res.json({
        tracks,
        artists: raw.artists,
        albums: raw.albums,
        meta: {
          quality: requireFlac ? 'flac' : 'any',
          losslessExternalAvailable: losslessAvailable,
        },
      });
    })
  );

  router.get(
    '/trending',
    discoverLimiter,
    asyncHandler(async (req, res) => {
      const q = trendingQuerySchema.parse(req.query);
      const settings = getServerSettings(db, config);
      const requireFlac = resolveRequireFlacFlag(q.quality, q.flacOnly, settings.flacOnlySearch);
      const raw = await discover.trending(q.limit);
      res.json({
        ...raw,
        tracks: discover.filterTracksByFlacPolicy(raw.tracks, { requireFlac }),
      });
    })
  );

  router.get(
    '/related',
    discoverLimiter,
    asyncHandler(async (req, res) => {
      const q = relatedQuerySchema.parse(req.query);
      const settings = getServerSettings(db, config);
      const requireFlac = resolveRequireFlacFlag(q.quality, q.flacOnly, settings.flacOnlySearch);
      const raw = await discover.related(q.artist, q.track, q.limit);
      res.json({
        ...raw,
        tracks: discover.filterTracksByFlacPolicy(raw.tracks, { requireFlac }),
      });
    })
  );

  router.get(
    '/stream/:provider/:externalId',
    asyncHandler(async (req, res) => {
      const providerRaw = req.params.provider;
      const externalId = String(req.params.externalId);
      if (providerRaw !== 'deezer' && providerRaw !== 'itunes') {
        throw Errors.validation('Unsupported provider');
      }
      const provider: DiscoverProvider = providerRaw;
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(externalId)) {
        throw Errors.validation('Invalid externalId');
      }

      const forcePreview = req.query.preview === '1';
      const optOutPersist = req.query.persist === '0';
      const settings = getServerSettings(db, config);
      const requireFlac = resolveRequireFlacFlag(req.query.quality, req.query.flacOnly, settings.flacOnlySearch);

      // 1. Check if this external track already exists in the local library (link table or normalized title+artist).
      const localMatch = await discover.findLocalTrackForExternal(provider, externalId);
      if (localMatch && (!requireFlac || localMatch.isLossless)) {
        const streamedLocal = await sendAudioFileStream(req, res, {
          filePath: localMatch.filePath,
          contentType: localMatch.mimeType,
          etag: `"${localMatch.contentEtag}"`,
          cacheControl: 'private, max-age=3600',
          extraHeaders: {
            'X-Mwl-Stream-Kind': 'local',
            'X-Mwl-Track-Id': localMatch.trackId,
            'X-Mwl-Lossless': localMatch.isLossless ? '1' : '0',
            'X-Mwl-Auto-Persist': 'persisted',
          },
          logLabel: 'discover-local',
        });
        if (streamedLocal) return;
      }

      // 2. Fetch or serve cached full stream (priority: configured lossless FLAC provider -> yt-dlp unless strict FLAC).
      if (!forcePreview) {
        const fullStream = await discover.resolveOrFetchFullStream(provider, externalId, {
          requireFlac,
        });
        if (fullStream) {
          const autoPersistHeader =
            req.method === 'HEAD' || optOutPersist
              ? 'skipped'
              : discover.enqueueAutoPersist(req.user!.id, provider, externalId, fullStream);

          const streamedFull = await sendAudioFileStream(req, res, {
            filePath: fullStream.filePath,
            contentType: fullStream.contentType,
            etag: fullStream.etag,
            cacheControl: 'private, max-age=3600',
            extraHeaders: {
              'X-Mwl-Stream-Kind': 'full',
              'X-Mwl-Lossless': fullStream.isLossless ? '1' : '0',
              'X-Mwl-Auto-Persist': autoPersistHeader,
              'X-Mwl-Quality': fullStream.qualityTier,
            },
            logLabel: 'discover-full',
          });
          if (streamedFull) return;
        }
        if (requireFlac) {
          if (!discover.isLosslessConfigured()) {
            throw Errors.serviceUnavailable(
              'LOSSLESS_SOURCE_UNAVAILABLE',
              'Strict FLAC mode requested, but no lossless external provider is configured.'
            );
          }
          throw Errors.notFound('No verified lossless FLAC stream available for this track');
        }
      }

      // 3. Fall back to 30s preview proxy (never auto-persisted unless allowPreviewImport is explicitly enabled via manual import).
      if (requireFlac || !settings.discoverEnabled) {
        throw Errors.notFound('External stream unavailable');
      }

      const resolved = await discover.resolveFreshPreviewUrl(provider, externalId);
      if (!resolved) {
        throw Errors.notFound('External preview stream unavailable');
      }

      const upstreamHeaders: Record<string, string> = {
        'User-Agent': 'MWL-Streaming-Server/2.0',
      };
      if (typeof req.headers.range === 'string') {
        upstreamHeaders.Range = req.headers.range;
      }
      if (typeof req.headers['if-range'] === 'string') {
        upstreamHeaders['If-Range'] = req.headers['if-range'];
      }

      const headerTimeout = new AbortController();
      const timeoutHandle = setTimeout(() => headerTimeout.abort(), 15_000);
      let upstream: Response;
      try {
        upstream = await safeAllowlistedFetch(resolved.audioUrl, 'audio', {
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: upstreamHeaders,
          signal: headerTimeout.signal,
        });
      } catch (err) {
        const msg = (err as Error).message;
        if (
          msg === 'DISALLOWED_SCHEME' ||
          msg === 'HOST_NOT_ALLOWLISTED' ||
          msg === 'PRIVATE_IP_BLOCKED' ||
          msg === 'DISALLOWED_IP_LITERAL' ||
          msg === 'DISALLOWED_PORT'
        ) {
          throw Errors.forbidden(`Upstream audio URL rejected by SSRF policy (${msg})`);
        }
        throw Errors.upstream('Failed to proxy external audio stream');
      } finally {
        clearTimeout(timeoutHandle);
      }

      if (!upstream.ok && upstream.status !== 206) {
        if (upstream.status === 404) throw Errors.notFound('Upstream audio not found');
        if (upstream.status === 416) {
          res.status(416).json({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Range not satisfiable' } });
          return;
        }
        throw Errors.upstream(`Upstream audio error (${upstream.status})`);
      }

      const contentType = sanitizeAudioContentType(upstream.headers.get('content-type'), provider);
      res.status(upstream.status);
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Mwl-Stream-Kind', resolved.kind);
      res.setHeader('X-Mwl-Lossless', '0');
      res.setHeader('X-Mwl-Auto-Persist', 'skipped');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      res.setHeader('Cache-Control', 'private, no-store');

      if (req.method === 'HEAD' || !upstream.body) {
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(
        upstream.body as unknown as import('stream/web').ReadableStream
      );
      pipeline(nodeStream, res, (err) => {
        if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
          console.error('Discover audio proxy error:', err.message);
        }
      });
    })
  );

  router.get(
    '/cover',
    asyncHandler(async (req, res) => {
      const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
      if (!rawUrl || rawUrl.length > 2000) {
        throw Errors.validation('Missing or invalid cover url parameter');
      }

      let cached: { filePath: string; contentType: string; etag: string };
      try {
        cached = await discover.fetchAndCacheCover(rawUrl);
      } catch (err) {
        const msg = (err as Error).message;
        if (
          msg === 'INVALID_URL' ||
          msg === 'DISALLOWED_SCHEME' ||
          msg === 'DISALLOWED_CREDENTIALS' ||
          msg === 'DISALLOWED_PORT' ||
          msg === 'DISALLOWED_IP_LITERAL' ||
          msg === 'HOST_NOT_ALLOWLISTED' ||
          msg === 'PRIVATE_IP_BLOCKED'
        ) {
          throw Errors.forbidden(`Cover URL rejected by SSRF policy (${msg})`);
        }
        if (msg === 'DISCOVER_DISABLED') {
          throw Errors.serviceUnavailable('DISCOVER_DISABLED', 'External discovery is disabled');
        }
        if (msg.startsWith('UPSTREAM_404')) {
          throw Errors.notFound('Cover image not found');
        }
        throw Errors.upstream('Failed to fetch external cover');
      }

      res.setHeader('ETag', cached.etag);
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (parseIfNoneMatch(req.headers['if-none-match'], cached.etag)) {
        res.status(304).end();
        return;
      }
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      pipeline(fs.createReadStream(cached.filePath), res, (err) => {
        if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
          console.error('Discover cover proxy error:', err.message);
        }
      });
    })
  );

  router.get(
    '/cover/:provider/:externalId',
    asyncHandler(async (req, res) => {
      const providerRaw = req.params.provider;
      const externalId = String(req.params.externalId);
      if (providerRaw !== 'deezer' && providerRaw !== 'itunes') {
        throw Errors.validation('Unsupported provider');
      }
      const resolved = await discover.resolveFreshPreviewUrl(providerRaw, externalId);
      if (!resolved?.coverUrl) throw Errors.notFound('Cover image not found');
      let cached: { filePath: string; contentType: string; etag: string };
      try {
        cached = await discover.fetchAndCacheCover(resolved.coverUrl);
      } catch (err) {
        const msg = (err as Error).message;
        if (
          msg === 'INVALID_URL' ||
          msg === 'DISALLOWED_SCHEME' ||
          msg === 'DISALLOWED_CREDENTIALS' ||
          msg === 'DISALLOWED_PORT' ||
          msg === 'DISALLOWED_IP_LITERAL' ||
          msg === 'HOST_NOT_ALLOWLISTED' ||
          msg === 'PRIVATE_IP_BLOCKED'
        ) {
          throw Errors.forbidden(`Cover URL rejected by SSRF policy (${msg})`);
        }
        if (msg === 'DISCOVER_DISABLED') {
          throw Errors.serviceUnavailable('DISCOVER_DISABLED', 'External discovery is disabled');
        }
        if (msg.startsWith('UPSTREAM_404')) {
          throw Errors.notFound('Cover image not found');
        }
        throw Errors.upstream('Failed to fetch external cover');
      }
      res.setHeader('ETag', cached.etag);
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (parseIfNoneMatch(req.headers['if-none-match'], cached.etag)) {
        res.status(304).end();
        return;
      }
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      pipeline(fs.createReadStream(cached.filePath), res, (err) => {
        if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
          console.error('Discover cover proxy error:', err.message);
        }
      });
    })
  );

  router.post(
    '/import',
    discoverLimiter,
    asyncHandler(async (req, res) => {
      const body = importBodySchema.parse(req.body);
      const job = discover.enqueueImport(req.user!.id, body);
      res.status(202).json({ job: formatImportJob(job) });
    })
  );

  router.get(
    '/jobs',
    asyncHandler(async (req, res) => {
      const isAdmin = req.user!.role === 'admin';
      const rows = isAdmin
        ? (db.prepare('SELECT * FROM import_jobs ORDER BY created_at DESC LIMIT 100').all() as ImportJobRow[])
        : (db
            .prepare('SELECT * FROM import_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
            .all(req.user!.id) as ImportJobRow[]);
      res.json({ jobs: rows.map(formatImportJob) });
    })
  );

  router.delete(
    '/jobs/:id',
    asyncHandler(async (req, res) => {
      const outcome = discover.cancelAndDeleteImport(
        String(req.params.id),
        req.user!.id,
        req.user!.role === 'admin'
      );
      if (outcome === 'not_found') throw Errors.notFound('Import job not found');
      if (outcome === 'forbidden') throw Errors.forbidden('Cannot delete another user import job');
      res.status(204).end();
    })
  );

  return router;
}
