import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream';
import { Router, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { sha256Hex } from '../../utils/crypto';
import { isValidLangCode, resolveContainedFile, resolveCoverFile } from '../../utils/paths';

const translateSchema = z.object({
  text: z.string().min(1),
  targetLang: z.string().refine(isValidLangCode, 'Invalid language code'),
});

const romanizeSchema = z.object({
  text: z.string().min(1),
});

const LRC_TIME_RE = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/;

function sendCoverFile(req: Request, res: Response, cacheDir: string, coverHash: string | null) {
  if (!coverHash) throw Errors.notFound('No cover art');
  const size = req.query.size === 'full' ? 'full' : 'thumb';
  const coverPath = resolveCoverFile(cacheDir, coverHash, size);
  if (!coverPath) throw Errors.notFound('Cover file not found');

  const etag = `"${coverHash}-${size}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'image/webp');

  if (req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return;
  }
  pipeline(fs.createReadStream(coverPath), res, () => {});
}

export function createMediaRouter(config: AppConfig, db: SqliteDb) {
  const router = Router();

  const translateLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.nodeEnv === 'test' ? 1000 : 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Translation rate limit exceeded' } },
  });

  const findTrackMedia = db.prepare(`
    SELECT t.id, t.title, t.artist_name, t.album_title, t.duration_sec, t.mime_type,
           t.content_etag, t.cover_hash, t.rel_path, t.is_available, r.path AS root_path
    FROM tracks t
    JOIN library_roots r ON r.id = t.root_id
    WHERE t.id = ?
  `);

  router.get(
    '/tracks/:id/stream',
    asyncHandler(async (req, res) => {
      const track = findTrackMedia.get(req.params.id) as
        | {
            id: string;
            mime_type: string;
            content_etag: string;
            rel_path: string;
            is_available: number;
            root_path: string;
          }
        | undefined;

      if (!track || track.is_available !== 1) {
        throw Errors.notFound('Track not found or unavailable');
      }

      const filePath = resolveContainedFile(track.root_path, track.rel_path);
      if (!filePath) {
        throw Errors.notFound('Audio file unavailable');
      }

      const stat = await fs.promises.stat(filePath);
      const fileSize = stat.size;
      const etag = `"${track.content_etag}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (!req.headers.range && req.headers['if-none-match'] === etag) {
        res.status(304).end();
        return;
      }

      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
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
          'Content-Type': track.mime_type,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        pipeline(fs.createReadStream(filePath, { start, end }), res, () => {});
        return;
      }

      res.writeHead(200, {
        'Content-Length': fileSize,
        'Content-Type': track.mime_type,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      pipeline(fs.createReadStream(filePath), res, () => {});
    })
  );

  router.get(
    '/tracks/:id/cover',
    asyncHandler(async (req, res) => {
      const row = db
        .prepare('SELECT cover_hash FROM tracks WHERE id = ?')
        .get(req.params.id) as { cover_hash: string | null } | undefined;
      if (!row) throw Errors.notFound('Track not found');
      sendCoverFile(req, res, config.cacheDir, row.cover_hash);
    })
  );

  router.get(
    '/albums/:id/cover',
    asyncHandler(async (req, res) => {
      const row = db
        .prepare('SELECT cover_hash FROM albums WHERE id = ?')
        .get(req.params.id) as { cover_hash: string | null } | undefined;
      if (!row) throw Errors.notFound('Album not found');
      let coverHash = row.cover_hash;
      if (!coverHash) {
        const trackCover = db
          .prepare(`
            SELECT cover_hash FROM tracks
            WHERE album_id = ? AND is_available = 1 AND cover_hash IS NOT NULL
            ORDER BY COALESCE(disc_number, 1) ASC, COALESCE(track_number, 9999) ASC
            LIMIT 1
          `)
          .get(req.params.id) as { cover_hash: string | null } | undefined;
        coverHash = trackCover?.cover_hash ?? null;
      }
      sendCoverFile(req, res, config.cacheDir, coverHash);
    })
  );

  router.get(
    '/artists/:id/cover',
    asyncHandler(async (req, res) => {
      const exists = db
        .prepare('SELECT id FROM artists WHERE id = ?')
        .get(req.params.id) as { id: string } | undefined;
      if (!exists) throw Errors.notFound('Artist not found');
      const cover = db
        .prepare(`
          SELECT COALESCE(
            (SELECT al.cover_hash
             FROM albums al
             JOIN tracks t ON t.album_id = al.id
             JOIN track_artists ta ON ta.track_id = t.id
             WHERE ta.artist_id = ? AND t.is_available = 1 AND al.cover_hash IS NOT NULL
             ORDER BY COALESCE(al.year, 0) DESC, al.title COLLATE NOCASE ASC
             LIMIT 1),
            (SELECT t.cover_hash
             FROM tracks t
             JOIN track_artists ta ON ta.track_id = t.id
             WHERE ta.artist_id = ? AND t.is_available = 1 AND t.cover_hash IS NOT NULL
             ORDER BY COALESCE(t.year, 0) DESC, t.title COLLATE NOCASE ASC
             LIMIT 1)
          ) AS cover_hash
        `)
        .get(req.params.id, req.params.id) as { cover_hash: string | null } | undefined;
      sendCoverFile(req, res, config.cacheDir, cover?.cover_hash ?? null);
    })
  );

  router.get(
    '/tracks/:id/lyrics',
    asyncHandler(async (req, res) => {
      const track = findTrackMedia.get(req.params.id) as
        | {
            id: string;
            title: string;
            artist_name: string;
            album_title: string;
            duration_sec: number;
            rel_path: string;
            root_path: string;
          }
        | undefined;
      if (!track) throw Errors.notFound('Track not found');

      const cached = db
        .prepare('SELECT content, is_synced, source FROM lyrics_cache WHERE track_id = ?')
        .get(track.id) as { content: string | null; is_synced: number; source: string } | undefined;

      if (cached) {
        res.json({
          trackId: track.id,
          content: cached.content,
          isSynced: cached.is_synced === 1,
          source: cached.source,
        });
        return;
      }

      let content: string | null = null;
      let source: 'lrc_file' | 'embedded' | 'lrclib' | 'none' = 'none';

      const audioPath = resolveContainedFile(track.root_path, track.rel_path);
      if (audioPath) {
        const parsed = path.parse(audioPath);
        const lrcRel = path.join(path.dirname(track.rel_path), `${parsed.name}.lrc`);
        const lrcPath = resolveContainedFile(track.root_path, lrcRel);
        if (lrcPath) {
          try {
            content = await fs.promises.readFile(lrcPath, 'utf8');
            source = 'lrc_file';
          } catch (err) {
            console.error('Failed reading .lrc file:', (err as Error).message);
          }
        }

        if (!content) {
          try {
            const mm = await import('music-metadata');
            const meta = await mm.parseFile(audioPath, { skipCovers: true });
            if (meta.common.lyrics && meta.common.lyrics.length > 0) {
              content = meta.common.lyrics.join('\n');
              source = 'embedded';
            }
          } catch (err) {
            console.error('Failed reading embedded lyrics:', (err as Error).message);
          }
        }
      }

      let upstreamFailed = false;
      if (!content && track.title && track.artist_name) {
        try {
          const url = new URL('https://lrclib.net/api/get');
          url.searchParams.set('track_name', track.title);
          url.searchParams.set('artist_name', track.artist_name);
          if (track.album_title) url.searchParams.set('album_name', track.album_title);
          if (track.duration_sec > 0) {
            url.searchParams.set('duration', String(Math.round(track.duration_sec)));
          }

          const upstream = await fetch(url.toString(), {
            headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
            signal: AbortSignal.timeout(config.upstreamTimeoutMs),
          });
          if (upstream.ok) {
            const data = (await upstream.json()) as {
              syncedLyrics?: string;
              plainLyrics?: string;
            };
            if (data.syncedLyrics) {
              content = data.syncedLyrics;
              source = 'lrclib';
            } else if (data.plainLyrics) {
              content = data.plainLyrics;
              source = 'lrclib';
            }
          } else if (upstream.status >= 500 || upstream.status === 429) {
            upstreamFailed = true;
          }
        } catch (err) {
          upstreamFailed = true;
          console.error('LRCLIB fetch failed:', (err as Error).message);
        }
      }

      const isSynced = content ? LRC_TIME_RE.test(content) : false;
      if (!upstreamFailed || content) {
        db.prepare(`
          INSERT OR REPLACE INTO lyrics_cache (track_id, content, is_synced, source, fetched_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(track.id, content, isSynced ? 1 : 0, source, new Date().toISOString());
      }

      res.json({
        trackId: track.id,
        content,
        isSynced,
        source,
      });
    })
  );

  router.post(
    '/translate',
    translateLimiter,
    asyncHandler(async (req, res) => {
      const parsed = translateSchema.parse(req.body);
      if (parsed.text.length > config.maxTranslateLength) {
        throw Errors.validation(`Text exceeds max length of ${config.maxTranslateLength}`);
      }

      const cacheKey = sha256Hex(`${parsed.text}::${parsed.targetLang}`);
      const cached = db
        .prepare('SELECT translated FROM translations_cache WHERE cache_key = ?')
        .get(cacheKey) as { translated: string } | undefined;

      if (cached) {
        res.json({ translatedText: cached.translated });
        return;
      }

      const url = new URL('https://translate.googleapis.com/translate_a/single');
      url.searchParams.set('client', 'gtx');
      url.searchParams.set('sl', 'auto');
      url.searchParams.set('tl', parsed.targetLang);
      url.searchParams.set('dt', 't');

      const body = new URLSearchParams();
      body.set('q', parsed.text);

      let upstream: globalThis.Response;
      try {
        upstream = await fetch(url.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: AbortSignal.timeout(config.upstreamTimeoutMs),
        });
      } catch {
        throw Errors.upstream('Translation service timed out');
      }

      if (!upstream.ok) {
        throw Errors.upstream('Translation service failed');
      }

      const data = (await upstream.json()) as unknown;
      if (!Array.isArray(data) || !Array.isArray(data[0])) {
        throw Errors.upstream('Unexpected translation response format');
      }

      const translatedText = (data[0] as unknown[])
        .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
        .join('');

      db.prepare(`
        INSERT OR REPLACE INTO translations_cache (cache_key, target_lang, translated, created_at)
        VALUES (?, ?, ?, ?)
      `).run(cacheKey, parsed.targetLang, translatedText, new Date().toISOString());

      res.json({ translatedText });
    })
  );

  router.post(
    '/romanize',
    translateLimiter,
    asyncHandler(async (req, res) => {
      const parsed = romanizeSchema.parse(req.body);
      if (parsed.text.length > config.maxTranslateLength) {
        throw Errors.validation(`Text exceeds max length of ${config.maxTranslateLength}`);
      }

      const cacheKey = sha256Hex(`${parsed.text}::romanize`);
      const cached = db
        .prepare('SELECT translated FROM translations_cache WHERE cache_key = ?')
        .get(cacheKey) as { translated: string } | undefined;

      if (cached) {
        res.json({ romanizedText: cached.translated });
        return;
      }

      const url = new URL('https://translate.googleapis.com/translate_a/single');
      url.searchParams.set('client', 'gtx');
      url.searchParams.set('sl', 'auto');
      url.searchParams.set('tl', 'en');
      url.searchParams.set('dt', 'rm');

      const body = new URLSearchParams();
      body.set('q', parsed.text);

      let upstream: globalThis.Response;
      try {
        upstream = await fetch(url.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: AbortSignal.timeout(config.upstreamTimeoutMs),
        });
      } catch {
        throw Errors.upstream('Romanization service timed out');
      }

      if (!upstream.ok) {
        throw Errors.upstream('Romanization service failed');
      }

      const data = (await upstream.json()) as unknown;
      if (!Array.isArray(data) || !Array.isArray(data[0])) {
        throw Errors.upstream('Unexpected romanization response format');
      }

      const romanizedText = (data[0] as unknown[])
        .map((seg) => (Array.isArray(seg) && typeof seg[3] === 'string' ? seg[3] : ''))
        .join('');

      db.prepare(`
        INSERT OR REPLACE INTO translations_cache (cache_key, target_lang, translated, created_at)
        VALUES (?, ?, ?, ?)
      `).run(cacheKey, 'romanize', romanizedText, new Date().toISOString());

      res.json({ romanizedText });
    })
  );

  return router;
}
