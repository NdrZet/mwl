import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { splitArtistCredits } from '../../utils/artists';
import { generateId, normalizeKey } from '../../utils/crypto';
import { SingleFlight } from '../../utils/http';
import { sanitizeExternalHttpsUrl } from '../../utils/paths';
import { getServerSettings } from '../../utils/settings';
import { RecJobRecord, RecJobStatus } from './types';

const ENRICH_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ENRICH_MISS_TTL_MS = 24 * 60 * 60 * 1000;
const ENTITY_SYNCED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_LIMIT = 100;
const MAX_BATCH_LIMIT = 500;
const LISTEN_BRAINZ_ALGORITHM =
  'session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30';

const ALLOWED_ENRICH_ORIGINS = new Set<string>([
  'https://api.deezer.com',
  'https://www.theaudiodb.com',
  'https://musicbrainz.org',
  'https://labs.api.listenbrainz.org',
  'https://ws.audioscrobbler.com',
]);

const HOST_MIN_INTERVAL_MS: Readonly<Record<string, number>> = {
  'https://musicbrainz.org': 1100,
  'https://labs.api.listenbrainz.org': 500,
  'https://www.theaudiodb.com': 350,
  'https://ws.audioscrobbler.com': 250,
  'https://api.deezer.com': 150,
};

const SKIPPED_ARTIST_NORMS = new Set<string>([
  '',
  'unknown artist',
  'various artists',
  'various',
  'va',
]);

const IGNORED_TAGS = new Set<string>([
  'seen live',
  'favorites',
  'favourite',
  'favourites',
  'favorite',
  'my favorites',
  'albums i own',
  'awesome',
  'cool',
  'good',
  'love',
  'loved',
  'beautiful',
  'best',
  'great',
  'amazing',
  'nice',
  'check out',
  'to listen',
  'listen',
  'spotify',
  'unknown',
  'other',
  'none',
  'n/a',
  'misc',
  'various',
  'music',
  'songs',
  'track',
  'artist',
  'band',
  'under 2000 listeners',
  'all',
  '0',
]);

interface RecJobRow {
  id: string;
  kind: 'rebuild_index' | 'enrich_metadata' | 'audio_analysis';
  status: RecJobStatus;
  total_items: number;
  processed_items: number;
  succeeded_items: number;
  failed_items: number;
  message: string | null;
  error_text: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

interface ArtistEnrichRow {
  id: string;
  name: string;
  norm_name: string;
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

interface TrackEnrichRow {
  id: string;
  title: string;
  artist_id: string;
  artist_name: string;
  album_title: string;
  genre: string | null;
  genres_json: string | null;
  bpm: number | null;
  replaygain_db: number | null;
  isrc: string | null;
}

interface CacheEnvelope<T> {
  ok: boolean;
  data?: T;
  miss?: boolean;
}

function formatRecJob(row: RecJobRow): RecJobRecord {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    totalItems: row.total_items,
    processedItems: row.processed_items,
    succeededItems: row.succeeded_items,
    failedItems: row.failed_items,
    message: row.message,
    errorText: row.error_text,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
  };
}

function nonEmpty(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseFormedYear(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const y = Math.trunc(raw);
    return y >= 1000 && y <= 2100 ? y : null;
  }
  if (typeof raw !== 'string') return null;
  const match = /^(\d{4})/.exec(raw.trim());
  if (!match?.[1]) return null;
  const y = Number.parseInt(match[1], 10);
  return Number.isFinite(y) && y >= 1000 && y <= 2100 ? y : null;
}

export function sanitizeMbid(raw: unknown): string | null {
  const value = nonEmpty(raw);
  if (!value || value.length > 64) return null;
  const lower = value.toLowerCase();
  if (lower === '0' || lower === 'null' || lower === 'none' || lower === 'n/a') return null;
  if (/\s/.test(value)) return null;
  return value;
}

export function normalizeTag(raw: string): string | null {
  const cleaned = normalizeKey(raw.replace(/^#+/, ''));
  if (!cleaned || cleaned.length < 2 || cleaned.length > 48) return null;
  if (IGNORED_TAGS.has(cleaned)) return null;
  if (/^\d+$/.test(cleaned)) return null;
  return cleaned;
}

export function splitAndNormalizeTags(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[;/,|•]+/)) {
    const tag = normalizeTag(part);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
  }
  return result;
}

export function upsertArtistTags(
  db: SqliteDb,
  artistId: string,
  entries: ReadonlyArray<{ tag: string; weight: number }>,
  source: string,
  nowIso = new Date().toISOString()
): number {
  const deduped = new Map<string, number>();
  for (const entry of entries) {
    const tag = normalizeTag(entry.tag);
    if (!tag) continue;
    const weight = Number.isFinite(entry.weight)
      ? Math.max(0.05, Math.min(1.0, Number(entry.weight.toFixed(4))))
      : 0.5;
    const prev = deduped.get(tag);
    if (prev === undefined || weight > prev) {
      deduped.set(tag, weight);
    }
  }
  if (deduped.size === 0) return 0;

  const stmt = db.prepare(`
    INSERT INTO artist_tags (artist_id, tag, weight, source, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(artist_id, tag, source) DO UPDATE SET
      weight = MAX(artist_tags.weight, excluded.weight),
      updated_at = excluded.updated_at
  `);
  const tx = db.transaction(() => {
    for (const [tag, weight] of deduped) {
      stmt.run(artistId, tag, weight, source, nowIso);
    }
  });
  tx();
  return deduped.size;
}

export function upsertTrackTags(
  db: SqliteDb,
  trackId: string,
  entries: ReadonlyArray<{ tag: string; weight: number }>,
  source: string,
  nowIso = new Date().toISOString()
): number {
  const deduped = new Map<string, number>();
  for (const entry of entries) {
    const tag = normalizeTag(entry.tag);
    if (!tag) continue;
    const weight = Number.isFinite(entry.weight)
      ? Math.max(0.05, Math.min(1.0, Number(entry.weight.toFixed(4))))
      : 0.5;
    const prev = deduped.get(tag);
    if (prev === undefined || weight > prev) {
      deduped.set(tag, weight);
    }
  }
  if (deduped.size === 0) return 0;

  const stmt = db.prepare(`
    INSERT INTO track_tags (track_id, tag, weight, source, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(track_id, tag, source) DO UPDATE SET
      weight = MAX(track_tags.weight, excluded.weight),
      updated_at = excluded.updated_at
  `);
  const tx = db.transaction(() => {
    for (const [tag, weight] of deduped) {
      stmt.run(trackId, tag, weight, source, nowIso);
    }
  });
  tx();
  return deduped.size;
}

function stripDiacriticsAndPunct(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function tokenOverlapScore(a: string, b: string): number {
  const normA = stripDiacriticsAndPunct(a);
  const normB = stripDiacriticsAndPunct(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  if (normA.includes(normB) || normB.includes(normA)) return 0.75;
  const setA = new Set(normA.split(' ').filter(Boolean));
  const setB = new Set(normB.split(' ').filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const tok of setA) {
    if (setB.has(tok)) shared++;
  }
  return shared / Math.max(setA.size, setB.size);
}

function artistNamesMatch(candidate: string, target: string): boolean {
  if (normalizeKey(candidate) === normalizeKey(target)) return true;
  const cleanA = stripDiacriticsAndPunct(candidate);
  const cleanB = stripDiacriticsAndPunct(target);
  return Boolean(cleanA && cleanA === cleanB);
}

function escapeLucenePhrase(value: string): string {
  return value.replace(/[\\+\-&|!(){}[\]^"~*?:\/]/g, ' ').replace(/\s+/g, ' ').trim();
}

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (Array.isArray(value)) return value;
  if (value !== null && value !== undefined) return [value];
  return [];
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(new Error('ABORTED'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('ABORTED'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function combineAbortSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (timeoutSignal.aborted || externalSignal.aborted) {
    controller.abort();
  } else {
    timeoutSignal.addEventListener('abort', abort, { once: true });
    externalSignal.addEventListener('abort', abort, { once: true });
  }
  return controller.signal;
}

class HostRateLimiter {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly nextAllowedAt = new Map<string, number>();

  constructor(private readonly isTestEnv: boolean) {}

  async acquire(origin: string, signal?: AbortSignal): Promise<void> {
    const minInterval = this.isTestEnv ? 0 : (HOST_MIN_INTERVAL_MS[origin] ?? 200);
    if (minInterval <= 0) {
      if (signal?.aborted) throw new Error('ABORTED');
      return;
    }

    const previous = this.queues.get(origin) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.queues.set(origin, chained);

    try {
      await previous;
      if (signal?.aborted) throw new Error('ABORTED');
      const now = Date.now();
      const targetAt = this.nextAllowedAt.get(origin) ?? 0;
      const waitMs = targetAt - now;
      if (waitMs > 0) {
        await sleepAbortable(waitMs, signal);
      }
      this.nextAllowedAt.set(origin, Date.now() + minInterval);
    } finally {
      release();
      if (this.queues.get(origin) === chained) {
        this.queues.delete(origin);
      }
    }
  }
}

export class MetadataEnrichmentService {
  private readonly fetchFlight = new SingleFlight<unknown>();
  private readonly artistFlight = new SingleFlight<void>();
  private readonly rateLimiter: HostRateLimiter;
  private readonly cancelledJobs = new Set<string>();
  private activeJobId: string | null = null;
  private activeAbortController: AbortController | null = null;
  private activePromise: Promise<void> | null = null;
  private disposed = false;

  constructor(
    private readonly db: SqliteDb,
    private readonly config: AppConfig
  ) {
    this.rateLimiter = new HostRateLimiter(config.nodeEnv === 'test');
    try {
      const nowIso = new Date().toISOString();
      this.db
        .prepare(`
          UPDATE rec_jobs
          SET status = 'failed',
              error_text = 'Interrupted by server restart',
              finished_at = ?
          WHERE kind = 'enrich_metadata' AND status IN ('queued', 'running')
        `)
        .run(nowIso);
    } catch {
      // Ignore if table does not exist in isolated construction scenarios.
    }
  }

  private redactSecrets(text: string): string {
    let cleaned = text.replace(/([?&]api_key=)[^&\s"']+/gi, '$1[REDACTED]');
    if (this.config.lastfmApiKey) {
      cleaned = cleaned.split(this.config.lastfmApiKey).join('[REDACTED]');
      const encoded = encodeURIComponent(this.config.lastfmApiKey);
      if (encoded !== this.config.lastfmApiKey) {
        cleaned = cleaned.split(encoded).join('[REDACTED]');
      }
    }
    return cleaned;
  }

  private getCache<T>(key: string): CacheEnvelope<T> | null {
    if (this.disposed) return null;
    const row = this.db
      .prepare('SELECT payload_json, expires_at FROM external_cache WHERE cache_key = ?')
      .get(key) as { payload_json: string; expires_at: string } | undefined;
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) {
      this.db.prepare('DELETE FROM external_cache WHERE cache_key = ?').run(key);
      return null;
    }
    try {
      return JSON.parse(row.payload_json) as CacheEnvelope<T>;
    } catch {
      return null;
    }
  }

  private setCache(key: string, payload: unknown, ttlMs: number): void {
    if (this.disposed) return;
    const now = Date.now();
    this.db
      .prepare(`
        INSERT OR REPLACE INTO external_cache (cache_key, payload_json, expires_at, created_at)
        VALUES (?, ?, ?, ?)
      `)
      .run(
        key,
        JSON.stringify(payload),
        new Date(now + ttlMs).toISOString(),
        new Date(now).toISOString()
      );
  }

  private hasFreshSyncMarker(key: string): boolean {
    if (this.disposed) return true;
    const row = this.db
      .prepare('SELECT expires_at FROM external_cache WHERE cache_key = ?')
      .get(key) as { expires_at: string } | undefined;
    return row !== undefined && Date.parse(row.expires_at) > Date.now();
  }

  private markEntitySynced(key: string): void {
    this.setCache(key, { synced: true }, ENTITY_SYNCED_TTL_MS);
  }

  private async fetchPinnedJson<T>(
    rawUrl: string,
    opts: {
      cacheKey: string;
      bypassCache?: boolean;
      signal?: AbortSignal;
      isEmpty?: (data: T) => boolean;
    }
  ): Promise<T | null> {
    if (this.disposed || opts.signal?.aborted) return null;
    const settings = getServerSettings(this.db, this.config);
    if (!settings.externalMetadataEnabled) return null;

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return null;
    }
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      (parsed.port && parsed.port !== '443') ||
      !ALLOWED_ENRICH_ORIGINS.has(parsed.origin)
    ) {
      throw new Error(`DISALLOWED_ENRICH_ORIGIN:${parsed.origin}`);
    }

    if (
      (parsed.origin === 'https://musicbrainz.org' ||
        parsed.origin === 'https://labs.api.listenbrainz.org') &&
      !settings.listenBrainzEnabled
    ) {
      return null;
    }
    if (
      parsed.origin === 'https://ws.audioscrobbler.com' &&
      (!settings.lastfmEnabled || !this.config.lastfmApiKey)
    ) {
      return null;
    }

    if (!opts.bypassCache) {
      const cached = this.getCache<T>(opts.cacheKey);
      if (cached) {
        return cached.ok ? (cached.data ?? null) : null;
      }
    }

    const result = await this.fetchFlight.run(opts.cacheKey, async () => {
      if (!opts.bypassCache) {
        const rechecked = this.getCache<T>(opts.cacheKey);
        if (rechecked) {
          return rechecked.ok ? (rechecked.data ?? null) : null;
        }
      }

      const headers: Record<string, string> = {
        Accept: 'application/json',
        'User-Agent':
          parsed.origin === 'https://musicbrainz.org' ||
          parsed.origin === 'https://labs.api.listenbrainz.org'
            ? this.config.musicBrainzContact
            : 'MWL-Streaming-Server/2.0',
      };

      for (let attempt = 0; attempt < 2; attempt++) {
        if (this.disposed || opts.signal?.aborted) return null;
        const freshSettings = getServerSettings(this.db, this.config);
        if (!freshSettings.externalMetadataEnabled) return null;

        try {
          await this.rateLimiter.acquire(parsed.origin, opts.signal);
        } catch {
          return null;
        }

        if (this.disposed || opts.signal?.aborted) return null;

        let res: Response;
        try {
          res = await globalThis.fetch(parsed.toString(), {
            headers,
            redirect: 'manual',
            signal: combineAbortSignals(this.config.upstreamTimeoutMs, opts.signal),
          });
        } catch {
          return null;
        }

        if (res.status === 429 || res.status === 503) {
          if (attempt === 0 && !this.disposed && !opts.signal?.aborted) {
            const retryAfterSec = Number.parseFloat(res.headers.get('retry-after') ?? '');
            const backoffMs =
              this.config.nodeEnv === 'test'
                ? 0
                : Number.isFinite(retryAfterSec) && retryAfterSec > 0
                  ? Math.min(3000, Math.round(retryAfterSec * 1000))
                  : 1000;
            try {
              await sleepAbortable(backoffMs, opts.signal);
            } catch {
              return null;
            }
            continue;
          }
          return null;
        }

        if (res.status === 404) {
          this.setCache(opts.cacheKey, { ok: false, miss: true } satisfies CacheEnvelope<T>, ENRICH_MISS_TTL_MS);
          return null;
        }

        if (!res.ok) {
          return null;
        }

        let data: T;
        try {
          data = (await res.json()) as T;
        } catch {
          return null;
        }

        // Detect provider-level JSON error envelopes so quota errors are never cached as misses.
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          const rec = data as Record<string, unknown>;
          if (parsed.origin === 'https://api.deezer.com' && rec.error) {
            const errObj = rec.error as Record<string, unknown>;
            if (errObj.code === 4) {
              // Deezer quota limit exceeded — transient, do not cache.
              return null;
            }
            this.setCache(opts.cacheKey, { ok: false, miss: true } satisfies CacheEnvelope<T>, ENRICH_MISS_TTL_MS);
            return null;
          }
          if (parsed.origin === 'https://ws.audioscrobbler.com' && typeof rec.error === 'number') {
            if (rec.error === 6) {
              // Last.fm "not found"
              this.setCache(opts.cacheKey, { ok: false, miss: true } satisfies CacheEnvelope<T>, ENRICH_MISS_TTL_MS);
            }
            return null;
          }
        }

        if (opts.isEmpty?.(data)) {
          this.setCache(opts.cacheKey, { ok: false, miss: true } satisfies CacheEnvelope<T>, ENRICH_MISS_TTL_MS);
          return null;
        }

        this.setCache(opts.cacheKey, { ok: true, data } satisfies CacheEnvelope<T>, ENRICH_CACHE_TTL_MS);
        return data;
      }

      return null;
    });

    return (result as T | null) ?? null;
  }

  private resolveLocalArtistId(
    selfArtistId: string,
    relatedNormName: string,
    relatedMbid?: string | null
  ): string | null {
    if (this.disposed) return null;
    const mbid = sanitizeMbid(relatedMbid);
    if (mbid) {
      const byMbid = this.db
        .prepare('SELECT id FROM artists WHERE mb_artist_id = ? AND id != ? LIMIT 1')
        .get(mbid, selfArtistId) as { id: string } | undefined;
      if (byMbid) return byMbid.id;
    }
    if (relatedNormName) {
      const byNorm = this.db
        .prepare('SELECT id FROM artists WHERE norm_name = ? AND id != ? LIMIT 1')
        .get(relatedNormName, selfArtistId) as { id: string } | undefined;
      if (byNorm) return byNorm.id;
    }
    return null;
  }

  private upsertArtistRelations(
    artistId: string,
    relations: ReadonlyArray<{
      name: string;
      mbid?: string | null;
      weight: number;
      rank: number;
    }>,
    source: string,
    selfNormName: string
  ): number {
    if (this.disposed || relations.length === 0) return 0;
    const nowIso = new Date().toISOString();
    const seen = new Set<string>();
    const prepared: Array<{
      name: string;
      normName: string;
      localId: string | null;
      weight: number;
      rank: number;
    }> = [];

    for (const rel of relations) {
      const name = nonEmpty(rel.name);
      if (!name) continue;
      const normName = normalizeKey(name);
      if (!normName || normName === selfNormName || SKIPPED_ARTIST_NORMS.has(normName) || seen.has(normName)) {
        continue;
      }
      seen.add(normName);
      const localId = this.resolveLocalArtistId(artistId, normName, rel.mbid);
      const weight = Number.isFinite(rel.weight)
        ? Math.max(0.05, Math.min(1.0, Number(rel.weight.toFixed(4))))
        : Number((1 / (1 + rel.rank * 0.12)).toFixed(4));
      prepared.push({ name, normName, localId, weight, rank: rel.rank });
    }

    if (prepared.length === 0) return 0;

    const stmt = this.db.prepare(`
      INSERT INTO artist_relations (
        artist_id, related_name, related_norm_name, related_local_artist_id,
        source, weight, rank, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(artist_id, related_norm_name, source) DO UPDATE SET
        related_name = excluded.related_name,
        related_local_artist_id = COALESCE(excluded.related_local_artist_id, artist_relations.related_local_artist_id),
        weight = excluded.weight,
        rank = excluded.rank,
        synced_at = excluded.synced_at
    `);
    const tx = this.db.transaction(() => {
      for (const item of prepared) {
        stmt.run(artistId, item.name, item.normName, item.localId, source, item.weight, item.rank, nowIso);
      }
    });
    tx();
    return prepared.length;
  }

  relinkLocalArtists(): number {
    if (this.disposed) return 0;
    const info = this.db
      .prepare(`
        UPDATE artist_relations
        SET related_local_artist_id = (
          SELECT ar.id
          FROM artists ar
          WHERE ar.norm_name = artist_relations.related_norm_name
            AND ar.id != artist_relations.artist_id
          LIMIT 1
        )
        WHERE related_local_artist_id IS NULL
          AND EXISTS (
            SELECT 1
            FROM artists ar
            WHERE ar.norm_name = artist_relations.related_norm_name
              AND ar.id != artist_relations.artist_id
          )
      `)
      .run();
    return info.changes;
  }

  private async enrichArtist(
    artist: ArtistEnrichRow,
    opts: { force?: boolean; signal?: AbortSignal } = {}
  ): Promise<boolean> {
    if (this.disposed || opts.signal?.aborted) return false;
    const settings = getServerSettings(this.db, this.config);
    if (!settings.externalMetadataEnabled) return false;
    if (SKIPPED_ARTIST_NORMS.has(artist.norm_name)) {
      this.markEntitySynced(`enrich:artist_synced:${artist.id}`);
      return false;
    }

    const force = Boolean(opts.force);
    let enrichedAny = false;
    let banner = sanitizeExternalHttpsUrl(artist.banner_url);
    let thumb = sanitizeExternalHttpsUrl(artist.thumb_url);
    let bioEn = nonEmpty(artist.bio_en);
    let bioRu = nonEmpty(artist.bio_ru);
    let genre = nonEmpty(artist.genre);
    let style = nonEmpty(artist.style);
    let mood = nonEmpty(artist.mood);
    let country = nonEmpty(artist.country);
    let formedYear = artist.formed_year;
    let mbArtistId = sanitizeMbid(artist.mb_artist_id);
    let artistRowChanged = false;

    // 1. Deezer: artist search -> related artists (top 20)
    const dzSearchUrl = new URL('https://api.deezer.com/search/artist');
    dzSearchUrl.searchParams.set('q', artist.name);
    dzSearchUrl.searchParams.set('limit', '5');
    const dzSearch = await this.fetchPinnedJson<{
      data?: Array<{
        id?: number | string;
        name?: string;
        picture_xl?: string;
        picture_big?: string;
        picture_medium?: string;
      }>;
    }>(dzSearchUrl.toString(), {
      cacheKey: `enrich:deezer:artist_search:${artist.norm_name}`,
      bypassCache: force,
      signal: opts.signal,
      isEmpty: (d) => !Array.isArray(d.data) || d.data.length === 0,
    });

    const dzList = Array.isArray(dzSearch?.data) ? dzSearch.data : [];
    const dzHit =
      dzList.find((item) => item.name && artistNamesMatch(item.name, artist.name)) ??
      dzList.find((item) => item.name && tokenOverlapScore(item.name, artist.name) >= 0.6);

    if (dzHit?.id !== undefined) {
      if (!thumb) {
        const dzPic =
          sanitizeExternalHttpsUrl(dzHit.picture_xl) ??
          sanitizeExternalHttpsUrl(dzHit.picture_big) ??
          sanitizeExternalHttpsUrl(dzHit.picture_medium);
        if (dzPic) {
          thumb = dzPic;
          banner = banner ?? dzPic;
          artistRowChanged = true;
        }
      }

      const dzRelated = await this.fetchPinnedJson<{
        data?: Array<{ id?: number | string; name?: string }>;
      }>(`https://api.deezer.com/artist/${encodeURIComponent(String(dzHit.id))}/related?limit=20`, {
        cacheKey: `enrich:deezer:artist_related:${String(dzHit.id)}`,
        bypassCache: force,
        signal: opts.signal,
        isEmpty: (d) => !Array.isArray(d.data) || d.data.length === 0,
      });

      const relItems = (Array.isArray(dzRelated?.data) ? dzRelated.data : [])
        .slice(0, 20)
        .map((item, rank) => ({
          name: typeof item.name === 'string' ? item.name.trim() : '',
          weight: 1 / (1 + rank * 0.12),
          rank,
        }))
        .filter((item) => item.name.length > 0);

      if (this.upsertArtistRelations(artist.id, relItems, 'deezer', artist.norm_name) > 0) {
        enrichedAny = true;
      }
    }

    if (this.disposed || opts.signal?.aborted) return enrichedAny;

    // 2. TheAudioDB: bio, artwork, genre, style, mood, country, formed_year, mb_artist_id
    if (force || !genre || !style || !mood || !mbArtistId) {
      const adbUrl = new URL('https://www.theaudiodb.com/api/v1/json/123/search.php');
      adbUrl.searchParams.set('s', artist.name);
      const adbRes = await this.fetchPinnedJson<{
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
      }>(adbUrl.toString(), {
        cacheKey: `enrich:theaudiodb:artist:${artist.norm_name}`,
        bypassCache: force,
        signal: opts.signal,
        isEmpty: (d) => !Array.isArray(d.artists) || d.artists.length === 0,
      });

      const adbList = Array.isArray(adbRes?.artists) ? adbRes.artists : [];
      const adbHit = adbList.find((item) => item.strArtist && artistNamesMatch(item.strArtist, artist.name));
      if (adbHit) {
        const nextBanner =
          sanitizeExternalHttpsUrl(adbHit.strArtistFanart) ??
          sanitizeExternalHttpsUrl(adbHit.strArtistBanner) ??
          sanitizeExternalHttpsUrl(adbHit.strArtistWideThumb);
        const nextThumb = sanitizeExternalHttpsUrl(adbHit.strArtistThumb);
        const nextBioEn = nonEmpty(adbHit.strBiographyEN);
        const nextBioRu = nonEmpty(adbHit.strBiographyRU);
        const nextGenre = nonEmpty(adbHit.strGenre);
        const nextStyle = nonEmpty(adbHit.strStyle);
        const nextMood = nonEmpty(adbHit.strMood);
        const nextCountry = nonEmpty(adbHit.strCountry);
        const nextFormedYear = parseFormedYear(adbHit.intFormedYear);
        const nextMbid = sanitizeMbid(adbHit.strMusicBrainzID);

        if (nextBanner && nextBanner !== banner) { banner = nextBanner; artistRowChanged = true; }
        if (nextThumb && nextThumb !== thumb) { thumb = nextThumb; artistRowChanged = true; }
        if (nextBioEn && nextBioEn !== bioEn) { bioEn = nextBioEn; artistRowChanged = true; }
        if (nextBioRu && nextBioRu !== bioRu) { bioRu = nextBioRu; artistRowChanged = true; }
        if (nextGenre && nextGenre !== genre) { genre = nextGenre; artistRowChanged = true; }
        if (nextStyle && nextStyle !== style) { style = nextStyle; artistRowChanged = true; }
        if (nextMood && nextMood !== mood) { mood = nextMood; artistRowChanged = true; }
        if (nextCountry && nextCountry !== country) { country = nextCountry; artistRowChanged = true; }
        if (nextFormedYear !== null && nextFormedYear !== formedYear) {
          formedYear = nextFormedYear;
          artistRowChanged = true;
        }
        if (nextMbid && nextMbid !== mbArtistId) {
          mbArtistId = nextMbid;
          artistRowChanged = true;
        }

        const adbTags: Array<{ tag: string; weight: number }> = [
          ...splitAndNormalizeTags(nextGenre).map((tag) => ({ tag, weight: 1.0 })),
          ...splitAndNormalizeTags(nextStyle).map((tag) => ({ tag, weight: 0.85 })),
          ...splitAndNormalizeTags(nextMood).map((tag) => ({ tag, weight: 0.75 })),
        ];
        if (!this.disposed && upsertArtistTags(this.db, artist.id, adbTags, 'theaudiodb') > 0) {
          enrichedAny = true;
        }
      }
    }

    if (this.disposed || opts.signal?.aborted) return enrichedAny;

    // 3. MusicBrainz + ListenBrainz Labs (when listenBrainzEnabled)
    const currentSettings = getServerSettings(this.db, this.config);
    if (currentSettings.externalMetadataEnabled && currentSettings.listenBrainzEnabled) {
      if (!mbArtistId) {
        const escaped = escapeLucenePhrase(artist.name);
        if (escaped) {
          const mbUrl = new URL('https://musicbrainz.org/ws/2/artist');
          mbUrl.searchParams.set('query', `artist:"${escaped}"`);
          mbUrl.searchParams.set('fmt', 'json');
          mbUrl.searchParams.set('limit', '3');

          const mbRes = await this.fetchPinnedJson<{
            artists?: Array<{
              id?: string;
              name?: string;
              score?: number | string;
              country?: string;
              'life-span'?: { begin?: string };
              tags?: Array<{ name?: string; count?: number }>;
            }>;
          }>(mbUrl.toString(), {
            cacheKey: `enrich:musicbrainz:artist:${artist.norm_name}`,
            bypassCache: force,
            signal: opts.signal,
            isEmpty: (d) => !Array.isArray(d.artists) || d.artists.length === 0,
          });

          const mbCandidates = (Array.isArray(mbRes?.artists) ? mbRes.artists : []).filter(
            (a) => Number(a.score ?? 0) >= 85 && Boolean(sanitizeMbid(a.id))
          );
          const mbHit =
            mbCandidates.find((a) => a.name && artistNamesMatch(a.name, artist.name)) ??
            mbCandidates.sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0))[0];

          if (mbHit) {
            const nextMbid = sanitizeMbid(mbHit.id);
            if (nextMbid) {
              mbArtistId = nextMbid;
              artistRowChanged = true;
              enrichedAny = true;
            }
            if (!country) {
              const nextCountry = nonEmpty(mbHit.country);
              if (nextCountry) {
                country = nextCountry;
                artistRowChanged = true;
              }
            }
            if (formedYear === null) {
              const nextYear = parseFormedYear(mbHit['life-span']?.begin);
              if (nextYear !== null) {
                formedYear = nextYear;
                artistRowChanged = true;
              }
            }
            const rawTags = Array.isArray(mbHit.tags) ? mbHit.tags : [];
            if (rawTags.length > 0 && !this.disposed) {
              const sorted = [...rawTags]
                .filter((t) => typeof t.name === 'string' && t.name.trim().length > 0)
                .sort((a, b) => Number(b.count ?? 0) - Number(a.count ?? 0))
                .slice(0, 10);
              const maxCount = Math.max(1, ...sorted.map((t) => Number(t.count ?? 1)));
              const mbTags = sorted.map((t) => ({
                tag: t.name!,
                weight: Math.max(0.2, Math.min(1.0, Number(t.count ?? 1) / maxCount)),
              }));
              if (upsertArtistTags(this.db, artist.id, mbTags, 'musicbrainz') > 0) {
                enrichedAny = true;
              }
            }
          }
        }
      }

      if (mbArtistId && !this.disposed && !opts.signal?.aborted) {
        const lbUrl = new URL('https://labs.api.listenbrainz.org/similar-artists/json');
        lbUrl.searchParams.set('artist_mbids', mbArtistId);
        lbUrl.searchParams.set('algorithm', LISTEN_BRAINZ_ALGORITHM);

        const lbRes = await this.fetchPinnedJson<
          | Array<{
              artist_mbid?: string;
              similar_artist_mbid?: string;
              name?: string;
              artist_name?: string;
              similar_artist_name?: string;
              score?: number;
            }>
          | {
              data?: Array<{
                artist_mbid?: string;
                similar_artist_mbid?: string;
                name?: string;
                artist_name?: string;
                similar_artist_name?: string;
                score?: number;
              }>;
            }
        >(lbUrl.toString(), {
          cacheKey: `enrich:listenbrainz:similar_artists:${mbArtistId}`,
          bypassCache: force,
          signal: opts.signal,
          isEmpty: (d) => {
            const list = Array.isArray(d) ? d : Array.isArray(d?.data) ? d.data : [];
            return list.length === 0;
          },
        });

        const lbList = Array.isArray(lbRes)
          ? lbRes
          : Array.isArray(lbRes?.data)
            ? lbRes.data
            : [];
        const filteredLb = lbList
          .map((item) => {
            const itemMbid = sanitizeMbid(item.similar_artist_mbid ?? item.artist_mbid);
            const itemName = nonEmpty(item.similar_artist_name ?? item.artist_name ?? item.name);
            const rawScore = typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : null;
            return { mbid: itemMbid, name: itemName, rawScore };
          })
          .filter((item): item is { mbid: string | null; name: string; rawScore: number | null } => {
            if (!item.name) return false;
            if (item.mbid && item.mbid === mbArtistId) return false;
            if (normalizeKey(item.name) === artist.norm_name) return false;
            return true;
          })
          .sort((a, b) => (b.rawScore ?? 0) - (a.rawScore ?? 0))
          .slice(0, 25);

        if (filteredLb.length > 0) {
          const maxScore = Math.max(0, ...filteredLb.map((x) => x.rawScore ?? 0));
          const lbRelations = filteredLb.map((item, rank) => {
            let weight: number;
            if (item.rawScore !== null && item.rawScore > 0) {
              weight = maxScore > 1 ? item.rawScore / maxScore : item.rawScore;
            } else {
              weight = 1 / (1 + rank * 0.12);
            }
            return {
              name: item.name,
              mbid: item.mbid,
              weight,
              rank,
            };
          });
          if (this.upsertArtistRelations(artist.id, lbRelations, 'listenbrainz', artist.norm_name) > 0) {
            enrichedAny = true;
          }
        }
      }
    }

    if (this.disposed || opts.signal?.aborted) return enrichedAny;

    // 4. Last.fm (when lastfmEnabled && config.lastfmApiKey)
    const lfmSettings = getServerSettings(this.db, this.config);
    if (lfmSettings.externalMetadataEnabled && lfmSettings.lastfmEnabled && this.config.lastfmApiKey) {
      const simUrl = new URL('https://ws.audioscrobbler.com/2.0/');
      simUrl.searchParams.set('method', 'artist.getsimilar');
      simUrl.searchParams.set('artist', artist.name);
      simUrl.searchParams.set('limit', '20');
      simUrl.searchParams.set('autocorrect', '1');
      simUrl.searchParams.set('api_key', this.config.lastfmApiKey);
      simUrl.searchParams.set('format', 'json');

      const lfmSim = await this.fetchPinnedJson<{
        similarartists?: {
          artist?:
            | Array<{ name?: string; mbid?: string; match?: string | number }>
            | { name?: string; mbid?: string; match?: string | number };
        };
      }>(simUrl.toString(), {
        cacheKey: `enrich:lastfm:artist_similar:${artist.norm_name}`,
        bypassCache: force,
        signal: opts.signal,
        isEmpty: (d) => asArray(d.similarartists?.artist).length === 0,
      });

      const simItems = asArray(lfmSim?.similarartists?.artist)
        .slice(0, 20)
        .map((item, rank) => {
          const parsedMatch = Number(item.match);
          const weight =
            Number.isFinite(parsedMatch) && parsedMatch > 0
              ? Math.max(0.05, Math.min(1.0, parsedMatch))
              : 1 / (1 + rank * 0.12);
          return {
            name: typeof item.name === 'string' ? item.name.trim() : '',
            mbid: sanitizeMbid(item.mbid),
            weight,
            rank,
          };
        })
        .filter((item) => item.name.length > 0);

      if (this.upsertArtistRelations(artist.id, simItems, 'lastfm', artist.norm_name) > 0) {
        enrichedAny = true;
      }

      if (!this.disposed && !opts.signal?.aborted) {
        const tagUrl = new URL('https://ws.audioscrobbler.com/2.0/');
        tagUrl.searchParams.set('method', 'artist.gettoptags');
        tagUrl.searchParams.set('artist', artist.name);
        tagUrl.searchParams.set('autocorrect', '1');
        tagUrl.searchParams.set('api_key', this.config.lastfmApiKey);
        tagUrl.searchParams.set('format', 'json');

        const lfmTags = await this.fetchPinnedJson<{
          toptags?: {
            tag?:
              | Array<{ name?: string; count?: string | number }>
              | { name?: string; count?: string | number };
          };
        }>(tagUrl.toString(), {
          cacheKey: `enrich:lastfm:artist_tags:${artist.norm_name}`,
          bypassCache: force,
          signal: opts.signal,
          isEmpty: (d) => asArray(d.toptags?.tag).length === 0,
        });

        const tagEntries = asArray(lfmTags?.toptags?.tag)
          .map((t) => ({
            tag: typeof t.name === 'string' ? t.name : '',
            count: Number(t.count ?? 0),
          }))
          .filter((t) => normalizeTag(t.tag) !== null)
          .sort((a, b) => b.count - a.count)
          .slice(0, 8)
          .map((t) => ({
            tag: t.tag,
            weight: Math.max(0.05, Math.min(1.0, (Number.isFinite(t.count) ? t.count : 0) / 100)),
          }));

        if (!this.disposed && upsertArtistTags(this.db, artist.id, tagEntries, 'lastfm') > 0) {
          enrichedAny = true;
        }
      }
    }

    if (!this.disposed) {
      if (artistRowChanged) {
        const nowIso = new Date().toISOString();
        this.db
          .prepare(`
            UPDATE artists
            SET banner_url = ?, thumb_url = ?, bio_en = ?, bio_ru = ?, genre = ?,
                style = ?, mood = ?, country = ?, formed_year = ?, mb_artist_id = ?,
                info_synced_at = COALESCE(info_synced_at, ?), updated_at = ?
            WHERE id = ?
          `)
          .run(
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
        enrichedAny = true;
      }
      this.markEntitySynced(`enrich:artist_synced:${artist.id}`);
    }

    return enrichedAny;
  }

  private async enrichTrack(
    track: TrackEnrichRow,
    opts: { force?: boolean; signal?: AbortSignal } = {}
  ): Promise<boolean> {
    if (this.disposed || opts.signal?.aborted) return false;
    const settings = getServerSettings(this.db, this.config);
    if (!settings.externalMetadataEnabled) return false;

    const primaryArtist = splitArtistCredits(track.artist_name)[0] ?? track.artist_name;
    const normArtist = normalizeKey(primaryArtist);
    const normTitle = normalizeKey(track.title);
    if (!normTitle || !normArtist || SKIPPED_ARTIST_NORMS.has(normArtist)) {
      this.markEntitySynced(`enrich:track_synced:${track.id}`);
      return false;
    }

    const force = Boolean(opts.force);
    let enrichedAny = false;
    let nextBpm: number | null = null;
    let nextGain: number | null = null;
    let nextIsrc: string | null = null;
    let nextGenre: string | null = null;
    let nextGenresJson: string | null = null;

    // 1. Deezer /search + /track/:id + /album/:id
    const searchUrl = new URL('https://api.deezer.com/search');
    searchUrl.searchParams.set('q', `${primaryArtist} ${track.title}`);
    searchUrl.searchParams.set('limit', '5');
    const searchRes = await this.fetchPinnedJson<{
      data?: Array<{
        id?: number | string;
        title?: string;
        artist?: { name?: string };
        album?: { id?: number | string; title?: string };
      }>;
    }>(searchUrl.toString(), {
      cacheKey: `enrich:deezer:track_search:${normArtist}::${normTitle}`,
      bypassCache: force,
      signal: opts.signal,
      isEmpty: (d) => !Array.isArray(d.data) || d.data.length === 0,
    });

    const candidates = Array.isArray(searchRes?.data) ? searchRes.data : [];
    let bestHit: (typeof candidates)[number] | null = null;
    let bestScore = 0;
    for (const item of candidates) {
      const candTitle = typeof item.title === 'string' ? item.title : '';
      const candArtist = typeof item.artist?.name === 'string' ? item.artist.name : '';
      if (!candTitle || !candArtist || item.id === undefined) continue;
      const titleSim = tokenOverlapScore(candTitle, track.title);
      const artistSim = tokenOverlapScore(candArtist, primaryArtist);
      if (titleSim < 0.5 || artistSim < 0.4) continue;
      const combined = titleSim * 0.6 + artistSim * 0.4;
      if (combined > bestScore) {
        bestScore = combined;
        bestHit = item;
      }
    }

    if (bestHit?.id !== undefined && !this.disposed && !opts.signal?.aborted) {
      const detail = await this.fetchPinnedJson<{
        id?: number | string;
        bpm?: number;
        gain?: number;
        isrc?: string;
        album?: { id?: number | string };
      }>(`https://api.deezer.com/track/${encodeURIComponent(String(bestHit.id))}`, {
        cacheKey: `enrich:deezer:track:${String(bestHit.id)}`,
        bypassCache: force,
        signal: opts.signal,
      });

      if (detail) {
        if (typeof detail.bpm === 'number' && Number.isFinite(detail.bpm) && detail.bpm >= 20 && detail.bpm <= 300) {
          nextBpm = Math.round(detail.bpm * 10) / 10;
        }
        if (
          typeof detail.gain === 'number' &&
          Number.isFinite(detail.gain) &&
          detail.gain >= -30 &&
          detail.gain <= 30
        ) {
          nextGain = Math.round(detail.gain * 100) / 100;
        }
        const rawIsrc = nonEmpty(detail.isrc);
        if (rawIsrc && rawIsrc.length <= 32) {
          nextIsrc = rawIsrc;
        }

        const albumId = detail.album?.id ?? bestHit.album?.id;
        if (albumId !== undefined && !this.disposed && !opts.signal?.aborted) {
          const albumDetail = await this.fetchPinnedJson<{
            genres?: { data?: Array<{ name?: string }> };
          }>(`https://api.deezer.com/album/${encodeURIComponent(String(albumId))}`, {
            cacheKey: `enrich:deezer:album:${String(albumId)}`,
            bypassCache: force,
            signal: opts.signal,
          });

          const rawGenres = (Array.isArray(albumDetail?.genres?.data) ? albumDetail.genres.data : [])
            .map((g) => nonEmpty(g.name))
            .filter((g): g is string => g !== null);

          if (rawGenres.length > 0) {
            nextGenre = rawGenres[0]!;
            const normalizedGenres: string[] = [];
            const seen = new Set<string>();
            for (const g of rawGenres) {
              for (const norm of splitAndNormalizeTags(g)) {
                if (!seen.has(norm)) {
                  seen.add(norm);
                  normalizedGenres.push(norm);
                }
              }
            }
            if (normalizedGenres.length > 0) {
              nextGenresJson = JSON.stringify(normalizedGenres);
              const dzTagEntries = normalizedGenres.map((tag, idx) => ({
                tag,
                weight: idx === 0 ? 0.9 : 0.75,
              }));
              if (!this.disposed && upsertTrackTags(this.db, track.id, dzTagEntries, 'deezer') > 0) {
                enrichedAny = true;
              }
            }
          }
        }
      }
    }

    if (this.disposed || opts.signal?.aborted) return enrichedAny;

    // 2. Last.fm track.getTopTags (if enabled)
    const lfmSettings = getServerSettings(this.db, this.config);
    if (lfmSettings.externalMetadataEnabled && lfmSettings.lastfmEnabled && this.config.lastfmApiKey) {
      const tagUrl = new URL('https://ws.audioscrobbler.com/2.0/');
      tagUrl.searchParams.set('method', 'track.gettoptags');
      tagUrl.searchParams.set('artist', primaryArtist);
      tagUrl.searchParams.set('track', track.title);
      tagUrl.searchParams.set('autocorrect', '1');
      tagUrl.searchParams.set('api_key', this.config.lastfmApiKey);
      tagUrl.searchParams.set('format', 'json');

      const lfmTags = await this.fetchPinnedJson<{
        toptags?: {
          tag?:
            | Array<{ name?: string; count?: string | number }>
            | { name?: string; count?: string | number };
        };
      }>(tagUrl.toString(), {
        cacheKey: `enrich:lastfm:track_tags:${normArtist}::${normTitle}`,
        bypassCache: force,
        signal: opts.signal,
        isEmpty: (d) => asArray(d.toptags?.tag).length === 0,
      });

      const tagEntries = asArray(lfmTags?.toptags?.tag)
        .map((t) => ({
          tag: typeof t.name === 'string' ? t.name : '',
          count: Number(t.count ?? 0),
        }))
        .filter((t) => normalizeTag(t.tag) !== null)
        .sort((a, b) => b.count - a.count)
        .slice(0, 8)
        .map((t) => ({
          tag: t.tag,
          weight: Math.max(0.05, Math.min(1.0, (Number.isFinite(t.count) ? t.count : 0) / 100)),
        }));

      if (!this.disposed && upsertTrackTags(this.db, track.id, tagEntries, 'lastfm') > 0) {
        enrichedAny = true;
      }
    }

    if (!this.disposed) {
      const willUpdateBpm = track.bpm === null && nextBpm !== null;
      const willUpdateGain = track.replaygain_db === null && nextGain !== null;
      const willUpdateIsrc = !nonEmpty(track.isrc) && nextIsrc !== null;
      const willUpdateGenre = !nonEmpty(track.genre) && nextGenre !== null;
      const willUpdateGenresJson = !nonEmpty(track.genres_json) && nextGenresJson !== null;

      if (willUpdateBpm || willUpdateGain || willUpdateIsrc || willUpdateGenre || willUpdateGenresJson) {
        const nowIso = new Date().toISOString();
        this.db
          .prepare(`
            UPDATE tracks
            SET bpm = COALESCE(bpm, ?),
                replaygain_db = COALESCE(replaygain_db, ?),
                isrc = COALESCE(NULLIF(TRIM(isrc), ''), ?),
                genre = COALESCE(NULLIF(TRIM(genre), ''), ?),
                genres_json = COALESCE(NULLIF(TRIM(genres_json), ''), ?),
                updated_at = ?
            WHERE id = ?
          `)
          .run(nextBpm, nextGain, nextIsrc, nextGenre, nextGenresJson, nowIso, track.id);

        if (willUpdateBpm && nextBpm !== null) {
          this.db
            .prepare('UPDATE track_audio_features SET bpm = ? WHERE track_id = ? AND bpm IS NULL')
            .run(nextBpm, track.id);
        }
        enrichedAny = true;
      }

      this.markEntitySynced(`enrich:track_synced:${track.id}`);
    }

    return enrichedAny;
  }

  async enrichArtistOnDemand(artistId: string): Promise<void> {
    if (this.disposed) return;
    const settings = getServerSettings(this.db, this.config);
    if (!settings.externalMetadataEnabled) return;

    await this.artistFlight.run(artistId, async () => {
      if (this.disposed) return;
      if (this.hasFreshSyncMarker(`enrich:artist_synced:${artistId}`)) return;

      const artist = this.db
        .prepare(`
          SELECT id, name, norm_name, bio_en, bio_ru, banner_url, thumb_url,
                 genre, style, mood, country, formed_year, mb_artist_id, info_synced_at
          FROM artists
          WHERE id = ?
        `)
        .get(artistId) as ArtistEnrichRow | undefined;
      if (!artist) return;

      try {
        await this.enrichArtist(artist, { force: false });
        this.relinkLocalArtists();
      } catch (err) {
        console.warn('On-demand artist enrichment failed:', this.redactSecrets((err as Error).message));
      }
    });
  }

  startBatchJob(opts?: {
    limit?: number;
    force?: boolean;
    includeTracks?: boolean;
    includeArtists?: boolean;
  }): RecJobRecord {
    const nowIso = new Date().toISOString();
    const settings = getServerSettings(this.db, this.config);

    if (!settings.externalMetadataEnabled) {
      const id = generateId();
      this.db
        .prepare(`
          INSERT INTO rec_jobs (
            id, kind, status, total_items, processed_items, succeeded_items, failed_items,
            message, started_at, finished_at, created_at
          ) VALUES (?, 'enrich_metadata', 'completed', 0, 0, 0, 0, ?, ?, ?, ?)
        `)
        .run(id, 'External metadata enrichment is disabled', nowIso, nowIso, nowIso);
      const row = this.db.prepare('SELECT * FROM rec_jobs WHERE id = ?').get(id) as RecJobRow;
      return formatRecJob(row);
    }

    if (this.activeJobId) {
      const existing = this.getJob(this.activeJobId);
      if (existing && (existing.status === 'queued' || existing.status === 'running')) {
        return existing;
      }
    }

    const jobId = generateId();
    this.db
      .prepare(`
        INSERT INTO rec_jobs (
          id, kind, status, total_items, processed_items, succeeded_items, failed_items,
          message, created_at
        ) VALUES (?, 'enrich_metadata', 'queued', 0, 0, 0, 0, 'Queued metadata enrichment', ?)
      `)
      .run(jobId, nowIso);

    const abortController = new AbortController();
    this.activeJobId = jobId;
    this.activeAbortController = abortController;
    this.activePromise = this.runBatchJob(jobId, opts ?? {}, abortController.signal).finally(() => {
      if (this.activeJobId === jobId) {
        this.activeJobId = null;
        this.activeAbortController = null;
        this.activePromise = null;
      }
      this.cancelledJobs.delete(jobId);
    });

    const row = this.db.prepare('SELECT * FROM rec_jobs WHERE id = ?').get(jobId) as RecJobRow;
    return formatRecJob(row);
  }

  private async runBatchJob(
    jobId: string,
    opts: {
      limit?: number;
      force?: boolean;
      includeTracks?: boolean;
      includeArtists?: boolean;
    },
    signal: AbortSignal
  ): Promise<void> {
    const isStopped = () => this.disposed || signal.aborted || this.cancelledJobs.has(jobId);

    const updateJob = (fields: {
      status?: RecJobStatus;
      totalItems?: number;
      processedItems?: number;
      succeededItems?: number;
      failedItems?: number;
      message?: string | null;
      errorText?: string | null;
      startedAt?: string | null;
      finishedAt?: string | null;
    }) => {
      if (this.disposed) return;
      const sets: string[] = [];
      const params: unknown[] = [];
      if (fields.status !== undefined) { sets.push('status = ?'); params.push(fields.status); }
      if (fields.totalItems !== undefined) { sets.push('total_items = ?'); params.push(fields.totalItems); }
      if (fields.processedItems !== undefined) { sets.push('processed_items = ?'); params.push(fields.processedItems); }
      if (fields.succeededItems !== undefined) { sets.push('succeeded_items = ?'); params.push(fields.succeededItems); }
      if (fields.failedItems !== undefined) { sets.push('failed_items = ?'); params.push(fields.failedItems); }
      if (fields.message !== undefined) { sets.push('message = ?'); params.push(fields.message); }
      if (fields.errorText !== undefined) { sets.push('error_text = ?'); params.push(fields.errorText); }
      if (fields.startedAt !== undefined) { sets.push('started_at = ?'); params.push(fields.startedAt); }
      if (fields.finishedAt !== undefined) { sets.push('finished_at = ?'); params.push(fields.finishedAt); }
      if (sets.length === 0) return;
      params.push(jobId);
      this.db.prepare(`UPDATE rec_jobs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    };

    try {
      if (isStopped()) {
        updateJob({ status: 'cancelled', message: 'Cancelled before start', finishedAt: new Date().toISOString() });
        return;
      }

      const startSettings = getServerSettings(this.db, this.config);
      if (!startSettings.externalMetadataEnabled) {
        const nowIso = new Date().toISOString();
        updateJob({
          status: 'completed',
          message: 'External metadata enrichment is disabled',
          startedAt: nowIso,
          finishedAt: nowIso,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const thirtyDaysAgoIso = new Date(Date.now() - ENTITY_SYNCED_TTL_MS).toISOString();
      const limit = Math.max(
        1,
        Math.min(MAX_BATCH_LIMIT, Math.trunc(opts.limit ?? DEFAULT_BATCH_LIMIT))
      );
      const force = Boolean(opts.force);
      const includeArtists = opts.includeArtists ?? true;
      const includeTracks = opts.includeTracks ?? true;

      let artistRows: ArtistEnrichRow[] = [];
      let trackRows: TrackEnrichRow[] = [];
      const artistLimit = includeArtists ? (includeTracks ? Math.ceil(limit * 0.6) : limit) : 0;

      const selectEligibleArtists = (maxRows: number): ArtistEnrichRow[] =>
        this.db
          .prepare(`
            SELECT ar.id, ar.name, ar.norm_name, ar.bio_en, ar.bio_ru, ar.banner_url, ar.thumb_url,
                   ar.genre, ar.style, ar.mood, ar.country, ar.formed_year, ar.mb_artist_id, ar.info_synced_at,
                   COUNT(DISTINCT t.id) AS track_cnt
            FROM artists ar
            LEFT JOIN tracks t ON t.artist_id = ar.id AND t.is_available = 1
            LEFT JOIN external_cache ec
              ON ec.cache_key = ('enrich:artist_synced:' || ar.id)
              AND ec.expires_at > ?
            WHERE ar.norm_name NOT IN ('', 'unknown artist', 'various artists', 'various', 'va')
              AND (
                ? = 1
                OR (
                  ec.cache_key IS NULL
                  AND NOT (
                    ar.info_synced_at IS NOT NULL
                    AND ar.info_synced_at > ?
                    AND EXISTS (
                      SELECT 1 FROM artist_relations r
                      WHERE r.artist_id = ar.id AND r.synced_at > ?
                    )
                  )
                )
              )
            GROUP BY ar.id
            ORDER BY track_cnt DESC, ar.updated_at DESC
            LIMIT ?
          `)
          .all(nowIso, force ? 1 : 0, thirtyDaysAgoIso, thirtyDaysAgoIso, maxRows) as ArtistEnrichRow[];

      if (includeArtists && artistLimit > 0) {
        artistRows = selectEligibleArtists(artistLimit);
      }

      if (includeTracks) {
        const trackLimit = Math.max(0, limit - artistRows.length);
        if (trackLimit > 0) {
          trackRows = this.db
            .prepare(`
              SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_title, t.genre, t.genres_json,
                     t.bpm, t.replaygain_db, t.isrc
              FROM tracks t
              LEFT JOIN track_tags tt ON tt.track_id = t.id
              LEFT JOIN external_cache ec
                ON ec.cache_key = ('enrich:track_synced:' || t.id)
                AND ec.expires_at > ?
              WHERE t.is_available = 1
                AND (? = 1 OR ec.cache_key IS NULL)
                AND (? = 1 OR t.genre IS NULL OR TRIM(t.genre) = '' OR t.bpm IS NULL OR tt.track_id IS NULL)
              GROUP BY t.id
              ORDER BY (CASE WHEN t.genre IS NULL OR TRIM(t.genre) = '' THEN 0 ELSE 1 END) ASC,
                       (CASE WHEN t.bpm IS NULL THEN 0 ELSE 1 END) ASC,
                       t.updated_at DESC
              LIMIT ?
            `)
            .all(nowIso, force ? 1 : 0, force ? 1 : 0, trackLimit) as TrackEnrichRow[];
        }
      }

      // If tracks used less than their remaining quota, allow artists to fill the remainder.
      if (
        includeArtists &&
        includeTracks &&
        artistRows.length === artistLimit &&
        artistRows.length + trackRows.length < limit
      ) {
        const extraArtistSlots = limit - (artistRows.length + trackRows.length);
        if (extraArtistSlots > 0) {
          artistRows = selectEligibleArtists(artistRows.length + extraArtistSlots);
        }
      }

      const totalItems = artistRows.length + trackRows.length;
      updateJob({
        status: 'running',
        totalItems,
        processedItems: 0,
        succeededItems: 0,
        failedItems: 0,
        startedAt: nowIso,
        message: totalItems > 0 ? `Enriching ${artistRows.length} artists and ${trackRows.length} tracks` : 'No items need enrichment',
      });

      let processedItems = 0;
      let succeededItems = 0;
      let failedItems = 0;

      for (const artist of artistRows) {
        if (isStopped()) break;
        if (!getServerSettings(this.db, this.config).externalMetadataEnabled) {
          const relinked = this.relinkLocalArtists();
          updateJob({
            status: 'completed',
            processedItems,
            succeededItems,
            failedItems,
            message: `Stopped because external metadata enrichment was disabled (${relinked} relations relinked)`,
            finishedAt: new Date().toISOString(),
          });
          return;
        }

        try {
          await this.enrichArtist(artist, { force, signal });
          succeededItems++;
        } catch (err) {
          failedItems++;
          console.warn('Artist enrichment item failed:', this.redactSecrets((err as Error).message));
        }
        processedItems++;
        updateJob({
          processedItems,
          succeededItems,
          failedItems,
          message: `Enriched artist ${processedItems}/${totalItems}: ${artist.name}`,
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      for (const track of trackRows) {
        if (isStopped()) break;
        if (!getServerSettings(this.db, this.config).externalMetadataEnabled) {
          const relinked = this.relinkLocalArtists();
          updateJob({
            status: 'completed',
            processedItems,
            succeededItems,
            failedItems,
            message: `Stopped because external metadata enrichment was disabled (${relinked} relations relinked)`,
            finishedAt: new Date().toISOString(),
          });
          return;
        }

        try {
          await this.enrichTrack(track, { force, signal });
          succeededItems++;
        } catch (err) {
          failedItems++;
          console.warn('Track enrichment item failed:', this.redactSecrets((err as Error).message));
        }
        processedItems++;
        updateJob({
          processedItems,
          succeededItems,
          failedItems,
          message: `Enriched track ${processedItems}/${totalItems}: ${track.title}`,
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      const relinkedCount = this.relinkLocalArtists();

      if (isStopped()) {
        updateJob({
          status: 'cancelled',
          processedItems,
          succeededItems,
          failedItems,
          message: `Cancelled after ${processedItems}/${totalItems} items (${relinkedCount} local relations linked)`,
          finishedAt: new Date().toISOString(),
        });
        return;
      }

      updateJob({
        status: 'completed',
        processedItems,
        succeededItems,
        failedItems,
        message:
          totalItems === 0
            ? `All eligible artists and tracks already up to date (${relinkedCount} local relations linked)`
            : `Completed enrichment for ${succeededItems}/${totalItems} items (${relinkedCount} local relations linked)`,
        finishedAt: new Date().toISOString(),
      });
    } catch (err) {
      const safeMsg = this.redactSecrets((err as Error).message || 'Metadata enrichment failed');
      updateJob({
        status: 'failed',
        errorText: safeMsg,
        message: 'Metadata enrichment failed',
        finishedAt: new Date().toISOString(),
      });
    }
  }

  cancelJob(jobId: string): RecJobRecord | null {
    if (this.disposed) return null;
    const row = this.db
      .prepare("SELECT * FROM rec_jobs WHERE id = ? AND kind = 'enrich_metadata'")
      .get(jobId) as RecJobRow | undefined;
    if (!row) return null;
    if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') {
      return formatRecJob(row);
    }

    this.cancelledJobs.add(jobId);
    if (this.activeJobId === jobId) {
      this.activeAbortController?.abort();
    }

    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE rec_jobs
        SET status = 'cancelled',
            message = 'Cancelled by request',
            finished_at = COALESCE(finished_at, ?)
        WHERE id = ? AND status IN ('queued', 'running')
      `)
      .run(nowIso, jobId);

    const updated = this.db.prepare('SELECT * FROM rec_jobs WHERE id = ?').get(jobId) as RecJobRow;
    return formatRecJob(updated);
  }

  getJob(jobId: string): RecJobRecord | null {
    if (this.disposed) return null;
    const row = this.db
      .prepare("SELECT * FROM rec_jobs WHERE id = ? AND kind = 'enrich_metadata'")
      .get(jobId) as RecJobRow | undefined;
    return row ? formatRecJob(row) : null;
  }

  listJobs(limit = 20): RecJobRecord[] {
    if (this.disposed) return [];
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = this.db
      .prepare("SELECT * FROM rec_jobs WHERE kind = 'enrich_metadata' ORDER BY created_at DESC LIMIT ?")
      .all(safeLimit) as RecJobRow[];
    return rows.map(formatRecJob);
  }

  dispose(): void {
    this.disposed = true;
    if (this.activeJobId) {
      this.cancelledJobs.add(this.activeJobId);
    }
    this.activeAbortController?.abort();
    this.activeAbortController = null;
  }
}
