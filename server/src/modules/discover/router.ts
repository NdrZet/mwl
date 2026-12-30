import fs from 'fs';
import { pipeline, Readable } from 'stream';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { matchesIfRange, parseIfNoneMatch } from '../../utils/http';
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
});

const trendingQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const relatedQuerySchema = z.object({
  artist: z.string().trim().max(120).default(''),
  track: z.string().trim().max(120).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const importBodySchema = z.object({
  provider: z.enum(['deezer', 'itunes']),
  externalId: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200),
  album: z.string().trim().max(200).optional(),
  coverUrl: z.string().max(1000).optional(),
  allowPreviewFallback: z.boolean().optional(),
});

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
      res.json(await discover.search(q.q, q.type, q.limit));
    })
  );

  router.get(
    '/trending',
    discoverLimiter,
    asyncHandler(async (req, res) => {
      const q = trendingQuerySchema.parse(req.query);
      res.json(await discover.trending(q.limit));
    })
  );

  router.get(
    '/related',
    discoverLimiter,
    asyncHandler(async (req, res) => {
      const q = relatedQuerySchema.parse(req.query);
      res.json(await discover.related(q.artist, q.track, q.limit));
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
      if (!forcePreview) {
        const fullStream = await discover.resolveOrFetchFullStream(provider, externalId);
        if (fullStream) {
          let stat: fs.Stats;
          try {
            stat = await fs.promises.stat(fullStream.filePath);
          } catch {
            stat = { size: fullStream.sizeBytes, mtime: new Date(), mtimeMs: Date.now() } as fs.Stats;
          }
          const fileSize = stat.size;
          const etag = fullStream.etag;
          res.setHeader('ETag', etag);
          res.setHeader('Last-Modified', stat.mtime.toUTCString());
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('X-Mwl-Stream-Kind', 'full');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Cache-Control', 'private, max-age=3600');

          if (!req.headers.range && parseIfNoneMatch(req.headers['if-none-match'], etag)) {
            res.status(304).end();
            return;
          }

          const rawRange = req.headers.range;
          const ifRange = typeof req.headers['if-range'] === 'string' ? req.headers['if-range'] : undefined;
          const rangeAllowed = rawRange && matchesIfRange(ifRange, etag, stat.mtimeMs);

          if (rangeAllowed && rawRange) {
            if (rawRange.includes(',')) {
              res.writeHead(200, {
                'Content-Length': fileSize,
                'Content-Type': fullStream.contentType,
              });
              if (req.method === 'HEAD') {
                res.end();
                return;
              }
              pipeline(fs.createReadStream(fullStream.filePath), res, (err) => {
                if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
                  console.error('Discover full stream error:', err.message);
                }
              });
              return;
            }

            const match = /^bytes=(\d*)-(\d*)$/.exec(rawRange.trim());
            if (!match || (match[1] === '' && match[2] === '')) {
              res.setHeader('Content-Range', `bytes */${fileSize}`);
              res.status(416).json({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Invalid Range header' } });
              return;
            }

            let start: number;
            let end: number;
            if (match[1] === '') {
              const suffix = Number.parseInt(match[2] ?? '', 10);
              if (!Number.isFinite(suffix) || suffix <= 0 || fileSize === 0) {
                res.setHeader('Content-Range', `bytes */${fileSize}`);
                res.status(416).json({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Invalid suffix range' } });
                return;
              }
              start = Math.max(0, fileSize - suffix);
              end = fileSize - 1;
            } else {
              start = Number.parseInt(match[1] ?? '', 10);
              end = match[2] ? Math.min(Number.parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
            }

            if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
              res.setHeader('Content-Range', `bytes */${fileSize}`);
              res.status(416).json({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Range out of bounds' } });
              return;
            }

            const chunkSize = end - start + 1;
            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Content-Length': chunkSize,
              'Content-Type': fullStream.contentType,
            });
            if (req.method === 'HEAD') {
              res.end();
              return;
            }
            pipeline(fs.createReadStream(fullStream.filePath, { start, end }), res, (err) => {
              if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
                console.error('Discover full stream range error:', err.message);
              }
            });
            return;
          }

          res.writeHead(200, {
            'Content-Length': fileSize,
            'Content-Type': fullStream.contentType,
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          pipeline(fs.createReadStream(fullStream.filePath), res, (err) => {
            if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
              console.error('Discover full stream error:', err.message);
            }
          });
          return;
        }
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
