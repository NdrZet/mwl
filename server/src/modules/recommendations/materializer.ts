import { SqliteDb } from '../../db/client';
import { generateId, normalizeKey } from '../../utils/crypto';
import type {
  HourlyBucketProfile,
  RecJobKind,
  RecJobRecord,
  RecJobStatus,
  TasteCluster,
  TimeBucket,
  UserTasteProfile,
  WeightedEntry,
} from './types';

const DAY_MS = 86_400_000;
const PLAY_HALF_LIFE_DAYS = 21;
const COPLAY_HALF_LIFE_DAYS = 45;
const COPLAY_WINDOW_MS = 30 * 60_000;
const COPLAY_LOOKBACK_DAYS = 180;
const MAX_COPLAY_EVENTS = 200_000;
const MAX_USER_PLAY_EVENTS = 5_000;
const ITEM_SIM_TOP_K = 40;
const ARTIST_SIM_TOP_K = 30;
const SHRINKAGE_ITEM = 3;
const SHRINKAGE_ARTIST = 2;

const STOP_TAGS = new Set([
  '',
  'unknown',
  'other',
  'misc',
  'miscellaneous',
  'music',
  'n/a',
  'na',
  'none',
  'genre',
  'general',
  'audio',
  'track',
  'song',
  'various',
]);

const COMPOUND_SPLIT_RE = /[;\/,|•\uFF0C\uFF1B\uFF0F]+/;

export function splitCompoundTags(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(COMPOUND_SPLIT_RE)) {
    const norm = normalizeKey(part).slice(0, 48);
    if (!norm || norm.length < 2 || STOP_TAGS.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

export function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      for (const tag of splitCompoundTags(item)) {
        if (!seen.has(tag)) {
          seen.add(tag);
          out.push(tag);
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function hourToTimeBucket(hour: number): TimeBucket {
  const h = ((Math.trunc(hour) % 24) + 24) % 24;
  if (h >= 5 && h <= 11) return 'morning';
  if (h >= 12 && h <= 17) return 'afternoon';
  if (h >= 18 && h <= 22) return 'evening';
  return 'night';
}

export function trueHalfLifeDecay(ageDays: number, halfLifeDays: number): number {
  if (!Number.isFinite(ageDays)) return 0.25;
  return Math.pow(0.5, Math.max(0, ageDays) / halfLifeDays);
}

export interface PlayDeltaInput {
  listenedSec: number;
  durationSec: number;
  completed?: boolean;
  skipped?: boolean;
  isFastSkip?: boolean;
  ageDays: number;
}

export function computePlayEventDelta(input: PlayDeltaInput): {
  delta: number;
  isCompleted: boolean;
  isSkipped: boolean;
  isFastSkip: boolean;
} {
  const decay = trueHalfLifeDecay(input.ageDays, PLAY_HALF_LIFE_DAYS);
  const dur = Number.isFinite(input.durationSec) && input.durationSec > 0 ? input.durationSec : 0;
  const listened = Number.isFinite(input.listenedSec) && input.listenedSec > 0 ? input.listenedSec : 0;
  const ratio = dur > 0 ? Math.min(1, listened / dur) : 0.5;

  const isCompleted = Boolean(input.completed) || (dur > 0 && ratio >= 0.8);
  const fastThreshold = dur > 0 ? Math.min(10, dur * 0.25) : 10;
  const skipThreshold = dur > 0 ? Math.min(25, dur * 0.3) : 25;

  const isFastSkip =
    !isCompleted &&
    (Boolean(input.isFastSkip) || (listened > 0 && listened < fastThreshold && Boolean(input.skipped ?? true)));
  const isSkipped =
    !isCompleted && (isFastSkip || Boolean(input.skipped) || (dur > 0 && listened < skipThreshold));

  let delta: number;
  if (isCompleted) {
    delta = 2.5 * decay;
  } else if (isFastSkip) {
    delta = -2.2 * decay;
  } else if (isSkipped) {
    delta = -1.4 * decay;
  } else {
    delta = 1.1 * decay * Math.max(0.2, ratio);
  }
  return { delta, isCompleted, isSkipped, isFastSkip };
}

export interface RecJobRow {
  id: string;
  kind: RecJobKind;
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

export function formatRecJobRow(row: RecJobRow): RecJobRecord {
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

interface PairAccumulator {
  coplay: number;
  like: number;
  playlist: number;
  support: number;
}

interface ArtistPairAcc {
  collab: number;
  cf: number;
  cfSupport: number;
  tag: number;
  external: number;
}

function yieldImmediate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function emptyHourlyProfile(): Record<TimeBucket, HourlyBucketProfile> {
  return {
    morning: { playShare: 0, avgEnergy: null, topGenres: [], topMoods: [] },
    afternoon: { playShare: 0, avgEnergy: null, topGenres: [], topMoods: [] },
    evening: { playShare: 0, avgEnergy: null, topGenres: [], topMoods: [] },
    night: { playShare: 0, avgEnergy: null, topGenres: [], topMoods: [] },
  };
}

function normalizePositiveMap(
  raw: Map<string, { weight: number; count: number; label?: string }>,
  limit: number
): WeightedEntry[] {
  const positives = [...raw.entries()]
    .filter(([, v]) => v.weight > 0.01)
    .sort((a, b) => b[1].weight - a[1].weight);
  if (positives.length === 0) return [];

  // Scale using 75th-percentile / top anchor so heavy listeners stay cleanly bounded in (0, 1].
  const topWeight = positives[0]![1].weight;
  const p75Idx = Math.min(positives.length - 1, Math.floor(positives.length * 0.25));
  const anchor = Math.max(2.0, (topWeight + positives[p75Idx]![1].weight) * 0.45);

  return positives.slice(0, limit).map(([id, v]) => ({
    id,
    label: v.label,
    weight: Number(Math.tanh(v.weight / anchor).toFixed(4)),
    count: v.count,
  }));
}

export class RecMaterializer {
  private readonly cancelledJobs = new Set<string>();
  private activeRebuildJobId: string | null = null;
  private disposed = false;

  constructor(private readonly db: SqliteDb) {
    // Recover stale rebuild jobs after unclean restart.
    const nowIso = new Date().toISOString();
    try {
      this.db
        .prepare(`
          UPDATE rec_jobs
          SET status = 'failed', error_text = 'Interrupted by server restart', finished_at = ?
          WHERE kind = 'rebuild_index' AND status IN ('queued', 'running')
        `)
        .run(nowIso);
    } catch {
      // Ignore if called before migrations in exotic test setups.
    }
  }

  ensureMaterialized(userId?: string): void {
    const hasStats = this.db.prepare('SELECT 1 FROM track_stats_global LIMIT 1').get();
    if (!hasStats) {
      const hasTracks = this.db.prepare('SELECT 1 FROM tracks WHERE is_available = 1 LIMIT 1').get();
      if (hasTracks) {
        this.rebuildAllSync();
      }
    }

    if (userId) {
      const row = this.db
        .prepare('SELECT total_plays, total_likes, dirty FROM user_taste_profiles WHERE user_id = ?')
        .get(userId) as { total_plays: number; total_likes: number; dirty: number } | undefined;

      if (!row || row.dirty === 1) {
        this.rebuildUserProfileSync(userId);
        return;
      }

      const playCount = (
        this.db
          .prepare('SELECT COUNT(*) AS cnt FROM play_events WHERE user_id = ? AND COALESCE(is_fast_skip, 0) = 0')
          .get(userId) as { cnt: number }
      ).cnt;
      const likeCount = (
        this.db.prepare('SELECT COUNT(*) AS cnt FROM likes WHERE user_id = ?').get(userId) as {
          cnt: number;
        }
      ).cnt;
      if (row.total_plays !== playCount || row.total_likes !== likeCount) {
        this.rebuildUserProfileSync(userId);
      }
    }
  }

  rebuildAllSync(_opts?: { force?: boolean }): {
    tracksIndexed: number;
    itemPairs: number;
    artistPairs: number;
    usersBuilt: number;
  } {
    const tracksIndexed = this.rebuildTagRollup();
    this.rebuildGlobalTrackStats();
    const itemPairs = this.rebuildItemSimilarity();
    const artistPairs = this.rebuildArtistSimilarity();
    const users = this.db
      .prepare('SELECT id FROM users WHERE is_active = 1')
      .all() as Array<{ id: string }>;
    for (const u of users) {
      this.rebuildUserProfileSync(u.id);
    }
    return {
      tracksIndexed,
      itemPairs,
      artistPairs,
      usersBuilt: users.length,
    };
  }

  startRebuildJob(opts?: { force?: boolean }): RecJobRecord {
    const existing = this.db
      .prepare(`
        SELECT * FROM rec_jobs
        WHERE kind = 'rebuild_index' AND status IN ('queued', 'running')
        ORDER BY created_at DESC LIMIT 1
      `)
      .get() as RecJobRow | undefined;
    if (existing) {
      return formatRecJobRow(existing);
    }

    const jobId = generateId();
    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO rec_jobs (id, kind, status, total_items, processed_items, succeeded_items, failed_items, message, created_at)
        VALUES (?, 'rebuild_index', 'queued', 5, 0, 0, 0, 'Queued recommendation index rebuild', ?)
      `)
      .run(jobId, nowIso);

    this.activeRebuildJobId = jobId;
    void this.runRebuildJobAsync(jobId, opts).finally(() => {
      if (this.activeRebuildJobId === jobId) {
        this.activeRebuildJobId = null;
      }
      this.cancelledJobs.delete(jobId);
    });

    const row = this.db.prepare('SELECT * FROM rec_jobs WHERE id = ?').get(jobId) as RecJobRow;
    return formatRecJobRow(row);
  }

  cancelJob(jobId: string): RecJobRecord | null {
    const row = this.db
      .prepare("SELECT * FROM rec_jobs WHERE id = ? AND kind = 'rebuild_index'")
      .get(jobId) as RecJobRow | undefined;
    if (!row) return null;
    if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') {
      return formatRecJobRow(row);
    }
    this.cancelledJobs.add(jobId);
    if (this.activeRebuildJobId !== jobId && row.status === 'queued') {
      this.db
        .prepare("UPDATE rec_jobs SET status = 'cancelled', message = 'Cancelled by admin', finished_at = ? WHERE id = ?")
        .run(new Date().toISOString(), jobId);
    }
    const updated = this.db.prepare('SELECT * FROM rec_jobs WHERE id = ?').get(jobId) as RecJobRow;
    return formatRecJobRow(updated);
  }

  private async runRebuildJobAsync(jobId: string, _opts?: { force?: boolean }): Promise<void> {
    const isCancelled = () => this.disposed || this.cancelledJobs.has(jobId);
    const updateJob = (
      status: RecJobStatus,
      processed: number,
      total: number,
      succeeded: number,
      failed: number,
      message: string,
      errorText: string | null = null,
      finished = false
    ) => {
      if (this.disposed) return;
      const nowIso = new Date().toISOString();
      this.db
        .prepare(`
          UPDATE rec_jobs
          SET status = ?, total_items = ?, processed_items = ?, succeeded_items = ?, failed_items = ?,
              message = ?, error_text = ?, finished_at = CASE WHEN ? THEN ? ELSE finished_at END
          WHERE id = ?
        `)
        .run(status, total, processed, succeeded, failed, message, errorText, finished ? 1 : 0, nowIso, jobId);
    };

    try {
      const startIso = new Date().toISOString();
      this.db
        .prepare("UPDATE rec_jobs SET status = 'running', started_at = ?, message = 'Rolling up tags & genres' WHERE id = ?")
        .run(startIso, jobId);

      await yieldImmediate();
      if (isCancelled()) {
        updateJob('cancelled', 0, 5, 0, 0, 'Cancelled', null, true);
        return;
      }

      const tracksIndexed = await this.rebuildTagRollupChunked(isCancelled);
      if (isCancelled()) {
        updateJob('cancelled', 1, 5, 1, 0, 'Cancelled during tag rollup', null, true);
        return;
      }
      updateJob('running', 1, 5, 1, 0, `Rolled up tags for ${tracksIndexed} tracks; computing global stats`);
      await yieldImmediate();

      this.rebuildGlobalTrackStats();
      if (isCancelled()) {
        updateJob('cancelled', 2, 5, 2, 0, 'Cancelled after global stats', null, true);
        return;
      }
      updateJob('running', 2, 5, 2, 0, 'Building item-item collaborative filtering graph');
      await yieldImmediate();

      const itemPairs = this.rebuildItemSimilarity();
      if (isCancelled()) {
        updateJob('cancelled', 3, 5, 3, 0, 'Cancelled after item similarity', null, true);
        return;
      }
      updateJob('running', 3, 5, 3, 0, `Built ${itemPairs} item-similarity edges; building artist graph`);
      await yieldImmediate();

      const artistPairs = this.rebuildArtistSimilarity();
      if (isCancelled()) {
        updateJob('cancelled', 4, 5, 4, 0, 'Cancelled after artist similarity', null, true);
        return;
      }

      const users = this.db
        .prepare('SELECT id FROM users WHERE is_active = 1')
        .all() as Array<{ id: string }>;
      const totalSteps = 4 + Math.max(1, users.length);
      updateJob('running', 4, totalSteps, 4, 0, `Built ${artistPairs} artist-similarity edges; updating ${users.length} user profiles`);
      await yieldImmediate();

      let builtUsers = 0;
      for (const u of users) {
        if (isCancelled()) {
          updateJob('cancelled', 4 + builtUsers, totalSteps, 4 + builtUsers, 0, 'Cancelled during user profile rebuild', null, true);
          return;
        }
        this.rebuildUserProfileSync(u.id);
        builtUsers++;
        updateJob(
          'running',
          4 + builtUsers,
          totalSteps,
          4 + builtUsers,
          0,
          `Rebuilt profile ${builtUsers}/${users.length}`
        );
        await yieldImmediate();
      }

      // Invalidate stale home caches after full rebuild.
      this.db.prepare('DELETE FROM rec_home_cache').run();

      updateJob(
        'completed',
        totalSteps,
        totalSteps,
        totalSteps,
        0,
        `Indexed ${tracksIndexed} tracks, ${itemPairs} item edges, ${artistPairs} artist edges, ${builtUsers} users`,
        null,
        true
      );
    } catch (err) {
      updateJob(
        'failed',
        0,
        5,
        0,
        1,
        'Rebuild failed',
        err instanceof Error ? err.message : String(err),
        true
      );
    }
  }

  private async rebuildTagRollupChunked(isCancelled: () => boolean): Promise<number> {
    const { tracks, albumFallbackGenre, artistFallbackTags, trackArtistsMap } = this.loadTagRollupInputs();
    const nowIso = new Date().toISOString();
    const delRollup = this.db.prepare("DELETE FROM track_tags WHERE source = 'tag_rollup'");
    const upsertTag = this.db.prepare(`
      INSERT INTO track_tags (track_id, tag, weight, source, updated_at)
      VALUES (?, ?, ?, 'tag_rollup', ?)
      ON CONFLICT(track_id, tag, source) DO UPDATE SET
        weight = MAX(track_tags.weight, excluded.weight),
        updated_at = excluded.updated_at
    `);

    delRollup.run();

    const CHUNK = 2000;
    for (let i = 0; i < tracks.length; i += CHUNK) {
      if (isCancelled()) return i;
      const slice = tracks.slice(i, i + CHUNK);
      const tx = this.db.transaction(() => {
        for (const t of slice) {
          this.writeTrackRollupTags(t, albumFallbackGenre, artistFallbackTags, upsertTag, nowIso);
        }
      });
      tx();
      if (i + CHUNK < tracks.length) {
        await yieldImmediate();
      }
    }

    if (!isCancelled()) {
      this.rollupArtistTagsFromTracks(trackArtistsMap, artistFallbackTags, nowIso);
    }
    return tracks.length;
  }

  private loadTagRollupInputs() {
    const tracks = this.db
      .prepare(`
        SELECT id, album_id, artist_id, genre, genres_json, mood
        FROM tracks
        WHERE is_available = 1
      `)
      .all() as Array<{
      id: string;
      album_id: string;
      artist_id: string;
      genre: string | null;
      genres_json: string | null;
      mood: string | null;
    }>;

    // Album majority genre for fallback when a track has NULL genre.
    const albumGenreCounts = new Map<string, Map<string, number>>();
    for (const t of tracks) {
      const genres = [
        ...parseJsonStringArray(t.genres_json),
        ...splitCompoundTags(t.genre),
      ];
      if (genres.length === 0) continue;
      let counts = albumGenreCounts.get(t.album_id);
      if (!counts) {
        counts = new Map();
        albumGenreCounts.set(t.album_id, counts);
      }
      for (const g of new Set(genres)) {
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
    const albumFallbackGenre = new Map<string, string[]>();
    for (const [albumId, counts] of albumGenreCounts) {
      const top = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 2)
        .map(([g]) => g);
      if (top.length > 0) albumFallbackGenre.set(albumId, top);
    }

    const artistRows = this.db
      .prepare('SELECT id, genre, style, mood FROM artists')
      .all() as Array<{
      id: string;
      genre: string | null;
      style: string | null;
      mood: string | null;
    }>;
    const artistFallbackTags = new Map<string, Array<{ tag: string; weight: number }>>();
    for (const ar of artistRows) {
      const list: Array<{ tag: string; weight: number }> = [];
      const seen = new Set<string>();
      for (const g of splitCompoundTags(ar.genre)) {
        if (!seen.has(g)) {
          seen.add(g);
          list.push({ tag: g, weight: 0.7 });
        }
      }
      for (const s of splitCompoundTags(ar.style)) {
        if (!seen.has(s)) {
          seen.add(s);
          list.push({ tag: s, weight: 0.65 });
        }
      }
      for (const m of splitCompoundTags(ar.mood)) {
        if (!seen.has(m)) {
          seen.add(m);
          list.push({ tag: m, weight: 0.55 });
        }
      }
      if (list.length > 0) artistFallbackTags.set(ar.id, list);
    }

    const taRows = this.db
      .prepare('SELECT track_id, artist_id FROM track_artists')
      .all() as Array<{ track_id: string; artist_id: string }>;
    const trackArtistsMap = new Map<string, string[]>();
    for (const r of taRows) {
      let arr = trackArtistsMap.get(r.track_id);
      if (!arr) {
        arr = [];
        trackArtistsMap.set(r.track_id, arr);
      }
      arr.push(r.artist_id);
    }

    return { tracks, albumFallbackGenre, artistFallbackTags, trackArtistsMap };
  }

  private writeTrackRollupTags(
    t: {
      id: string;
      album_id: string;
      artist_id: string;
      genre: string | null;
      genres_json: string | null;
      mood: string | null;
    },
    albumFallbackGenre: Map<string, string[]>,
    artistFallbackTags: Map<string, Array<{ tag: string; weight: number }>>,
    upsertTag: { run: (...params: unknown[]) => unknown },
    nowIso: string
  ): void {
    const tagWeights = new Map<string, number>();
    const explicitGenres = [
      ...parseJsonStringArray(t.genres_json),
      ...splitCompoundTags(t.genre),
    ];

    for (let i = 0; i < explicitGenres.length; i++) {
      const g = explicitGenres[i]!;
      const w = i === 0 ? 1.0 : 0.85;
      tagWeights.set(g, Math.max(tagWeights.get(g) ?? 0, w));
    }

    for (const m of splitCompoundTags(t.mood)) {
      tagWeights.set(m, Math.max(tagWeights.get(m) ?? 0, 0.8));
    }

    // Fallback to album-majority genre, then artist genre/style when track has no genre tag.
    if (explicitGenres.length === 0) {
      const albGenres = albumFallbackGenre.get(t.album_id);
      if (albGenres && albGenres.length > 0) {
        for (const g of albGenres) {
          tagWeights.set(g, Math.max(tagWeights.get(g) ?? 0, 0.65));
        }
      } else {
        const arTags = artistFallbackTags.get(t.artist_id);
        if (arTags) {
          for (const entry of arTags) {
            tagWeights.set(entry.tag, Math.max(tagWeights.get(entry.tag) ?? 0, entry.weight * 0.85));
          }
        }
      }
    }

    for (const [tag, weight] of tagWeights) {
      upsertTag.run(t.id, tag, Number(weight.toFixed(4)), nowIso);
    }
  }

  private rollupArtistTagsFromTracks(
    trackArtistsMap: Map<string, string[]>,
    artistFallbackTags: Map<string, Array<{ tag: string; weight: number }>>,
    nowIso: string
  ): void {
    const trackTagRows = this.db
      .prepare(`
        SELECT tt.track_id, tt.tag, MAX(tt.weight) AS max_w, t.artist_id
        FROM track_tags tt
        JOIN tracks t ON t.id = tt.track_id AND t.is_available = 1
        GROUP BY tt.track_id, tt.tag
      `)
      .all() as Array<{ track_id: string; tag: string; max_w: number; artist_id: string }>;

    const byArtist = new Map<string, Map<string, number>>();
    for (const row of trackTagRows) {
      const aIds = trackArtistsMap.get(row.track_id) ?? [row.artist_id];
      for (const aid of aIds) {
        let tagMap = byArtist.get(aid);
        if (!tagMap) {
          tagMap = new Map();
          byArtist.set(aid, tagMap);
        }
        tagMap.set(row.tag, (tagMap.get(row.tag) ?? 0) + row.max_w);
      }
    }

    for (const [aid, fallback] of artistFallbackTags) {
      let tagMap = byArtist.get(aid);
      if (!tagMap) {
        tagMap = new Map();
        byArtist.set(aid, tagMap);
      }
      for (const entry of fallback) {
        tagMap.set(entry.tag, (tagMap.get(entry.tag) ?? 0) + entry.weight);
      }
    }

    const delRollup = this.db.prepare("DELETE FROM artist_tags WHERE source = 'track_rollup'");
    const insArtistTag = this.db.prepare(`
      INSERT INTO artist_tags (artist_id, tag, weight, source, updated_at)
      VALUES (?, ?, ?, 'track_rollup', ?)
      ON CONFLICT(artist_id, tag, source) DO UPDATE SET
        weight = excluded.weight,
        updated_at = excluded.updated_at
    `);

    const tx = this.db.transaction(() => {
      delRollup.run();
      for (const [aid, tagMap] of byArtist) {
        const sorted = [...tagMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
        const maxVal = sorted[0]?.[1] ?? 1;
        for (const [tag, raw] of sorted) {
          const norm = Math.max(0.15, Math.min(1.0, raw / maxVal));
          insArtistTag.run(aid, tag, Number(norm.toFixed(4)), nowIso);
        }
      }
    });
    tx();
  }

  rebuildTagRollup(): number {
    const { tracks, albumFallbackGenre, artistFallbackTags, trackArtistsMap } = this.loadTagRollupInputs();
    const nowIso = new Date().toISOString();
    const delRollup = this.db.prepare("DELETE FROM track_tags WHERE source = 'tag_rollup'");
    const upsertTag = this.db.prepare(`
      INSERT INTO track_tags (track_id, tag, weight, source, updated_at)
      VALUES (?, ?, ?, 'tag_rollup', ?)
      ON CONFLICT(track_id, tag, source) DO UPDATE SET
        weight = MAX(track_tags.weight, excluded.weight),
        updated_at = excluded.updated_at
    `);

    const tx = this.db.transaction(() => {
      delRollup.run();
      for (const t of tracks) {
        this.writeTrackRollupTags(t, albumFallbackGenre, artistFallbackTags, upsertTag, nowIso);
      }
    });
    tx();

    this.rollupArtistTagsFromTracks(trackArtistsMap, artistFallbackTags, nowIso);
    return tracks.length;
  }

  rebuildGlobalTrackStats(): number {
    const nowIso = new Date().toISOString();
    const since14d = new Date(Date.now() - 14 * DAY_MS).toISOString();

    const rows = this.db
      .prepare(`
        WITH play_agg AS (
          SELECT
            track_id,
            SUM(CASE WHEN COALESCE(is_fast_skip, 0) = 0 THEN 1 ELSE 0 END) AS play_count,
            COUNT(DISTINCT CASE WHEN COALESCE(is_fast_skip, 0) = 0 THEN user_id END) AS unique_listeners,
            SUM(CASE WHEN COALESCE(completed, 0) = 1 THEN 1 ELSE 0 END) AS complete_count,
            SUM(CASE WHEN COALESCE(skipped, 0) = 1 OR COALESCE(is_fast_skip, 0) = 1 THEN 1 ELSE 0 END) AS skip_count,
            SUM(CASE WHEN COALESCE(is_fast_skip, 0) = 0 AND played_at >= ? THEN 1 ELSE 0 END) AS recent_plays,
            SUM(CASE WHEN COALESCE(completed, 0) = 1 AND played_at >= ? THEN 1 ELSE 0 END) AS recent_completes,
            COUNT(DISTINCT CASE WHEN COALESCE(is_fast_skip, 0) = 0 AND played_at >= ? THEN user_id END) AS recent_listeners
          FROM play_events
          GROUP BY track_id
        ),
        like_agg AS (
          SELECT track_id, COUNT(*) AS like_count
          FROM likes
          GROUP BY track_id
        ),
        pl_agg AS (
          SELECT track_id, COUNT(DISTINCT playlist_id) AS playlist_count
          FROM playlist_tracks
          GROUP BY track_id
        )
        SELECT
          t.id AS track_id,
          COALESCE(p.play_count, 0) AS play_count,
          COALESCE(p.unique_listeners, 0) AS unique_listeners,
          COALESCE(p.complete_count, 0) AS complete_count,
          COALESCE(p.skip_count, 0) AS skip_count,
          COALESCE(l.like_count, 0) AS like_count,
          COALESCE(pl.playlist_count, 0) AS playlist_count,
          COALESCE(p.recent_plays, 0) AS recent_plays,
          COALESCE(p.recent_completes, 0) AS recent_completes,
          COALESCE(p.recent_listeners, 0) AS recent_listeners
        FROM tracks t
        LEFT JOIN play_agg p ON p.track_id = t.id
        LEFT JOIN like_agg l ON l.track_id = t.id
        LEFT JOIN pl_agg pl ON pl.track_id = t.id
        WHERE t.is_available = 1
      `)
      .all(since14d, since14d, since14d) as Array<{
      track_id: string;
      play_count: number;
      unique_listeners: number;
      complete_count: number;
      skip_count: number;
      like_count: number;
      playlist_count: number;
      recent_plays: number;
      recent_completes: number;
      recent_listeners: number;
    }>;

    const upsert = this.db.prepare(`
      INSERT INTO track_stats_global (
        track_id, play_count, unique_listeners, complete_count, skip_count,
        like_count, playlist_count, completion_rate, popularity_score, recent_trend_score, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(track_id) DO UPDATE SET
        play_count = excluded.play_count,
        unique_listeners = excluded.unique_listeners,
        complete_count = excluded.complete_count,
        skip_count = excluded.skip_count,
        like_count = excluded.like_count,
        playlist_count = excluded.playlist_count,
        completion_rate = excluded.completion_rate,
        popularity_score = excluded.popularity_score,
        recent_trend_score = excluded.recent_trend_score,
        updated_at = excluded.updated_at
    `);

    const tx = this.db.transaction(() => {
      this.db
        .prepare('DELETE FROM track_stats_global WHERE track_id NOT IN (SELECT id FROM tracks WHERE is_available = 1)')
        .run();

      for (const r of rows) {
        const completionRate = (r.complete_count + 1) / (r.play_count + 2);
        const rawPop =
          Math.log1p(r.play_count) * 0.45 +
          Math.log1p(r.unique_listeners) * 0.9 +
          Math.log1p(r.like_count) * 1.1 +
          Math.log1p(r.playlist_count) * 0.75;
        const popularityScore = Math.tanh(rawPop / 4.0) * (0.55 + 0.45 * completionRate);

        const rawTrend =
          Math.log1p(r.recent_plays) * 0.5 +
          Math.log1p(r.recent_completes) * 0.6 +
          Math.log1p(r.recent_listeners) * 1.1;
        const recentTrendScore = Math.tanh(rawTrend / 3.0) * (0.5 + 0.5 * completionRate);

        upsert.run(
          r.track_id,
          r.play_count,
          r.unique_listeners,
          r.complete_count,
          r.skip_count,
          r.like_count,
          r.playlist_count,
          Number(completionRate.toFixed(4)),
          Number(popularityScore.toFixed(4)),
          Number(recentTrendScore.toFixed(4)),
          nowIso
        );
      }
    });
    tx();
    return rows.length;
  }

  rebuildItemSimilarity(): number {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const since180d = new Date(nowMs - COPLAY_LOOKBACK_DAYS * DAY_MS).toISOString();

    const pairMap = new Map<string, PairAccumulator>();
    const addPair = (
      a: string,
      b: string,
      channel: 'coplay' | 'like' | 'playlist',
      weight: number
    ) => {
      if (a === b || weight <= 0) return;
      const key = a < b ? `${a}\t${b}` : `${b}\t${a}`;
      let acc = pairMap.get(key);
      if (!acc) {
        acc = { coplay: 0, like: 0, playlist: 0, support: 0 };
        pairMap.set(key, acc);
      }
      acc[channel] += weight;
      acc.support += 1;
    };

    // Signal A: Rolling 30-min session co-plays across ALL users over last 180d (DESC indexed!).
    const playFreq = new Map<string, number>();
    const recentPlays = this.db
      .prepare(`
        SELECT pe.user_id, pe.track_id, pe.played_at, pe.session_id
        FROM play_events pe
        JOIN tracks t ON t.id = pe.track_id AND t.is_available = 1
        WHERE pe.played_at >= ?
          AND COALESCE(pe.skipped, 0) = 0
          AND COALESCE(pe.is_fast_skip, 0) = 0
        ORDER BY pe.played_at DESC
        LIMIT ?
      `)
      .all(since180d, MAX_COPLAY_EVENTS) as Array<{
      user_id: string;
      track_id: string;
      played_at: string;
      session_id: string | null;
    }>;

    const playsByUser = new Map<
      string,
      Array<{ trackId: string; ms: number; sessionId: string | null }>
    >();
    for (const ev of recentPlays) {
      const ms = Date.parse(ev.played_at);
      if (!Number.isFinite(ms)) continue;
      let list = playsByUser.get(ev.user_id);
      if (!list) {
        list = [];
        playsByUser.set(ev.user_id, list);
      }
      list.push({ trackId: ev.track_id, ms, sessionId: ev.session_id });
    }

    const flushSession = (session: Array<{ trackId: string; ms: number }>) => {
      if (session.length < 2) return;
      // Deduplicate consecutive identical track replays while preserving session order.
      const deduped: Array<{ trackId: string; ms: number }> = [];
      const seenInSession = new Set<string>();
      for (const item of session) {
        if (seenInSession.has(item.trackId)) continue;
        seenInSession.add(item.trackId);
        deduped.push(item);
      }
      if (deduped.length < 2) return;

      const lastMs = deduped[deduped.length - 1]!.ms;
      const ageDays = Math.max(0, (nowMs - lastMs) / DAY_MS);
      const decay = trueHalfLifeDecay(ageDays, COPLAY_HALF_LIFE_DAYS);
      const sizeNorm = 1 / Math.log2(deduped.length + 1);

      for (const item of deduped) {
        playFreq.set(item.trackId, (playFreq.get(item.trackId) ?? 0) + decay);
      }

      // Sliding window +/- 8 positions captures true sequential proximity in linear time.
      const WINDOW = 8;
      for (let i = 0; i < deduped.length; i++) {
        const a = deduped[i]!.trackId;
        const end = Math.min(deduped.length, i + 1 + WINDOW);
        for (let j = i + 1; j < end; j++) {
          const b = deduped[j]!.trackId;
          const distWeight = 1 / (1 + (j - i - 1) * 0.25);
          addPair(a, b, 'coplay', decay * sizeNorm * distWeight);
        }
      }
    };

    for (const userPlays of playsByUser.values()) {
      userPlays.sort((a, b) => a.ms - b.ms);
      let session: Array<{ trackId: string; ms: number }> = [];
      let prevSessionId: string | null = null;

      for (const ev of userPlays) {
        const prev = session[session.length - 1];
        const sameExplicitSession =
          ev.sessionId !== null && prevSessionId !== null && ev.sessionId === prevSessionId;
        const diffExplicitSession =
          ev.sessionId !== null && prevSessionId !== null && ev.sessionId !== prevSessionId;

        if (prev && !diffExplicitSession && (sameExplicitSession || ev.ms - prev.ms <= COPLAY_WINDOW_MS)) {
          session.push({ trackId: ev.trackId, ms: ev.ms });
        } else {
          flushSession(session);
          session = [{ trackId: ev.trackId, ms: ev.ms }];
        }
        prevSessionId = ev.sessionId;
      }
      flushSession(session);
    }

    // Signal B: Multi-user like co-occurrence (IDF weighted by user like volume).
    const likeFreq = new Map<string, number>();
    const likeRows = this.db
      .prepare(`
        SELECT l.user_id, l.track_id
        FROM likes l
        JOIN tracks t ON t.id = l.track_id AND t.is_available = 1
        ORDER BY l.user_id ASC, l.created_at DESC
      `)
      .all() as Array<{ user_id: string; track_id: string }>;

    const likesByUser = new Map<string, string[]>();
    for (const r of likeRows) {
      let arr = likesByUser.get(r.user_id);
      if (!arr) {
        arr = [];
        likesByUser.set(r.user_id, arr);
      }
      if (arr.length < 150) {
        arr.push(r.track_id);
      }
    }

    for (const liked of likesByUser.values()) {
      if (liked.length < 2) continue;
      const userWeight = 1 / Math.sqrt(liked.length);
      for (const tid of liked) {
        likeFreq.set(tid, (likeFreq.get(tid) ?? 0) + userWeight);
      }
      for (let i = 0; i < liked.length; i++) {
        const a = liked[i]!;
        for (let j = i + 1; j < liked.length; j++) {
          addPair(a, liked[j]!, 'like', userWeight);
        }
      }
    }

    // Signal C: Playlist co-occurrence (high-intent curation).
    const playlistFreq = new Map<string, number>();
    const plRows = this.db
      .prepare(`
        SELECT pt.playlist_id, pt.track_id
        FROM playlist_tracks pt
        JOIN tracks t ON t.id = pt.track_id AND t.is_available = 1
        ORDER BY pt.playlist_id ASC, pt.position ASC
      `)
      .all() as Array<{ playlist_id: string; track_id: string }>;

    const tracksByPl = new Map<string, string[]>();
    for (const r of plRows) {
      let arr = tracksByPl.get(r.playlist_id);
      if (!arr) {
        arr = [];
        tracksByPl.set(r.playlist_id, arr);
      }
      arr.push(r.track_id);
    }

    for (const plTracks of tracksByPl.values()) {
      if (plTracks.length < 2) continue;
      const plWeight = 1 / Math.sqrt(plTracks.length);
      for (const tid of plTracks) {
        playlistFreq.set(tid, (playlistFreq.get(tid) ?? 0) + plWeight);
      }
      const PL_WINDOW = plTracks.length <= 35 ? plTracks.length : 12;
      for (let i = 0; i < plTracks.length; i++) {
        const a = plTracks[i]!;
        const end = Math.min(plTracks.length, i + 1 + PL_WINDOW);
        for (let j = i + 1; j < end; j++) {
          const distBonus = 1 / (1 + (j - i - 1) * 0.08);
          addPair(a, plTracks[j]!, 'playlist', plWeight * distBonus);
        }
      }
    }

    // Debias via IDF + Bayesian shrinkage, then keep top K neighbors per track.
    const neighborsByTrack = new Map<
      string,
      Array<{
        neighbor: string;
        score: number;
        coplayScore: number;
        likeScore: number;
        playlistScore: number;
        support: number;
      }>
    >();

    const pushEdge = (
      src: string,
      dst: string,
      score: number,
      coplayScore: number,
      likeScore: number,
      playlistScore: number,
      support: number
    ) => {
      let list = neighborsByTrack.get(src);
      if (!list) {
        list = [];
        neighborsByTrack.set(src, list);
      }
      list.push({ neighbor: dst, score, coplayScore, likeScore, playlistScore, support });
    };

    for (const [key, acc] of pairMap) {
      const tabIdx = key.indexOf('\t');
      if (tabIdx <= 0) continue;
      const a = key.slice(0, tabIdx);
      const b = key.slice(tabIdx + 1);

      const coplayNorm =
        acc.coplay > 0
          ? Math.min(1, acc.coplay / Math.sqrt(Math.max(1e-6, (playFreq.get(a) ?? 1) * (playFreq.get(b) ?? 1))))
          : 0;
      const likeNorm =
        acc.like > 0
          ? Math.min(1, acc.like / Math.sqrt(Math.max(1e-6, (likeFreq.get(a) ?? 1) * (likeFreq.get(b) ?? 1))))
          : 0;
      const playlistNorm =
        acc.playlist > 0
          ? Math.min(
              1,
              acc.playlist / Math.sqrt(Math.max(1e-6, (playlistFreq.get(a) ?? 1) * (playlistFreq.get(b) ?? 1)))
            )
          : 0;

      const shrinkage = acc.support / (acc.support + SHRINKAGE_ITEM);
      const score = (coplayNorm * 0.5 + playlistNorm * 0.3 + likeNorm * 0.2) * shrinkage;
      if (score < 0.005) continue;

      const sRounded = Number(score.toFixed(4));
      const cpRounded = Number((coplayNorm * shrinkage).toFixed(4));
      const lkRounded = Number((likeNorm * shrinkage).toFixed(4));
      const plRounded = Number((playlistNorm * shrinkage).toFixed(4));
      pushEdge(a, b, sRounded, cpRounded, lkRounded, plRounded, acc.support);
      pushEdge(b, a, sRounded, cpRounded, lkRounded, plRounded, acc.support);
    }

    const insertSim = this.db.prepare(`
      INSERT INTO item_similarity (
        track_id, neighbor_track_id, score, coplay_score, like_score, playlist_score, support, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let inserted = 0;
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM item_similarity').run();
      for (const [trackId, list] of neighborsByTrack) {
        list.sort((x, y) => y.score - x.score || x.neighbor.localeCompare(y.neighbor));
        const top = list.slice(0, ITEM_SIM_TOP_K);
        for (const edge of top) {
          insertSim.run(
            trackId,
            edge.neighbor,
            edge.score,
            edge.coplayScore,
            edge.likeScore,
            edge.playlistScore,
            edge.support,
            nowIso
          );
          inserted++;
        }
      }
    });
    tx();

    return inserted;
  }

  rebuildArtistSimilarity(): number {
    const nowIso = new Date().toISOString();

    const activeArtists = this.db
      .prepare(`
        SELECT ta.artist_id, COUNT(DISTINCT ta.track_id) AS track_count
        FROM track_artists ta
        JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
        GROUP BY ta.artist_id
      `)
      .all() as Array<{ artist_id: string; track_count: number }>;

    const trackCountByArtist = new Map<string, number>();
    for (const a of activeArtists) {
      trackCountByArtist.set(a.artist_id, a.track_count);
    }
    if (trackCountByArtist.size < 2) {
      this.db.prepare('DELETE FROM artist_similarity').run();
      return 0;
    }

    const pairMap = new Map<string, ArtistPairAcc>();
    const getAcc = (a: string, b: string): ArtistPairAcc | null => {
      if (a === b || !trackCountByArtist.has(a) || !trackCountByArtist.has(b)) return null;
      const key = a < b ? `${a}\t${b}` : `${b}\t${a}`;
      let acc = pairMap.get(key);
      if (!acc) {
        acc = { collab: 0, cf: 0, cfSupport: 0, tag: 0, external: 0 };
        pairMap.set(key, acc);
      }
      return acc;
    };

    // 1. Local collaborations via track_artists.
    const collabRows = this.db
      .prepare(`
        SELECT ta1.artist_id AS a1, ta2.artist_id AS a2, COUNT(DISTINCT ta1.track_id) AS shared
        FROM track_artists ta1
        JOIN track_artists ta2 ON ta2.track_id = ta1.track_id AND ta1.artist_id < ta2.artist_id
        JOIN tracks t ON t.id = ta1.track_id AND t.is_available = 1
        GROUP BY ta1.artist_id, ta2.artist_id
      `)
      .all() as Array<{ a1: string; a2: string; shared: number }>;

    for (const r of collabRows) {
      const acc = getAcc(r.a1, r.a2);
      if (!acc) continue;
      const denom = Math.sqrt((trackCountByArtist.get(r.a1) ?? 1) * (trackCountByArtist.get(r.a2) ?? 1));
      const cosine = Math.min(1, r.shared / Math.max(1, denom));
      const volume = Math.min(1, Math.log1p(r.shared) / Math.log1p(4));
      acc.collab = Math.max(acc.collab, Math.min(1, cosine * 0.55 + volume * 0.45));
    }

    // 2. Artist-level CF aggregated from item_similarity.
    const taByTrack = new Map<string, string[]>();
    const taRows = this.db
      .prepare(`
        SELECT ta.track_id, ta.artist_id
        FROM track_artists ta
        JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
      `)
      .all() as Array<{ track_id: string; artist_id: string }>;
    for (const r of taRows) {
      let list = taByTrack.get(r.track_id);
      if (!list) {
        list = [];
        taByTrack.set(r.track_id, list);
      }
      list.push(r.artist_id);
    }

    const simEdges = this.db
      .prepare('SELECT track_id, neighbor_track_id, score FROM item_similarity WHERE track_id < neighbor_track_id')
      .all() as Array<{ track_id: string; neighbor_track_id: string; score: number }>;

    const artistCfWeightSum = new Map<string, number>();
    for (const e of simEdges) {
      const aList = taByTrack.get(e.track_id);
      const bList = taByTrack.get(e.neighbor_track_id);
      if (!aList || !bList) continue;
      for (const a of aList) {
        for (const b of bList) {
          if (a === b) continue;
          const acc = getAcc(a, b);
          if (!acc) continue;
          acc.cf += e.score;
          acc.cfSupport += 1;
          artistCfWeightSum.set(a, (artistCfWeightSum.get(a) ?? 0) + e.score);
          artistCfWeightSum.set(b, (artistCfWeightSum.get(b) ?? 0) + e.score);
        }
      }
    }

    // 3. Weighted IDF cosine similarity of artist_tags.
    const tagRows = this.db
      .prepare(`
        SELECT artist_id, tag, MAX(weight) AS weight
        FROM artist_tags
        GROUP BY artist_id, tag
      `)
      .all() as Array<{ artist_id: string; tag: string; weight: number }>;

    const artistsByTag = new Map<string, Array<{ artistId: string; weight: number }>>();
    const tagDf = new Map<string, number>();
    for (const r of tagRows) {
      if (!trackCountByArtist.has(r.artist_id)) continue;
      tagDf.set(r.tag, (tagDf.get(r.tag) ?? 0) + 1);
      let list = artistsByTag.get(r.tag);
      if (!list) {
        list = [];
        artistsByTag.set(r.tag, list);
      }
      list.push({ artistId: r.artist_id, weight: r.weight });
    }

    const totalArtists = trackCountByArtist.size;
    const normSqByArtist = new Map<string, number>();
    const tagIdf = new Map<string, number>();
    for (const [tag, df] of tagDf) {
      // Skip ultra-broad tags (>45% of catalog when >=25 artists) to avoid dense quadratic blowups.
      if (totalArtists >= 25 && df > totalArtists * 0.45) continue;
      const idf = Math.log((totalArtists + 1) / (df + 0.5)) + 0.5;
      tagIdf.set(tag, idf);
      const list = artistsByTag.get(tag) ?? [];
      for (const item of list) {
        const w = item.weight * idf;
        normSqByArtist.set(item.artistId, (normSqByArtist.get(item.artistId) ?? 0) + w * w);
      }
    }

    const tagDotMap = new Map<string, number>();
    for (const [tag, idf] of tagIdf) {
      const list = artistsByTag.get(tag) ?? [];
      if (list.length < 2) continue;
      // Cap per-tag expansion to top 180 weighted artists for bounded O(1) worst-case runtime at 50k tracks.
      const capped = list.length > 180 ? [...list].sort((a, b) => b.weight - a.weight).slice(0, 180) : list;
      for (let i = 0; i < capped.length; i++) {
        const x = capped[i]!;
        const wx = x.weight * idf;
        for (let j = i + 1; j < capped.length; j++) {
          const y = capped[j]!;
          const key = x.artistId < y.artistId ? `${x.artistId}\t${y.artistId}` : `${y.artistId}\t${x.artistId}`;
          tagDotMap.set(key, (tagDotMap.get(key) ?? 0) + wx * y.weight * idf);
        }
      }
    }

    for (const [key, dot] of tagDotMap) {
      const tabIdx = key.indexOf('\t');
      const a = key.slice(0, tabIdx);
      const b = key.slice(tabIdx + 1);
      const denom = Math.sqrt((normSqByArtist.get(a) ?? 1) * (normSqByArtist.get(b) ?? 1));
      const cos = denom > 0 ? Math.min(1, dot / denom) : 0;
      if (cos < 0.08) continue;
      const acc = getAcc(a, b);
      if (acc) acc.tag = Math.max(acc.tag, cos);
    }

    // 4. External artist relations mapped to local artists.
    const extRelRows = this.db
      .prepare(`
        SELECT artist_id, related_local_artist_id, MAX(weight) AS max_w, COUNT(DISTINCT source) AS src_cnt
        FROM artist_relations
        WHERE related_local_artist_id IS NOT NULL
        GROUP BY artist_id, related_local_artist_id
      `)
      .all() as Array<{ artist_id: string; related_local_artist_id: string; max_w: number; src_cnt: number }>;

    const directedExternal = new Map<string, number>();
    for (const r of extRelRows) {
      if (r.artist_id === r.related_local_artist_id) continue;
      if (!trackCountByArtist.has(r.artist_id) || !trackCountByArtist.has(r.related_local_artist_id)) continue;
      const multiSourceBoost = r.src_cnt >= 2 ? 1.15 : 1.0;
      const w = Math.min(1, r.max_w * multiSourceBoost);
      directedExternal.set(`${r.artist_id}\t${r.related_local_artist_id}`, w);
      const acc = getAcc(r.artist_id, r.related_local_artist_id);
      if (acc) {
        acc.external = Math.max(acc.external, w);
      }
    }

    // Combine into directed top-K artist_similarity rows.
    const edgesByArtist = new Map<
      string,
      Array<{
        neighbor: string;
        score: number;
        collab: number;
        cf: number;
        tag: number;
        external: number;
      }>
    >();

    const pushArtistEdge = (
      src: string,
      dst: string,
      collab: number,
      cf: number,
      tag: number,
      external: number
    ) => {
      const score = Math.min(1, collab * 0.35 + cf * 0.35 + tag * 0.25 + external * 0.3);
      if (score < 0.04) return;
      let list = edgesByArtist.get(src);
      if (!list) {
        list = [];
        edgesByArtist.set(src, list);
      }
      list.push({
        neighbor: dst,
        score: Number(score.toFixed(4)),
        collab: Number(collab.toFixed(4)),
        cf: Number(cf.toFixed(4)),
        tag: Number(tag.toFixed(4)),
        external: Number(external.toFixed(4)),
      });
    };

    for (const [key, acc] of pairMap) {
      const tabIdx = key.indexOf('\t');
      const a = key.slice(0, tabIdx);
      const b = key.slice(tabIdx + 1);

      let cfNorm = 0;
      if (acc.cf > 0) {
        const denom = Math.sqrt(
          Math.max(1e-6, (artistCfWeightSum.get(a) ?? 1) * (artistCfWeightSum.get(b) ?? 1))
        );
        const shrinkage = acc.cfSupport / (acc.cfSupport + SHRINKAGE_ARTIST);
        cfNorm = Math.min(1, (acc.cf / denom) * shrinkage);
      }

      const extAB = directedExternal.get(`${a}\t${b}`) ?? (directedExternal.get(`${b}\t${a}`) ?? 0) * 0.65;
      const extBA = directedExternal.get(`${b}\t${a}`) ?? (directedExternal.get(`${a}\t${b}`) ?? 0) * 0.65;

      pushArtistEdge(a, b, acc.collab, cfNorm, acc.tag, extAB);
      pushArtistEdge(b, a, acc.collab, cfNorm, acc.tag, extBA);
    }

    const insertArtSim = this.db.prepare(`
      INSERT INTO artist_similarity (
        artist_id, neighbor_artist_id, score, collab_score, cf_score, tag_score, external_score, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let inserted = 0;
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM artist_similarity').run();
      for (const [artistId, list] of edgesByArtist) {
        list.sort((x, y) => y.score - x.score || x.neighbor.localeCompare(y.neighbor));
        for (const e of list.slice(0, ARTIST_SIM_TOP_K)) {
          insertArtSim.run(artistId, e.neighbor, e.score, e.collab, e.cf, e.tag, e.external, nowIso);
          inserted++;
        }
      }
    });
    tx();

    return inserted;
  }

  rebuildUserProfileSync(userId: string): UserTasteProfile {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const prefRow = this.db
      .prepare('SELECT timezone_offset_min FROM user_rec_preferences WHERE user_id = ?')
      .get(userId) as { timezone_offset_min: number } | undefined;
    const tzOffsetMin = prefRow?.timezone_offset_min ?? 0;

    const existingMeta = this.db
      .prepare('SELECT version FROM user_taste_profiles WHERE user_id = ?')
      .get(userId) as { version: number } | undefined;
    const nextVersion = (existingMeta?.version ?? 0) + 1;

    const playRows = this.db
      .prepare(`
        SELECT pe.track_id,
               COALESCE(pe.duration_played_sec, pe.listened_sec) AS played_sec,
               COALESCE(pe.completed, 0) AS completed,
               COALESCE(pe.skipped, 0) AS skipped,
               COALESCE(pe.is_fast_skip, 0) AS is_fast_skip,
               pe.local_hour,
               pe.played_at,
               t.duration_sec, t.artist_id, t.album_id, t.year, t.original_year,
               t.genre, t.genres_json, t.mood, t.language, t.bpm AS tag_bpm,
               f.energy, f.chill, f.bpm AS feat_bpm, f.mood_tags_json
        FROM play_events pe
        JOIN tracks t ON t.id = pe.track_id
        LEFT JOIN track_audio_features f ON f.track_id = t.id
        WHERE pe.user_id = ?
        ORDER BY pe.played_at DESC
        LIMIT ?
      `)
      .all(userId, MAX_USER_PLAY_EVENTS) as Array<{
      track_id: string;
      played_sec: number;
      completed: number;
      skipped: number;
      is_fast_skip: number;
      local_hour: number | null;
      played_at: string;
      duration_sec: number;
      artist_id: string;
      album_id: string;
      year: number | null;
      original_year: number | null;
      genre: string | null;
      genres_json: string | null;
      mood: string | null;
      language: string | null;
      tag_bpm: number | null;
      energy: number | null;
      chill: number | null;
      feat_bpm: number | null;
      mood_tags_json: string | null;
    }>;

    const likeRows = this.db
      .prepare(`
        SELECT l.track_id, l.created_at,
               t.artist_id, t.album_id, t.year, t.original_year, t.genre, t.genres_json,
               t.mood, t.language, t.bpm AS tag_bpm,
               f.energy, f.chill, f.bpm AS feat_bpm, f.mood_tags_json
        FROM likes l
        JOIN tracks t ON t.id = l.track_id
        LEFT JOIN track_audio_features f ON f.track_id = t.id
        WHERE l.user_id = ?
        ORDER BY l.created_at DESC
      `)
      .all(userId) as Array<{
      track_id: string;
      created_at: string;
      artist_id: string;
      album_id: string;
      year: number | null;
      original_year: number | null;
      genre: string | null;
      genres_json: string | null;
      mood: string | null;
      language: string | null;
      tag_bpm: number | null;
      energy: number | null;
      chill: number | null;
      feat_bpm: number | null;
      mood_tags_json: string | null;
    }>;

    const playlistRows = this.db
      .prepare(`
        SELECT DISTINCT pt.track_id,
               t.artist_id, t.album_id, t.year, t.original_year, t.genre, t.genres_json,
               t.mood, t.language, t.bpm AS tag_bpm,
               f.energy, f.chill, f.bpm AS feat_bpm, f.mood_tags_json
        FROM playlists p
        JOIN playlist_tracks pt ON pt.playlist_id = p.id
        JOIN tracks t ON t.id = pt.track_id
        LEFT JOIN track_audio_features f ON f.track_id = t.id
        WHERE p.user_id = ?
      `)
      .all(userId) as Array<{
      track_id: string;
      artist_id: string;
      album_id: string;
      year: number | null;
      original_year: number | null;
      genre: string | null;
      genres_json: string | null;
      mood: string | null;
      language: string | null;
      tag_bpm: number | null;
      energy: number | null;
      chill: number | null;
      feat_bpm: number | null;
      mood_tags_json: string | null;
    }>;

    const totalPlaylists = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM playlists WHERE user_id = ?').get(userId) as {
        cnt: number;
      }
    ).cnt;

    const extPlayRows = this.db
      .prepare(`
        SELECT artist_name, genre, listened_sec, completed, skipped, played_at
        FROM external_play_events
        WHERE user_id = ?
        ORDER BY played_at DESC
        LIMIT 500
      `)
      .all(userId) as Array<{
      artist_name: string | null;
      genre: string | null;
      listened_sec: number;
      completed: number;
      skipped: number;
      played_at: string;
    }>;

    // Collect distinct touched track IDs to batch-load track_artists & track_tags.
    const touchedTrackIds = new Set<string>();
    for (const r of playRows) touchedTrackIds.add(r.track_id);
    for (const r of likeRows) touchedTrackIds.add(r.track_id);
    for (const r of playlistRows) touchedTrackIds.add(r.track_id);

    const trackArtists = new Map<string, string[]>();
    const trackTags = new Map<string, Array<{ tag: string; weight: number }>>();
    const touchedList = [...touchedTrackIds];

    for (let i = 0; i < touchedList.length; i += 450) {
      const chunk = touchedList.slice(i, i + 450);
      const ph = chunk.map(() => '?').join(', ');
      const taRows = this.db
        .prepare(`SELECT track_id, artist_id FROM track_artists WHERE track_id IN (${ph}) ORDER BY position ASC`)
        .all(...chunk) as Array<{ track_id: string; artist_id: string }>;
      for (const r of taRows) {
        let arr = trackArtists.get(r.track_id);
        if (!arr) {
          arr = [];
          trackArtists.set(r.track_id, arr);
        }
        arr.push(r.artist_id);
      }

      const ttRows = this.db
        .prepare(`
          SELECT track_id, tag, MAX(weight) AS weight
          FROM track_tags
          WHERE track_id IN (${ph})
          GROUP BY track_id, tag
        `)
        .all(...chunk) as Array<{ track_id: string; tag: string; weight: number }>;
      for (const r of ttRows) {
        let arr = trackTags.get(r.track_id);
        if (!arr) {
          arr = [];
          trackTags.set(r.track_id, arr);
        }
        arr.push({ tag: r.tag, weight: r.weight });
      }
    }

    // Aggregate per-track stats for user_track_stats.
    const statsByTrack = new Map<
      string,
      {
        playCount: number;
        completeCount: number;
        skipCount: number;
        fastSkipCount: number;
        decayedAffinity: number;
        lastPlayedAt: string | null;
        firstPlayedAt: string | null;
      }
    >();

    const artistRaw = new Map<string, { weight: number; count: number; label?: string }>();
    const genreRaw = new Map<string, { weight: number; count: number }>();
    const tagRaw = new Map<string, { weight: number; count: number }>();
    const moodRaw = new Map<string, { weight: number; count: number }>();
    const eraRaw = new Map<number, number>();
    const langRaw = new Map<string, { weight: number; count: number }>();

    const recentTrackIds: string[] = [];
    const recentTrackSeen = new Set<string>();
    const recentArtistIds: string[] = [];
    const recentArtistSeen = new Set<string>();

    // Audio weighted stats
    let energySum = 0;
    let energySqSum = 0;
    let energyW = 0;
    let chillSum = 0;
    let chillW = 0;
    let bpmSum = 0;
    let bpmSqSum = 0;
    let bpmW = 0;

    // Hourly profile accumulators
    const bucketCounts: Record<TimeBucket, number> = { morning: 0, afternoon: 0, evening: 0, night: 0 };
    const bucketEnergySum: Record<TimeBucket, number> = { morning: 0, afternoon: 0, evening: 0, night: 0 };
    const bucketEnergyCnt: Record<TimeBucket, number> = { morning: 0, afternoon: 0, evening: 0, night: 0 };
    const bucketGenres: Record<TimeBucket, Map<string, number>> = {
      morning: new Map(),
      afternoon: new Map(),
      evening: new Map(),
      night: new Map(),
    };
    const bucketMoods: Record<TimeBucket, Map<string, number>> = {
      morning: new Map(),
      afternoon: new Map(),
      evening: new Map(),
      night: new Map(),
    };

    const addWeight = (
      map: Map<string, { weight: number; count: number; label?: string }>,
      key: string,
      delta: number,
      incCount: boolean
    ) => {
      if (!key) return;
      let entry = map.get(key);
      if (!entry) {
        entry = { weight: 0, count: 0 };
        map.set(key, entry);
      }
      entry.weight += delta;
      if (incCount) entry.count += 1;
    };

    const foldMetadataSignal = (
      trackId: string,
      primaryArtistId: string,
      year: number | null,
      originalYear: number | null,
      genre: string | null,
      genresJson: string | null,
      mood: string | null,
      language: string | null,
      energy: number | null,
      chill: number | null,
      bpm: number | null,
      moodTagsJson: string | null,
      delta: number,
      incCount: boolean
    ) => {
      const aIds = trackArtists.get(trackId) ?? [primaryArtistId];
      for (const aid of aIds) {
        addWeight(artistRaw, aid, delta, incCount);
      }
      const genres = [
        ...parseJsonStringArray(genresJson),
        ...splitCompoundTags(genre),
      ];
      for (const g of new Set(genres)) {
        addWeight(genreRaw, g, delta, incCount);
      }
      const tags = trackTags.get(trackId);
      if (tags) {
        for (const t of tags) {
          addWeight(tagRaw, t.tag, delta * t.weight, incCount);
        }
      }
      const moods = [
        ...splitCompoundTags(mood),
        ...parseJsonStringArray(moodTagsJson),
      ];
      for (const m of new Set(moods)) {
        addWeight(moodRaw, m, delta, incCount);
      }
      const effYear = originalYear ?? year;
      if (effYear && effYear >= 1920 && effYear <= 2100 && delta > 0) {
        const decade = Math.floor(effYear / 10) * 10;
        eraRaw.set(decade, (eraRaw.get(decade) ?? 0) + delta);
      }
      if (language) {
        const normLang = normalizeKey(language);
        if (normLang.length >= 2) {
          addWeight(langRaw, normLang, delta, incCount);
        }
      }
      if (delta > 0) {
        if (energy !== null && Number.isFinite(energy)) {
          energySum += energy * delta;
          energySqSum += energy * energy * delta;
          energyW += delta;
        }
        if (chill !== null && Number.isFinite(chill)) {
          chillSum += chill * delta;
          chillW += delta;
        }
        if (bpm !== null && Number.isFinite(bpm) && bpm >= 20 && bpm <= 300) {
          bpmSum += bpm * delta;
          bpmSqSum += bpm * bpm * delta;
          bpmW += delta;
        }
      }
    };

    let totalNonFastSkipPlays = 0;

    for (const ev of playRows) {
      const ms = Date.parse(ev.played_at);
      const ageDays = Number.isFinite(ms) ? Math.max(0, (nowMs - ms) / DAY_MS) : 30;
      const evalPlay = computePlayEventDelta({
        listenedSec: ev.played_sec,
        durationSec: ev.duration_sec,
        completed: ev.completed === 1,
        skipped: ev.skipped === 1,
        isFastSkip: ev.is_fast_skip === 1,
        ageDays,
      });

      let st = statsByTrack.get(ev.track_id);
      if (!st) {
        st = {
          playCount: 0,
          completeCount: 0,
          skipCount: 0,
          fastSkipCount: 0,
          decayedAffinity: 0,
          lastPlayedAt: null,
          firstPlayedAt: null,
        };
        statsByTrack.set(ev.track_id, st);
      }

      if (!evalPlay.isFastSkip) {
        st.playCount += 1;
        totalNonFastSkipPlays += 1;
      }
      if (evalPlay.isCompleted) st.completeCount += 1;
      if (evalPlay.isSkipped) st.skipCount += 1;
      if (evalPlay.isFastSkip) st.fastSkipCount += 1;
      st.decayedAffinity += evalPlay.delta;
      if (!st.lastPlayedAt || ev.played_at > st.lastPlayedAt) st.lastPlayedAt = ev.played_at;
      if (!st.firstPlayedAt || ev.played_at < st.firstPlayedAt) st.firstPlayedAt = ev.played_at;

      if (!evalPlay.isFastSkip && !recentTrackSeen.has(ev.track_id) && recentTrackIds.length < 30) {
        recentTrackSeen.add(ev.track_id);
        recentTrackIds.push(ev.track_id);
      }
      if (!evalPlay.isFastSkip && recentArtistIds.length < 20) {
        for (const aid of trackArtists.get(ev.track_id) ?? [ev.artist_id]) {
          if (!recentArtistSeen.has(aid) && recentArtistIds.length < 20) {
            recentArtistSeen.add(aid);
            recentArtistIds.push(aid);
          }
        }
      }

      foldMetadataSignal(
        ev.track_id,
        ev.artist_id,
        ev.year,
        ev.original_year,
        ev.genre,
        ev.genres_json,
        ev.mood,
        ev.language,
        ev.energy,
        ev.chill,
        ev.feat_bpm ?? ev.tag_bpm,
        ev.mood_tags_json,
        evalPlay.delta,
        !evalPlay.isFastSkip
      );

      // Hourly distribution for positive listens.
      if (evalPlay.delta > 0 && Number.isFinite(ms)) {
        const localHour =
          ev.local_hour !== null && Number.isFinite(ev.local_hour)
            ? ev.local_hour
            : new Date(ms + tzOffsetMin * 60_000).getUTCHours();
        const bucket = hourToTimeBucket(localHour);
        bucketCounts[bucket] += 1;
        if (ev.energy !== null && Number.isFinite(ev.energy)) {
          bucketEnergySum[bucket] += ev.energy;
          bucketEnergyCnt[bucket] += 1;
        }
        const genres = [...parseJsonStringArray(ev.genres_json), ...splitCompoundTags(ev.genre)];
        for (const g of new Set(genres)) {
          bucketGenres[bucket].set(g, (bucketGenres[bucket].get(g) ?? 0) + evalPlay.delta);
        }
        const moods = [...splitCompoundTags(ev.mood), ...parseJsonStringArray(ev.mood_tags_json)];
        for (const m of new Set(moods)) {
          bucketMoods[bucket].set(m, (bucketMoods[bucket].get(m) ?? 0) + evalPlay.delta);
        }
      }
    }

    // Explicit Likes: clean bounded intent (+2.2 track affinity, NOT double-counted in scoring.ts!).
    const likedSet = new Set<string>();
    for (const lk of likeRows) {
      likedSet.add(lk.track_id);
      let st = statsByTrack.get(lk.track_id);
      if (!st) {
        st = {
          playCount: 0,
          completeCount: 0,
          skipCount: 0,
          fastSkipCount: 0,
          decayedAffinity: 0,
          lastPlayedAt: null,
          firstPlayedAt: null,
        };
        statsByTrack.set(lk.track_id, st);
      }
      st.decayedAffinity += 2.2;
      foldMetadataSignal(
        lk.track_id,
        lk.artist_id,
        lk.year,
        lk.original_year,
        lk.genre,
        lk.genres_json,
        lk.mood,
        lk.language,
        lk.energy,
        lk.chill,
        lk.feat_bpm ?? lk.tag_bpm,
        lk.mood_tags_json,
        1.8,
        true
      );
    }

    // User Playlists: high-intent curation (+1.0 track affinity, +0.9 taste vector).
    for (const pl of playlistRows) {
      let st = statsByTrack.get(pl.track_id);
      if (!st) {
        st = {
          playCount: 0,
          completeCount: 0,
          skipCount: 0,
          fastSkipCount: 0,
          decayedAffinity: 0,
          lastPlayedAt: null,
          firstPlayedAt: null,
        };
        statsByTrack.set(pl.track_id, st);
      }
      st.decayedAffinity += likedSet.has(pl.track_id) ? 0.5 : 1.0;
      foldMetadataSignal(
        pl.track_id,
        pl.artist_id,
        pl.year,
        pl.original_year,
        pl.genre,
        pl.genres_json,
        pl.mood,
        pl.language,
        pl.energy,
        pl.chill,
        pl.feat_bpm ?? pl.tag_bpm,
        pl.mood_tags_json,
        0.9,
        false
      );
    }

    // Fold in external_play_events gently so preview/external listens teach taste.
    if (extPlayRows.length > 0) {
      const extArtistNorms = new Set<string>();
      for (const ep of extPlayRows) {
        if (ep.artist_name) extArtistNorms.add(normalizeKey(ep.artist_name));
      }
      const localByNorm = new Map<string, string>();
      const normsArr = [...extArtistNorms];
      for (let i = 0; i < normsArr.length; i += 400) {
        const chunk = normsArr.slice(i, i + 400);
        if (chunk.length === 0) continue;
        const ph = chunk.map(() => '?').join(', ');
        const matched = this.db
          .prepare(`SELECT id, norm_name FROM artists WHERE norm_name IN (${ph})`)
          .all(...chunk) as Array<{ id: string; norm_name: string }>;
        for (const m of matched) localByNorm.set(m.norm_name, m.id);
      }

      for (const ep of extPlayRows) {
        const ms = Date.parse(ep.played_at);
        const ageDays = Number.isFinite(ms) ? Math.max(0, (nowMs - ms) / DAY_MS) : 30;
        const decay = trueHalfLifeDecay(ageDays, PLAY_HALF_LIFE_DAYS);
        const delta =
          ep.skipped === 1 ? -0.6 * decay : ep.completed === 1 ? 1.2 * decay : 0.65 * decay;
        if (ep.artist_name) {
          const localId = localByNorm.get(normalizeKey(ep.artist_name));
          if (localId) addWeight(artistRaw, localId, delta, ep.skipped !== 1);
        }
        for (const g of splitCompoundTags(ep.genre)) {
          addWeight(genreRaw, g, delta * 0.8, ep.skipped !== 1);
          addWeight(tagRaw, g, delta * 0.7, ep.skipped !== 1);
        }
      }
    }

    // Attach artist names as labels for top artists.
    const topArtistKeys = [...artistRaw.entries()]
      .filter(([, v]) => v.weight > 0)
      .sort((a, b) => b[1].weight - a[1].weight)
      .slice(0, 60)
      .map(([id]) => id);
    if (topArtistKeys.length > 0) {
      const ph = topArtistKeys.map(() => '?').join(', ');
      const names = this.db
        .prepare(`SELECT id, name FROM artists WHERE id IN (${ph})`)
        .all(...topArtistKeys) as Array<{ id: string; name: string }>;
      for (const n of names) {
        const entry = artistRaw.get(n.id);
        if (entry) entry.label = n.name;
      }
    }

    const topArtists = normalizePositiveMap(artistRaw, 40);
    const topGenres = normalizePositiveMap(genreRaw, 24);
    const topTags = normalizePositiveMap(tagRaw, 40);
    const topMoods = normalizePositiveMap(moodRaw, 16);
    const topLanguages = normalizePositiveMap(langRaw, 8);

    // Eras normalized to [0, 1].
    const eraTotal = [...eraRaw.values()].reduce((s, v) => s + v, 0);
    const topEras =
      eraTotal > 0
        ? [...eraRaw.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([decade, val]) => ({ decade, weight: Number((val / eraTotal).toFixed(4)) }))
        : [];

    const energyMean = energyW > 0 ? energySum / energyW : null;
    const energyStd =
      energyW > 0 && energyMean !== null
        ? Math.sqrt(Math.max(0, energySqSum / energyW - energyMean * energyMean))
        : null;
    const chillMean = chillW > 0 ? chillSum / chillW : null;
    const bpmMean = bpmW > 0 ? bpmSum / bpmW : null;
    const bpmStd =
      bpmW > 0 && bpmMean !== null
        ? Math.sqrt(Math.max(0, bpmSqSum / bpmW - bpmMean * bpmMean))
        : null;

    const totalBucketPlays =
      bucketCounts.morning + bucketCounts.afternoon + bucketCounts.evening + bucketCounts.night;
    const hourlyProfile = emptyHourlyProfile();
    for (const bucket of ['morning', 'afternoon', 'evening', 'night'] as TimeBucket[]) {
      hourlyProfile[bucket] = {
        playShare: totalBucketPlays > 0 ? Number((bucketCounts[bucket] / totalBucketPlays).toFixed(4)) : 0,
        avgEnergy:
          bucketEnergyCnt[bucket] > 0
            ? Number((bucketEnergySum[bucket] / bucketEnergyCnt[bucket]).toFixed(4))
            : null,
        topGenres: [...bucketGenres[bucket].entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([g]) => g),
        topMoods: [...bucketMoods[bucket].entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([m]) => m),
      };
    }

    const tasteClusters = this.buildTasteClusters(topArtists, energyMean);
    const isColdStart =
      totalNonFastSkipPlays < 3 && likeRows.length < 2 && playlistRows.length === 0;

    const profile: UserTasteProfile = {
      version: nextVersion,
      userId,
      computedAt: nowIso,
      totalPlays: totalNonFastSkipPlays,
      totalLikes: likeRows.length,
      totalPlaylists,
      isColdStart,
      topArtists,
      topGenres,
      topTags,
      topMoods,
      topEras,
      topLanguages,
      energyPreference: {
        mean: energyMean !== null ? Number(energyMean.toFixed(4)) : null,
        std: energyStd !== null ? Number(energyStd.toFixed(4)) : null,
        chillMean: chillMean !== null ? Number(chillMean.toFixed(4)) : null,
        bpmMean: bpmMean !== null ? Number(bpmMean.toFixed(1)) : null,
        bpmStd: bpmStd !== null ? Number(bpmStd.toFixed(1)) : null,
      },
      hourlyProfile,
      tasteClusters,
      recentArtistIds,
      recentTrackIds,
    };

    // Persist user_track_stats + user_taste_profiles atomically.
    const upsertUserTrack = this.db.prepare(`
      INSERT INTO user_track_stats (
        user_id, track_id, play_count, complete_count, skip_count, fast_skip_count,
        decayed_affinity, last_played_at, first_played_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, track_id) DO UPDATE SET
        play_count = excluded.play_count,
        complete_count = excluded.complete_count,
        skip_count = excluded.skip_count,
        fast_skip_count = excluded.fast_skip_count,
        decayed_affinity = excluded.decayed_affinity,
        last_played_at = excluded.last_played_at,
        first_played_at = excluded.first_played_at,
        updated_at = excluded.updated_at
    `);
    const upsertProfile = this.db.prepare(`
      INSERT INTO user_taste_profiles (user_id, profile_json, total_plays, total_likes, version, dirty, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        profile_json = excluded.profile_json,
        total_plays = excluded.total_plays,
        total_likes = excluded.total_likes,
        version = excluded.version,
        dirty = 0,
        updated_at = excluded.updated_at
    `);

    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM user_track_stats WHERE user_id = ?').run(userId);
      for (const [trackId, st] of statsByTrack) {
        upsertUserTrack.run(
          userId,
          trackId,
          st.playCount,
          st.completeCount,
          st.skipCount,
          st.fastSkipCount,
          Number(st.decayedAffinity.toFixed(4)),
          st.lastPlayedAt,
          st.firstPlayedAt,
          nowIso
        );
      }
      upsertProfile.run(
        userId,
        JSON.stringify(profile),
        totalNonFastSkipPlays,
        likeRows.length,
        nextVersion,
        nowIso
      );
    });
    tx();

    return profile;
  }

  private buildTasteClusters(
    topArtists: WeightedEntry[],
    fallbackEnergy: number | null
  ): TasteCluster[] {
    const seeds = topArtists.slice(0, 24);
    if (seeds.length === 0) return [];

    const seedIds = seeds.map((s) => s.id);
    const ph = seedIds.map(() => '?').join(', ');

    // Load artist tags & pairwise artist_similarity among top 24 artists.
    const tagsByArtist = new Map<string, Set<string>>();
    const tagRows = this.db
      .prepare(`
        SELECT artist_id, tag, MAX(weight) AS weight
        FROM artist_tags
        WHERE artist_id IN (${ph})
        GROUP BY artist_id, tag
        ORDER BY weight DESC
      `)
      .all(...seedIds) as Array<{ artist_id: string; tag: string; weight: number }>;
    for (const r of tagRows) {
      let set = tagsByArtist.get(r.artist_id);
      if (!set) {
        set = new Set();
        tagsByArtist.set(r.artist_id, set);
      }
      if (set.size < 8) set.add(r.tag);
    }

    const simMap = new Map<string, number>();
    const simRows = this.db
      .prepare(`
        SELECT artist_id, neighbor_artist_id, score
        FROM artist_similarity
        WHERE artist_id IN (${ph}) AND neighbor_artist_id IN (${ph})
      `)
      .all(...seedIds, ...seedIds) as Array<{
      artist_id: string;
      neighbor_artist_id: string;
      score: number;
    }>;
    for (const r of simRows) {
      simMap.set(`${r.artist_id}\t${r.neighbor_artist_id}`, r.score);
    }

    // Load average energy per top artist from track_audio_features.
    const artistEnergy = new Map<string, number>();
    const energyRows = this.db
      .prepare(`
        SELECT ta.artist_id, AVG(f.energy) AS avg_e
        FROM track_artists ta
        JOIN track_audio_features f ON f.track_id = ta.track_id AND f.energy IS NOT NULL
        WHERE ta.artist_id IN (${ph})
        GROUP BY ta.artist_id
      `)
      .all(...seedIds) as Array<{ artist_id: string; avg_e: number }>;
    for (const r of energyRows) {
      if (Number.isFinite(r.avg_e)) artistEnergy.set(r.artist_id, r.avg_e);
    }

    const pairAffinity = (a: string, b: string): number => {
      const graphSim = Math.max(simMap.get(`${a}\t${b}`) ?? 0, simMap.get(`${b}\t${a}`) ?? 0);
      const ta = tagsByArtist.get(a);
      const tb = tagsByArtist.get(b);
      let tagJaccard = 0;
      if (ta && tb && ta.size > 0 && tb.size > 0) {
        let inter = 0;
        for (const t of ta) if (tb.has(t)) inter++;
        tagJaccard = inter / (ta.size + tb.size - inter);
      }
      return Math.max(graphSim, tagJaccard * 0.85, graphSim * 0.65 + tagJaccard * 0.35);
    };

    // Greedy medoid clustering into up to 6 coherent taste clusters.
    interface WorkingCluster {
      members: WeightedEntry[];
      tags: Map<string, number>;
      weight: number;
    }

    const clusters: WorkingCluster[] = [];
    const MAX_CLUSTERS = 6;
    const MERGE_THRESHOLD = 0.25;

    for (const artist of seeds) {
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < clusters.length; i++) {
        const c = clusters[i]!;
        let simSum = 0;
        for (const m of c.members) {
          simSum += pairAffinity(artist.id, m.id);
        }
        const avgSim = simSum / c.members.length;
        if (avgSim > bestScore) {
          bestScore = avgSim;
          bestIdx = i;
        }
      }

      if (bestIdx !== -1 && (bestScore >= MERGE_THRESHOLD || clusters.length >= MAX_CLUSTERS)) {
        const target = clusters[bestIdx]!;
        target.members.push(artist);
        target.weight += artist.weight;
        for (const tag of tagsByArtist.get(artist.id) ?? []) {
          target.tags.set(tag, (target.tags.get(tag) ?? 0) + artist.weight);
        }
      } else {
        const tagMap = new Map<string, number>();
        for (const tag of tagsByArtist.get(artist.id) ?? []) {
          tagMap.set(tag, artist.weight);
        }
        clusters.push({ members: [artist], tags: tagMap, weight: artist.weight });
      }
    }

    clusters.sort((a, b) => b.weight - a.weight);

    const totalWeight = clusters.reduce((s, c) => s + c.weight, 0) || 1;
    return clusters.slice(0, MAX_CLUSTERS).map((c, idx) => {
      const seedTags = [...c.tags.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([t]) => t);
      const topNames = c.members
        .slice(0, 2)
        .map((m) => m.label)
        .filter((x): x is string => Boolean(x));

      let eSum = 0;
      let eCnt = 0;
      for (const m of c.members) {
        const e = artistEnergy.get(m.id);
        if (e !== undefined) {
          eSum += e;
          eCnt++;
        }
      }
      const centroidEnergy = eCnt > 0 ? Number((eSum / eCnt).toFixed(4)) : fallbackEnergy;
      const primaryTag = seedTags[0] ? seedTags[0].replace(/\b\w/g, (ch) => ch.toUpperCase()) : '';
      const label =
        topNames.length > 0
          ? primaryTag
            ? `${topNames.join(', ')} • ${primaryTag}`
            : topNames.join(', ')
          : primaryTag || `Mix Cluster ${idx + 1}`;

      return {
        id: `cluster-${idx + 1}`,
        label,
        seedArtistIds: c.members.map((m) => m.id),
        seedTags,
        centroidEnergy,
        weight: Number((c.weight / totalWeight).toFixed(4)),
      };
    });
  }

  recordUserActivity(userId: string, event: UserActivityEvent): void {
    const nowIso = new Date().toISOString();

    const tx = this.db.transaction(() => {
      if (event.kind === 'play' && event.trackId) {
        const playedAt = event.playedAt ?? nowIso;
        let durationSec = event.durationSec;
        if (durationSec === undefined) {
          const tRow = this.db
            .prepare('SELECT duration_sec FROM tracks WHERE id = ?')
            .get(event.trackId) as { duration_sec: number } | undefined;
          durationSec = tRow?.duration_sec ?? 0;
        }
        const evalPlay = computePlayEventDelta({
          listenedSec: event.listenedSec ?? 0,
          durationSec,
          completed: event.completed,
          skipped: event.skipped,
          isFastSkip: event.isFastSkip,
          ageDays: 0,
        });

        this.db
          .prepare(`
            INSERT INTO user_track_stats (
              user_id, track_id, play_count, complete_count, skip_count, fast_skip_count,
              decayed_affinity, last_played_at, first_played_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id, track_id) DO UPDATE SET
              play_count = user_track_stats.play_count + excluded.play_count,
              complete_count = user_track_stats.complete_count + excluded.complete_count,
              skip_count = user_track_stats.skip_count + excluded.skip_count,
              fast_skip_count = user_track_stats.fast_skip_count + excluded.fast_skip_count,
              decayed_affinity = user_track_stats.decayed_affinity + excluded.decayed_affinity,
              last_played_at = CASE
                WHEN user_track_stats.last_played_at IS NULL OR excluded.last_played_at > user_track_stats.last_played_at
                THEN excluded.last_played_at ELSE user_track_stats.last_played_at END,
              first_played_at = COALESCE(user_track_stats.first_played_at, excluded.first_played_at),
              updated_at = excluded.updated_at
          `)
          .run(
            userId,
            event.trackId,
            evalPlay.isFastSkip ? 0 : 1,
            evalPlay.isCompleted ? 1 : 0,
            evalPlay.isSkipped ? 1 : 0,
            evalPlay.isFastSkip ? 1 : 0,
            Number(evalPlay.delta.toFixed(4)),
            playedAt,
            playedAt,
            nowIso
          );
      } else if ((event.kind === 'like' || event.kind === 'unlike') && event.trackId) {
        const delta = event.kind === 'like' ? 2.2 : -2.2;
        this.db
          .prepare(`
            INSERT INTO user_track_stats (
              user_id, track_id, play_count, complete_count, skip_count, fast_skip_count,
              decayed_affinity, last_played_at, first_played_at, updated_at
            ) VALUES (?, ?, 0, 0, 0, 0, ?, NULL, NULL, ?)
            ON CONFLICT(user_id, track_id) DO UPDATE SET
              decayed_affinity = user_track_stats.decayed_affinity + excluded.decayed_affinity,
              updated_at = excluded.updated_at
          `)
          .run(userId, event.trackId, delta, nowIso);
      }

      // Mark user taste profile dirty and invalidate SQLite home cache for this user.
      this.db
        .prepare('UPDATE user_taste_profiles SET dirty = 1, updated_at = ? WHERE user_id = ?')
        .run(nowIso, userId);
      this.db.prepare('DELETE FROM rec_home_cache WHERE user_id = ?').run(userId);
    });
    tx();
  }

  getUserTasteProfile(userId: string): UserTasteProfile {
    this.ensureMaterialized(userId);
    const row = this.db
      .prepare('SELECT profile_json FROM user_taste_profiles WHERE user_id = ?')
      .get(userId) as { profile_json: string } | undefined;
    if (row) {
      try {
        return JSON.parse(row.profile_json) as UserTasteProfile;
      } catch {
        // Recompute on corrupt JSON.
      }
    }
    return this.rebuildUserProfileSync(userId);
  }

  dispose(): void {
    this.disposed = true;
    this.cancelledJobs.clear();
  }
}
