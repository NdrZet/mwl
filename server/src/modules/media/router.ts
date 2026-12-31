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
import { splitArtistCredits } from '../../utils/artists';
import { normalizeKey, sha256Hex } from '../../utils/crypto';
import { parseIfNoneMatch, SingleFlight } from '../../utils/http';
import { sendAudioFileStream } from '../../utils/streaming';
import {
  isValidLangCode,
  resolveContainedFileAsync,
  resolveCoverFileAsync,
} from '../../utils/paths';
import { getServerSettings } from '../../utils/settings';
import type { DiscoverService } from '../discover/service';

const translateSchema = z.object({
  text: z.string().trim().min(1),
  targetLang: z.string().refine(isValidLangCode, 'Invalid language code'),
});

const romanizeSchema = z.object({
  text: z.string().trim().min(1),
});

const LRC_TIME_RE = /\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/;
const CYRILLIC_RE = /[\u0400-\u04FF]/;
const CYRILLIC_GLOBAL_RE = /[\u0400-\u04FF]/g;
const LETTER_GLOBAL_RE = /\p{L}/gu;
const CJK_HANGUL_RE = /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;
const LYRICS_NONE_TTL_MS = 24 * 60 * 60 * 1000;

export function isPredominantlyCyrillic(text: string): boolean {
  const stripped = text.replace(/\[[^\]]*\]/g, ' ');
  const letters = stripped.match(LETTER_GLOBAL_RE);
  if (!letters || letters.length < 12) return false;
  const cyrillic = stripped.match(CYRILLIC_GLOBAL_RE);
  return (cyrillic?.length ?? 0) / letters.length > 0.3;
}

export interface LrclibCandidate {
  syncedLyrics?: string;
  plainLyrics?: string;
  duration?: number;
  trackName?: string;
  artistName?: string;
}

function tokenOverlapScore(a: string, b: string): number {
  const normA = normalizeKey(a);
  const normB = normalizeKey(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  if (normA.includes(normB) || normB.includes(normA)) return 0.75;
  const setA = new Set(normA.split(/\s+/).filter(Boolean));
  const setB = new Set(normB.split(/\s+/).filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const tok of setA) {
    if (setB.has(tok)) shared++;
  }
  return shared / Math.max(setA.size, setB.size);
}

export function pickBestLrclibCandidate(
  candidates: LrclibCandidate[],
  targetDurationSec: number,
  avoidCyrillic: boolean,
  targetTitle = '',
  targetArtist = ''
): string | null {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;

  const scored = candidates
    .map((c) => {
      const text = c.syncedLyrics || c.plainLyrics || '';
      if (!text.trim()) return null;
      const isCyr = isPredominantlyCyrillic(text);
      if (avoidCyrillic && isCyr) return null;

      const hasKnownDuration = typeof c.duration === 'number' && Number.isFinite(c.duration);
      const durDiff =
        targetDurationSec > 0 && hasKnownDuration
          ? Math.abs(c.duration! - targetDurationSec)
          : null;
      if (targetDurationSec > 0 && durDiff !== null && durDiff > 15) return null;

      let titleSim = 0;
      let artistSim = 0;
      if (targetTitle && c.trackName) {
        titleSim = tokenOverlapScore(c.trackName, targetTitle);
      }
      if (targetArtist && c.artistName) {
        const targetPrimary = splitArtistCredits(targetArtist)[0] ?? targetArtist;
        const candPrimary = splitArtistCredits(c.artistName)[0] ?? c.artistName;
        artistSim = Math.max(
          tokenOverlapScore(c.artistName, targetArtist),
          tokenOverlapScore(candPrimary, targetPrimary)
        );
      }

      // Reject clearly unrelated tracks when metadata is provided.
      if (targetTitle && c.trackName && titleSim < 0.35) return null;
      if (targetArtist && c.artistName && artistSim < 0.25) return null;

      let score = 0;
      if (c.syncedLyrics) score += 100;
      score += titleSim * 60;
      score += artistSim * 40;
      if (avoidCyrillic && CJK_HANGUL_RE.test(text)) score += 20;
      if (durDiff !== null) {
        score -= Math.min(durDiff, 15);
      } else if (targetDurationSec > 0) {
        score -= 8;
      }
      return { text, score };
    })
    .filter((x): x is { text: string; score: number } => x !== null);

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);
  return scored[0]!.text;
}

function logPipelineError(label: string, err: NodeJS.ErrnoException | null) {
  if (!err || err.code === 'ERR_STREAM_PREMATURE_CLOSE' || err.code === 'ECONNRESET') return;
  console.error(`${label} stream error:`, err.message);
}

function decodeLyricsBuffer(buf: Buffer): string {
  // Strip UTF-8 BOM if present.
  let data = buf;
  if (data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    data = data.subarray(3);
  }
  const utf8 = data.toString('utf8');
  if (utf8.includes('\uFFFD')) {
    try {
      return new TextDecoder('windows-1251').decode(data);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

async function findSidecarLrc(rootPath: string, relPath: string, audioPath: string): Promise<string | null> {
  const audioStemLower = path.parse(audioPath).name.toLowerCase();
  const dir = path.dirname(audioPath);
  const relDir = path.dirname(relPath);
  try {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    const match = entries.find(
      (e) =>
        e.isFile() &&
        path.extname(e.name).toLowerCase() === '.lrc' &&
        path.parse(e.name).name.toLowerCase() === audioStemLower
    );
    if (!match) return null;
    const lrcRel = relDir === '.' ? match.name : path.join(relDir, match.name);
    return await resolveContainedFileAsync(rootPath, lrcRel);
  } catch {
    return null;
  }
}

async function sendCoverFile(
  req: Request,
  res: Response,
  cacheDir: string,
  coverHash: string | null
) {
  if (!coverHash) throw Errors.notFound('No cover art');
  const size = req.query.size === 'full' ? 'full' : 'thumb';
  const coverPath = await resolveCoverFileAsync(cacheDir, coverHash, size);
  if (!coverPath) throw Errors.notFound('Cover file not found');

  const etag = `"${coverHash}-${size}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'image/webp');

  if (parseIfNoneMatch(req.headers['if-none-match'], etag)) {
    res.status(304).end();
    return;
  }
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  pipeline(fs.createReadStream(coverPath), res, (err) => logPipelineError('cover', err));
}

export function createMediaRouter(config: AppConfig, db: SqliteDb, discover?: DiscoverService) {
  const router = Router();
  const lyricsFlight = new SingleFlight<{
    trackId: string;
    content: string | null;
    isSynced: boolean;
    source: string;
  }>();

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

      const filePath = await resolveContainedFileAsync(track.root_path, track.rel_path);
      if (!filePath) {
        throw Errors.notFound('Audio file unavailable');
      }

      const streamed = await sendAudioFileStream(req, res, {
        filePath,
        contentType: track.mime_type,
        etag: `"${track.content_etag}"`,
        logLabel: 'stream',
      });
      if (!streamed) {
        throw Errors.notFound('Audio file unavailable');
      }
    })
  );

  router.get(
    '/tracks/:id/cover',
    asyncHandler(async (req, res) => {
      const row = db
        .prepare('SELECT cover_hash FROM tracks WHERE id = ?')
        .get(req.params.id) as { cover_hash: string | null } | undefined;
      if (!row) throw Errors.notFound('Track not found');
      await sendCoverFile(req, res, config.cacheDir, row.cover_hash);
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
      await sendCoverFile(req, res, config.cacheDir, coverHash);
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
      await sendCoverFile(req, res, config.cacheDir, cover?.cover_hash ?? null);
    })
  );

  router.get(
    '/tracks/:id/lyrics',
    asyncHandler(async (req, res) => {
      let trackId = String(req.params.id);
      const extMatch = /^ext:(deezer|itunes):([a-zA-Z0-9_-]{1,64})$/.exec(trackId);
      if (extMatch) {
        const linked = db
          .prepare(`
            SELECT l.track_id
            FROM external_track_links l
            JOIN tracks t ON t.id = l.track_id AND t.is_available = 1
            WHERE l.provider = ? AND l.external_id = ?
          `)
          .get(extMatch[1], extMatch[2]) as { track_id: string } | undefined;
        if (linked) {
          trackId = linked.track_id;
        } else {
          if (!discover) {
            res.json({ trackId, content: null, isSynced: false, source: 'none' });
            return;
          }
          const extMeta = await discover.resolveTrackMetadata(
            extMatch[1] as 'deezer' | 'itunes',
            extMatch[2]!
          );
          if (!extMeta?.title || !extMeta?.artist) {
            res.json({ trackId, content: null, isSynced: false, source: 'none' });
            return;
          }
          const settings = getServerSettings(db, config);
          if (!settings.lyricsAutoFetch) {
            res.json({ trackId, content: null, isSynced: false, source: 'none' });
            return;
          }
          const extHasCyrillic =
            CYRILLIC_RE.test(extMeta.title) ||
            CYRILLIC_RE.test(extMeta.artist) ||
            CYRILLIC_RE.test(extMeta.album);
          const primaryArtist = splitArtistCredits(extMeta.artist)[0] ?? extMeta.artist;
          let content: string | null = null;
          let source: 'lrclib' | 'none' = 'none';
          try {
            const url = new URL('https://lrclib.net/api/get');
            url.searchParams.set('track_name', extMeta.title);
            url.searchParams.set('artist_name', primaryArtist);
            if (extMeta.album) url.searchParams.set('album_name', extMeta.album);
            const upstream = await fetch(url.toString(), {
              headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
              signal: AbortSignal.timeout(config.upstreamTimeoutMs),
            });
            if (upstream.ok) {
              const data = (await upstream.json()) as LrclibCandidate;
              const candidate = data.syncedLyrics || data.plainLyrics || null;
              if (candidate && (extHasCyrillic || !isPredominantlyCyrillic(candidate))) {
                content = candidate;
                source = 'lrclib';
              }
            }
            if (!content) {
              const searchUrl = new URL('https://lrclib.net/api/search');
              searchUrl.searchParams.set('track_name', extMeta.title);
              searchUrl.searchParams.set('artist_name', primaryArtist);
              const searchRes = await fetch(searchUrl.toString(), {
                headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
                signal: AbortSignal.timeout(config.upstreamTimeoutMs),
              });
              if (searchRes.ok) {
                const list = (await searchRes.json()) as unknown;
                if (Array.isArray(list)) {
                  const picked = pickBestLrclibCandidate(
                    list as LrclibCandidate[],
                    0,
                    !extHasCyrillic,
                    extMeta.title,
                    extMeta.artist
                  );
                  if (picked) {
                    content = picked;
                    source = 'lrclib';
                  }
                }
              }
            }
          } catch (err) {
            console.error('External LRCLIB fetch failed:', (err as Error).message);
          }
          res.json({
            trackId,
            content,
            isSynced: content ? LRC_TIME_RE.test(content) : false,
            source,
          });
          return;
        }
      }

      const track = findTrackMedia.get(trackId) as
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

      const payload = await lyricsFlight.run(track.id, async () => {
        const trackHasCyrillic =
          CYRILLIC_RE.test(track.title) ||
          CYRILLIC_RE.test(track.artist_name) ||
          CYRILLIC_RE.test(track.album_title);

        const cached = db
          .prepare('SELECT content, is_synced, source, fetched_at FROM lyrics_cache WHERE track_id = ?')
          .get(track.id) as
          | { content: string | null; is_synced: number; source: string; fetched_at: string }
          | undefined;

        const cachedAgeMs = cached?.fetched_at ? Date.now() - Date.parse(cached.fetched_at) : Infinity;
        const cachedNoneExpired = cached?.source === 'none' && (!Number.isFinite(cachedAgeMs) || cachedAgeMs > LYRICS_NONE_TTL_MS);

        // Re-check cached LRCLIB fan-translated Russian lyrics for non-Cyrillic tracks (e.g. Japanese songs)
        // at most once per 24h so romanized Russian tracks do not hit LRCLIB on every GET.
        const cachedLooksTranslated =
          cached?.source === 'lrclib' &&
          !trackHasCyrillic &&
          Boolean(cached.content && isPredominantlyCyrillic(cached.content)) &&
          (!Number.isFinite(cachedAgeMs) || cachedAgeMs > LYRICS_NONE_TTL_MS);

        if (cached && !cachedNoneExpired && !cachedLooksTranslated) {
          return {
            trackId: track.id,
            content: cached.content,
            isSynced: cached.is_synced === 1,
            source: cached.source,
          };
        }

        let content: string | null = null;
        let source: 'lrc_file' | 'embedded' | 'lrclib' | 'none' = 'none';

        const audioPath = await resolveContainedFileAsync(track.root_path, track.rel_path);
        if (audioPath) {
          const lrcPath = await findSidecarLrc(track.root_path, track.rel_path, audioPath);
          if (lrcPath) {
            try {
              const rawBuf = await fs.promises.readFile(lrcPath);
              content = decodeLyricsBuffer(rawBuf);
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

        const settings = getServerSettings(db, config);
        let upstreamFailed = false;
        const primaryArtist = splitArtistCredits(track.artist_name)[0] ?? track.artist_name;

        if (!content && settings.lyricsAutoFetch && track.title && primaryArtist) {
          try {
            const url = new URL('https://lrclib.net/api/get');
            url.searchParams.set('track_name', track.title);
            url.searchParams.set('artist_name', primaryArtist);
            if (track.album_title) url.searchParams.set('album_name', track.album_title);
            if (track.duration_sec > 0) {
              url.searchParams.set('duration', String(Math.round(track.duration_sec)));
            }

            const upstream = await fetch(url.toString(), {
              headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
              signal: AbortSignal.timeout(config.upstreamTimeoutMs),
            });
            if (upstream.ok) {
              const data = (await upstream.json()) as LrclibCandidate;
              const candidate = data.syncedLyrics || data.plainLyrics || null;
              if (candidate && (trackHasCyrillic || !isPredominantlyCyrillic(candidate))) {
                content = candidate;
                source = 'lrclib';
              }
            } else if (upstream.status >= 500 || upstream.status === 429) {
              upstreamFailed = true;
            }

            // Fall back to /api/search when /api/get returned a Russian fan translation or no match.
            if (!content && !upstreamFailed) {
              const searchUrl = new URL('https://lrclib.net/api/search');
              searchUrl.searchParams.set('track_name', track.title);
              searchUrl.searchParams.set('artist_name', primaryArtist);
              const searchRes = await fetch(searchUrl.toString(), {
                headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
                signal: AbortSignal.timeout(config.upstreamTimeoutMs),
              });
              if (searchRes.ok) {
                const list = (await searchRes.json()) as unknown;
                if (Array.isArray(list)) {
                  const picked = pickBestLrclibCandidate(
                    list as LrclibCandidate[],
                    track.duration_sec,
                    !trackHasCyrillic,
                    track.title,
                    track.artist_name
                  );
                  if (picked) {
                    content = picked;
                    source = 'lrclib';
                  }
                }
              } else if (searchRes.status >= 500 || searchRes.status === 429) {
                upstreamFailed = true;
              }
            }
          } catch (err) {
            upstreamFailed = true;
            console.error('LRCLIB fetch failed:', (err as Error).message);
          }
        }

        // Preserve existing cached Russian lyrics when checking a romanized-tag track yields no non-Cyrillic replacement.
        if (!content && cachedLooksTranslated && cached?.content) {
          if (!upstreamFailed) {
            db.prepare('UPDATE lyrics_cache SET fetched_at = ? WHERE track_id = ?').run(
              new Date().toISOString(),
              track.id
            );
          }
          return {
            trackId: track.id,
            content: cached.content,
            isSynced: cached.is_synced === 1,
            source: cached.source,
          };
        }

        const isSynced = content ? LRC_TIME_RE.test(content) : false;
        if (!upstreamFailed || content) {
          db.prepare(`
            INSERT OR REPLACE INTO lyrics_cache (track_id, content, is_synced, source, fetched_at)
            VALUES (?, ?, ?, ?, ?)
          `).run(track.id, content, isSynced ? 1 : 0, source, new Date().toISOString());
        }

        return {
          trackId: track.id,
          content,
          isSynced,
          source,
        };
      });

      res.json(payload);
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

      if (translatedText.trim().length > 0) {
        db.prepare(`
          INSERT OR REPLACE INTO translations_cache (cache_key, target_lang, translated, created_at)
          VALUES (?, ?, ?, ?)
        `).run(cacheKey, parsed.targetLang, translatedText, new Date().toISOString());
      }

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

      if (cached && cached.translated.trim().length > 0) {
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

      // Never cache empty romanization results permanently.
      if (romanizedText.trim().length > 0) {
        db.prepare(`
          INSERT OR REPLACE INTO translations_cache (cache_key, target_lang, translated, created_at)
          VALUES (?, ?, ?, ?)
        `).run(cacheKey, 'romanize', romanizedText, new Date().toISOString());
      }

      res.json({ romanizedText });
    })
  );

  return router;
}
