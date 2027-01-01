import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { generateId, normalizeKey, sha256Hex } from '../../utils/crypto';
import { getServerSettings, REC_PRESETS, ServerSettings } from '../../utils/settings';
import { DiscoverService, ExternalArtistDto, ExternalTrackDto } from '../discover/service';
import {
  formatExternalAsUnifiedTrack,
  formatTrack,
  parseExternalEntityId,
  TrackRow,
} from '../library/router';
import {
  formatRecJobRow,
  hourToTimeBucket,
  parseJsonStringArray,
  RecJobRow,
  RecMaterializer,
  splitCompoundTags,
  UserActivityEvent,
} from './materializer';
import { buildMixesAndShelves, loadArtistSummaries } from './mixes';
import {
  ActiveFeedbackMaps,
  computeEffectiveWeights,
  diversifyAndPace,
  expandMoodTokens,
  formatScoredTrack,
  generateCandidates,
  hydrateCandidates,
  loadActiveFeedback,
  resolveEnergyTarget,
  resolveLocalHour,
  scoreCandidates,
  ScoredCandidate,
  ScoringContext,
} from './scoring';
import type {
  ArtistSummaryDto,
  AudioFeatureSummary,
  FeedbackAction,
  FeedbackTargetType,
  HomeRecommendationsResponse,
  HomeRequestOptions,
  MixCardDto,
  MixDetailResponse,
  RadioRecommendationsResponse,
  RadioRequestOptions,
  RadioSeedDto,
  RecAdminOverview,
  RecInspectRequest,
  RecInspectResponse,
  RecJobKind,
  RecJobRecord,
  RecommendedExternalTrackDto,
  RecommendedTrackDto,
  RecQualityAnalytics,
  RecUserEventInput,
  SaveMixResponse,
  SimilarArtistsResponse,
  SimilarExternalArtistDto,
  SimilarLocalArtistDto,
  UserFeedbackInput,
  UserFeedbackItem,
  UserRecPreferences,
  UserRecPreferencesPatch,
  UserTasteProfile,
} from './types';

export { type MixCardDto } from './types';

export interface EnrichmentServiceLike {
  relinkLocalArtists(): number;
  enrichArtistOnDemand(artistId: string): Promise<void>;
  startBatchJob(opts?: {
    limit?: number;
    force?: boolean;
    includeTracks?: boolean;
    includeArtists?: boolean;
  }): RecJobRecord;
  cancelJob(jobId: string): RecJobRecord | null;
  getJob(jobId: string): RecJobRecord | null;
  listJobs(limit?: number): RecJobRecord[];
  dispose(): void;
}

export interface AudioAnalyzerServiceLike {
  isFfmpegAvailable(): Promise<boolean>;
  analyzeTrack(trackId: string, opts?: { force?: boolean }): Promise<AudioFeatureSummary | null>;
  startBatchJob(opts?: { limit?: number; force?: boolean }): RecJobRecord;
  cancelJob(jobId: string): RecJobRecord | null;
  getJob(jobId: string): RecJobRecord | null;
  listJobs(limit?: number): RecJobRecord[];
  dispose(): void;
}

export interface RecommendationsServiceDeps {
  config?: AppConfig;
  materializer?: RecMaterializer;
  enrichment?: EnrichmentServiceLike;
  audioAnalyzer?: AudioAnalyzerServiceLike;
}

interface HomeCacheEntry {
  expiresAtMs: number;
  data: HomeRecommendationsResponse;
}

interface SwrDiscoverEntry {
  fetchedAtMs: number;
  tracks: RecommendedExternalTrackDto[];
}

interface RadioSessionState {
  token: string;
  userId: string;
  seed: RadioSeedDto;
  seedTrackId?: string;
  seedArtistId?: string;
  seedMixId?: string;
  seedMood?: string;
  seedProvider?: 'deezer' | 'itunes';
  seedExternalId?: string;
  servedIds: string[];
  updatedAtMs: number;
}

const DAY_MS = 86_400_000;
const MAX_MEM_HOME_CACHE = 200;
const MAX_SWR_DISCOVER_CACHE = 200;
const MAX_RADIO_SESSIONS = 500;
const RADIO_SESSION_TTL_MS = 2 * 60 * 60_000;
const SWR_FRESH_MS = 15 * 60_000;
const SWR_STALE_MS = 2 * 60 * 60_000;
const EXTERNAL_SOFT_TIMEOUT_MS = 1500;

function createFallbackConfig(): AppConfig {
  return {
    nodeEnv: 'development',
    host: '127.0.0.1',
    port: 3001,
    jwtSecret: 'fallback-config-secret-placeholder-32ch',
    jwtSecretBytes: new Uint8Array(32),
    jwtAccessTtlSec: 900,
    refreshTokenTtlDays: 60,
    dbPath: ':memory:',
    cacheDir: './data/cache',
    musicRoot: null,
    importRoot: null,
    allowedOrigins: [],
    debugSql: false,
    upstreamTimeoutMs: 7000,
    maxTranslateLength: 15000,
    cookieSecure: false,
    trustProxy: false,
    ytDlpPath: null,
    ytDlpCookiesFile: null,
    ffmpegPath: null,
    discoverEnabled: true,
    discoverStreamCacheMb: 1024,
    discoverStreamCacheTtlHours: 24,
    flacOnlySearch: false,
    autoPersistStreams: true,
    slskdUrl: null,
    slskdApiKey: null,
    slskdDownloadDir: null,
    lastfmApiKey: null,
    musicBrainzContact: 'MWL-Server/2.0 (self-hosted)',
    externalMetadataEnabled: true,
    audioAnalysisEnabled: true,
    audioAnalysisConcurrency: 2,
    recRebuildIntervalMinutes: 60,
    recHomeCacheTtlSec: 300,
  };
}

function titleCase(str: string): string {
  return str.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function sanitizeExternalRelationId(source: string, normName: string): string {
  const safeSource = source.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'ext';
  const safeSlug = normName
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  const hash = sha256Hex(`${source}:${normName}`).slice(0, 12);
  const base = safeSlug ? `rel_${safeSource}_${safeSlug}` : `rel_${safeSource}_${hash}`;
  return base.length <= 64 ? base : `${base.slice(0, 51)}_${hash}`;
}

function utcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

async function raceSoftTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class RecommendationsService {
  private readonly config: AppConfig;
  private readonly materializer: RecMaterializer;
  private readonly ownsMaterializer: boolean;
  private readonly enrichment?: EnrichmentServiceLike;
  private readonly audioAnalyzer?: AudioAnalyzerServiceLike;

  private readonly memHomeCache = new Map<string, HomeCacheEntry>();
  private readonly swrDiscoverCache = new Map<string, SwrDiscoverEntry>();
  private readonly swrInFlight = new Map<string, Promise<RecommendedExternalTrackDto[]>>();
  private readonly radioSessions = new Map<string, RadioSessionState>();
  private disposed = false;

  constructor(
    private readonly db: SqliteDb,
    private readonly discover: DiscoverService,
    deps?: RecommendationsServiceDeps
  ) {
    this.config = deps?.config ?? createFallbackConfig();
    this.materializer = deps?.materializer ?? new RecMaterializer(db);
    this.ownsMaterializer = !deps?.materializer;
    this.enrichment = deps?.enrichment;
    this.audioAnalyzer = deps?.audioAnalyzer;
  }

  private getSettings(): ServerSettings {
    return getServerSettings(this.db, this.config);
  }

  private canUseExternalTracks(settings: ServerSettings, requestedInclude: boolean): boolean {
    if (!requestedInclude || !settings.discoverEnabled) return false;
    if (settings.flacOnlySearch && !this.discover.isLosslessConfigured()) return false;
    return true;
  }

  private filterExternalTracksByFlac(
    tracks: ExternalTrackDto[],
    settings: ServerSettings
  ): ExternalTrackDto[] {
    const losslessConfigured = this.discover.isLosslessConfigured();
    return tracks.filter((t) => {
      if (t.inLibrary) return false;
      if (!settings.flacOnlySearch) return true;
      return losslessConfigured || t.isLossless || t.losslessAvailable;
    });
  }

  private evictUserMemCache(userId?: string): void {
    if (!userId) {
      this.memHomeCache.clear();
      return;
    }
    const prefix = `${userId}::`;
    for (const key of this.memHomeCache.keys()) {
      if (key.startsWith(prefix)) this.memHomeCache.delete(key);
    }
  }

  private putMemHomeCache(fullKey: string, data: HomeRecommendationsResponse, ttlMs: number): void {
    if (this.memHomeCache.size >= MAX_MEM_HOME_CACHE) {
      const oldestKey = this.memHomeCache.keys().next().value;
      if (oldestKey) this.memHomeCache.delete(oldestKey);
    }
    this.memHomeCache.set(fullKey, {
      expiresAtMs: Date.now() + ttlMs,
      data,
    });
  }

  private loadRecentlyPlayed(
    userId: string,
    limit = 12,
    feedback?: ActiveFeedbackMaps
  ): RecommendedTrackDto[] {
    const fb = feedback ?? loadActiveFeedback(this.db, userId);
    const fetchLimit = Math.min(100, limit * 3 + fb.hiddenTracks.size);
    const rows = this.db
      .prepare(`
        SELECT t.id, t.rel_path, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
               t.track_number, t.disc_number, t.year, t.genre, t.genres_json, t.duration_sec,
               t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
               t.cover_hash, t.is_available, t.created_at, t.updated_at,
               CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked,
               MAX(pe.played_at) AS last_played_at
        FROM play_events pe
        JOIN tracks t ON t.id = pe.track_id AND t.is_available = 1
        LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
        WHERE pe.user_id = ? AND COALESCE(pe.is_fast_skip, 0) = 0
        GROUP BY t.id
        ORDER BY last_played_at DESC
        LIMIT ?
      `)
      .all(userId, userId, fetchLimit) as Array<TrackRow & { genres_json: string | null }>;

    if (rows.length === 0) return [];

    // Load all track_artists for recent tracks so hidden featured artists are also excluded.
    const ids = rows.map((r) => r.id);
    const ph = ids.map(() => '?').join(', ');
    const artistIdsByTrack = new Map<string, string[]>();
    if (fb.hiddenArtists.size > 0) {
      const taRows = this.db
        .prepare(`SELECT track_id, artist_id FROM track_artists WHERE track_id IN (${ph})`)
        .all(...ids) as Array<{ track_id: string; artist_id: string }>;
      for (const r of taRows) {
        let arr = artistIdsByTrack.get(r.track_id);
        if (!arr) {
          arr = [];
          artistIdsByTrack.set(r.track_id, arr);
        }
        arr.push(r.artist_id);
      }
    }

    const tagsByTrack = new Map<string, string[]>();
    if (fb.hiddenGenres.size > 0) {
      const ttRows = this.db
        .prepare(`SELECT track_id, tag FROM track_tags WHERE track_id IN (${ph})`)
        .all(...ids) as Array<{ track_id: string; tag: string }>;
      for (const r of ttRows) {
        let arr = tagsByTrack.get(r.track_id);
        if (!arr) {
          arr = [];
          tagsByTrack.set(r.track_id, arr);
        }
        arr.push(r.tag);
      }
    }

    const filtered: TrackRow[] = [];
    for (const r of rows) {
      if (fb.hiddenTracks.has(r.id)) continue;
      if (fb.hiddenArtists.size > 0) {
        const aIds = artistIdsByTrack.get(r.id) ?? [r.artist_id];
        if (aIds.some((aid) => fb.hiddenArtists.has(aid))) continue;
      }
      if (fb.hiddenGenres.size > 0) {
        const tTags = [
          ...(tagsByTrack.get(r.id) ?? []),
          ...parseJsonStringArray(r.genres_json),
          ...splitCompoundTags(r.genre),
        ];
        if (tTags.some((t) => fb.hiddenGenres.has(t))) continue;
      }
      filtered.push(r);
      if (filtered.length >= limit) break;
    }

    return filtered.map((r) => formatTrack(r));
  }

  private resolveTopArtists(
    profile: UserTasteProfile,
    limit = 8,
    feedback?: ActiveFeedbackMaps
  ): ArtistSummaryDto[] {
    const hiddenArtists = feedback?.hiddenArtists;
    let artistIds = profile.topArtists
      .map((a) => a.id)
      .filter((id) => !hiddenArtists || !hiddenArtists.has(id))
      .slice(0, limit);

    if (artistIds.length === 0) {
      // Cold-start fallback: popular artists across library, or most tracks in library.
      const fallbackLimit = Math.min(limit, 6);
      const fetchLimit = fallbackLimit + (hiddenArtists?.size ?? 0) + 6;
      const popArtists = this.db
        .prepare(`
          SELECT ta.artist_id,
                 SUM(COALESCE(g.popularity_score, 0)) AS pop_sum,
                 COUNT(DISTINCT t.id) AS track_cnt
          FROM track_artists ta
          JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
          LEFT JOIN track_stats_global g ON g.track_id = t.id
          GROUP BY ta.artist_id
          ORDER BY pop_sum DESC, track_cnt DESC
          LIMIT ?
        `)
        .all(fetchLimit) as Array<{ artist_id: string }>;
      artistIds = popArtists
        .map((r) => r.artist_id)
        .filter((id) => !hiddenArtists || !hiddenArtists.has(id))
        .slice(0, fallbackLimit);
    }
    const summaryMap = loadArtistSummaries(this.db, artistIds);
    return artistIds
      .map((id) => summaryMap.get(id))
      .filter((a): a is ArtistSummaryDto => Boolean(a));
  }

  private async fetchDiscoverOnlineMultiSeed(
    seedArtists: ArtistSummaryDto[],
    settings: ServerSettings
  ): Promise<RecommendedExternalTrackDto[]> {
    const pickedSeeds = seedArtists.slice(0, 4);
    const out: RecommendedExternalTrackDto[] = [];
    const seenExt = new Set<string>();
    const seenTitleArtist = new Set<string>();

    const appendTracks = (
      tracks: ExternalTrackDto[],
      reason: string,
      reasonCode: 'external_related' | 'external_trending',
      seedArtistName?: string
    ) => {
      for (const et of this.filterExternalTracksByFlac(tracks, settings)) {
        if (out.length >= 12) break;
        const extKey = `${et.provider}:${et.externalId}`;
        const taKey = `${normalizeKey(et.title)}::${normalizeKey(et.artistName || et.artist)}`;
        if (seenExt.has(extKey) || seenTitleArtist.has(taKey)) continue;
        seenExt.add(extKey);
        seenTitleArtist.add(taKey);
        const unified: RecommendedExternalTrackDto = {
          ...formatExternalAsUnifiedTrack(et),
          reason,
          reasonCode,
        };
        if (seedArtistName) {
          unified.reasonMeta = { seedArtistName };
        }
        out.push(unified);
      }
    };

    if (pickedSeeds.length > 0) {
      const results = await Promise.allSettled(
        pickedSeeds.map((ar) => this.discover.related(ar.name, '', 8))
      );
      for (let i = 0; i < results.length; i++) {
        const res = results[i]!;
        const seedAr = pickedSeeds[i]!;
        if (res.status === 'fulfilled') {
          appendTracks(
            res.value.tracks,
            `More like ${seedAr.name} online`,
            'external_related',
            seedAr.name
          );
        }
      }
    }

    if (out.length < 6) {
      try {
        const tr = await this.discover.trending(12);
        appendTracks(tr.tracks, 'Trending online discovery', 'external_trending');
      } catch {
        // Ignore upstream errors gracefully.
      }
    }

    return out.slice(0, 12);
  }

  private async getDiscoverOnlineSwr(
    userId: string,
    seedArtists: ArtistSummaryDto[],
    settings: ServerSettings,
    forceRefresh: boolean
  ): Promise<RecommendedExternalTrackDto[]> {
    const seedSig =
      seedArtists
        .slice(0, 4)
        .map((a) => a.id)
        .join(',') || 'cold';
    const key = `${userId}:${seedSig}:${settings.flacOnlySearch ? 'flac' : 'any'}`;
    const nowMs = Date.now();
    const cached = this.swrDiscoverCache.get(key);

    if (!forceRefresh && cached && nowMs - cached.fetchedAtMs < SWR_FRESH_MS) {
      return cached.tracks;
    }

    const triggerFetch = (): Promise<RecommendedExternalTrackDto[]> => {
      const existing = this.swrInFlight.get(key);
      if (existing) return existing;
      const promise = this.fetchDiscoverOnlineMultiSeed(seedArtists, settings)
        .then((tracks) => {
          if (!this.disposed) {
            if (this.swrDiscoverCache.size >= MAX_SWR_DISCOVER_CACHE) {
              const firstKey = this.swrDiscoverCache.keys().next().value;
              if (firstKey) this.swrDiscoverCache.delete(firstKey);
            }
            this.swrDiscoverCache.set(key, { fetchedAtMs: Date.now(), tracks });
          }
          return tracks;
        })
        .catch(() => cached?.tracks ?? [])
        .finally(() => {
          this.swrInFlight.delete(key);
        });
      this.swrInFlight.set(key, promise);
      return promise;
    };

    if (!forceRefresh && cached && nowMs - cached.fetchedAtMs < SWR_STALE_MS) {
      // Stale-while-revalidate: serve stale instantly and refresh in background.
      void triggerFetch();
      return cached.tracks;
    }

    // Cold miss: soft 1.5s cap so /home stays snappy even if upstream is slow.
    return raceSoftTimeout(triggerFetch(), EXTERNAL_SOFT_TIMEOUT_MS, cached?.tracks ?? []);
  }

  async getHome(
    userId: string,
    includeExternalOrOpts: boolean | HomeRequestOptions = true
  ): Promise<HomeRecommendationsResponse> {
    const opts: HomeRequestOptions =
      typeof includeExternalOrOpts === 'boolean'
        ? { includeExternal: includeExternalOrOpts }
        : includeExternalOrOpts ?? {};

    const settings = this.getSettings();
    const userPrefs = this.getPreferences(userId);
    const includeExternal = this.canUseExternalTracks(settings, opts.includeExternal ?? true);
    const tzOffsetMin = opts.timezoneOffsetMin ?? userPrefs.timezoneOffsetMin;
    const { localHour, timeBucket } = resolveLocalHour(opts.localHour, tzOffsetMin);
    const effectiveWeights = computeEffectiveWeights(settings, userPrefs, {
      explorationWeight: opts.explorationWeight,
    });
    const energyTarget = resolveEnergyTarget(opts.energy);
    const moodKey = opts.mood ? normalizeKey(opts.mood) : '';
    const cacheTtlSec = this.config.recHomeCacheTtlSec;

    this.materializer.ensureMaterialized(userId);

    const expBucket = Math.round(effectiveWeights.explorationWeight * 20);
    const cacheKey = `v2:${includeExternal ? 1 : 0}:${moodKey}:${opts.energy ?? ''}:${timeBucket}:${expBucket}:${settings.recPreset}`;
    const memKey = `${userId}::${cacheKey}`;

    if (!opts.refresh && cacheTtlSec > 0) {
      const memHit = this.memHomeCache.get(memKey);
      if (memHit && memHit.expiresAtMs > Date.now()) {
        return {
          ...memHit.data,
          meta: memHit.data.meta ? { ...memHit.data.meta, cached: true } : undefined,
        };
      }

      const dbRow = this.db
        .prepare('SELECT payload_json, expires_at FROM rec_home_cache WHERE user_id = ? AND cache_key = ?')
        .get(userId, cacheKey) as { payload_json: string; expires_at: string } | undefined;
      if (dbRow && Date.parse(dbRow.expires_at) > Date.now()) {
        try {
          const parsed = JSON.parse(dbRow.payload_json) as HomeRecommendationsResponse;
          const remainingMs = Math.max(1000, Date.parse(dbRow.expires_at) - Date.now());
          this.putMemHomeCache(memKey, parsed, remainingMs);
          return {
            ...parsed,
            meta: parsed.meta ? { ...parsed.meta, cached: true } : undefined,
          };
        } catch {
          // Fall through to recompute.
        }
      }
    }

    const generatedAt = new Date().toISOString();
    const profile = this.materializer.getUserTasteProfile(userId);

    const candidates = generateCandidates(this.db, userId, profile, {
      mood: opts.mood,
      energyTarget,
    });

    const ctx: ScoringContext = {
      userId,
      profile,
      weights: effectiveWeights,
      localHour,
      timeBucket,
      dateSeed: utcDateKey(),
      mood: opts.mood,
      energyTarget,
      preferredMoods: userPrefs.preferredMoods,
      excludeTrackIds: new Set(),
    };

    const { scored } = scoreCandidates(this.db, candidates, ctx);
    const activeFeedback = loadActiveFeedback(this.db, userId);

    const recentlyPlayed = this.loadRecentlyPlayed(userId, 12, activeFeedback);

    const quickPicks = diversifyAndPace(scored, {
      limit: 8,
      diversityStrength: Math.max(0.45, effectiveWeights.diversityStrength),
      maxConsecutiveArtist: 1,
      maxPerArtist: 1,
      maxPerAlbum: 1,
      paceEnergy: false,
    }).map(formatScoredTrack);

    const recFiltered = scored.filter(
      (s) =>
        s.breakdown.feedbackPenalty < 0.8 &&
        s.candidate.userStats.fastSkipCount === 0 &&
        s.candidate.userStats.skipCount <= s.candidate.userStats.completeCount + 1
    );
    const recommendedTracks = diversifyAndPace(
      recFiltered.length > 0 ? recFiltered : scored,
      {
        limit: 20,
        diversityStrength: effectiveWeights.diversityStrength,
        maxConsecutiveArtist: 2,
        maxPerArtist: 3,
        maxPerAlbum: 2,
        paceEnergy: true,
      }
    ).map(formatScoredTrack);

    const topArtists = this.resolveTopArtists(profile, 8, activeFeedback);

    const { madeForYou, becauseYouListenedTo, becauseYouListenedToShelves, shelves } =
      buildMixesAndShelves({
        db: this.db,
        profile,
        scored,
        topArtists,
        settings,
        diversityStrength: effectiveWeights.diversityStrength,
        timeBucket,
        mood: opts.mood,
        generatedAt,
      });

    let discoverOnline: RecommendedExternalTrackDto[] = [];
    if (includeExternal) {
      discoverOnline = await this.getDiscoverOnlineSwr(
        userId,
        topArtists,
        settings,
        Boolean(opts.refresh)
      );
    }

    const response: HomeRecommendationsResponse = {
      quickPicks,
      recentlyPlayed,
      madeForYou,
      recommendedTracks,
      becauseYouListenedTo,
      topArtists,
      discoverOnline,
      shelves,
      becauseYouListenedToShelves,
      meta: {
        generatedAt,
        cached: false,
        profileVersion: profile.version,
        preset: settings.recPreset,
        activeMood: moodKey || null,
        localHour,
        timeBucket,
        candidateCount: candidates.length,
        coldStart: profile.isColdStart,
        externalIncluded: includeExternal && discoverOnline.length > 0,
      },
    };

    if (cacheTtlSec > 0) {
      const ttlMs = cacheTtlSec * 1000;
      const expiresAt = new Date(Date.now() + ttlMs).toISOString();
      this.putMemHomeCache(memKey, response, ttlMs);
      try {
        this.db
          .prepare(`
            INSERT INTO rec_home_cache (user_id, cache_key, payload_json, generated_at, expires_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(user_id, cache_key) DO UPDATE SET
              payload_json = excluded.payload_json,
              generated_at = excluded.generated_at,
              expires_at = excluded.expires_at
          `)
          .run(userId, cacheKey, JSON.stringify(response), generatedAt, expiresAt);
      } catch {
        // Non-fatal cache write failure.
      }
    }

    return response;
  }

  private pruneExpiredRadioSessions(): void {
    const nowMs = Date.now();
    for (const [token, st] of this.radioSessions) {
      if (nowMs - st.updatedAtMs > RADIO_SESSION_TTL_MS) {
        this.radioSessions.delete(token);
      }
    }
    while (this.radioSessions.size >= MAX_RADIO_SESSIONS) {
      const firstKey = this.radioSessions.keys().next().value;
      if (!firstKey) break;
      this.radioSessions.delete(firstKey);
    }
  }

  async getRadio(
    userId: string,
    opts: RadioRequestOptions = {}
  ): Promise<RadioRecommendationsResponse> {
    const limit = Math.max(1, Math.min(opts.limit ?? 25, 100));
    const settings = this.getSettings();
    const userPrefs = this.getPreferences(userId);
    const effectiveWeights = computeEffectiveWeights(settings, userPrefs, {
      explorationWeight: opts.explorationWeight,
    });
    const { localHour, timeBucket } = resolveLocalHour(opts.localHour, userPrefs.timezoneOffsetMin);

    this.materializer.ensureMaterialized(userId);
    const profile = this.materializer.getUserTasteProfile(userId);

    this.pruneExpiredRadioSessions();
    const prevSession = opts.sessionToken ? this.radioSessions.get(opts.sessionToken) : undefined;
    const validSession =
      prevSession && prevSession.userId === userId ? prevSession : undefined;

    // Resolve seed priority: explicit request params > session seed > none.
    let rawTrackId = opts.trackId;
    let rawArtistId = opts.artistId;
    let rawMixId = opts.mixId;
    let rawMood = opts.mood;
    let seedProvider = opts.seedProvider;
    let seedExternalId = opts.seedExternalId;

    const hasExplicitSeed = Boolean(
      rawTrackId || rawArtistId || rawMixId || rawMood || (seedProvider && seedExternalId)
    );
    if (!hasExplicitSeed && validSession) {
      rawTrackId = validSession.seedTrackId;
      rawArtistId = validSession.seedArtistId;
      rawMixId = validSession.seedMixId;
      rawMood = validSession.seedMood;
      seedProvider = validSession.seedProvider;
      seedExternalId = validSession.seedExternalId;
    }

    // Handle ext:<provider>:<externalId> passed in trackId or artistId.
    if (rawTrackId) {
      const extRef = parseExternalEntityId(rawTrackId);
      if (extRef) {
        const linked = this.db
          .prepare(`
            SELECT l.track_id
            FROM external_track_links l
            JOIN tracks t ON t.id = l.track_id AND t.is_available = 1
            WHERE l.provider = ? AND l.external_id = ?
          `)
          .get(extRef.provider, extRef.externalId) as { track_id: string } | undefined;
        if (linked) {
          rawTrackId = linked.track_id;
        } else {
          seedProvider = extRef.provider;
          seedExternalId = extRef.externalId;
          rawTrackId = undefined;
        }
      }
    }

    const excludeTrackIds = new Set<string>(opts.excludeTrackIds ?? []);
    if (validSession) {
      for (const id of validSession.servedIds) excludeTrackIds.add(id);
    }

    let seed: RadioSeedDto = { type: 'none', id: null, title: 'Your Radio' };
    let seedArtistName = '';
    let seedTrackTitle = '';
    const seedArtistIds = new Set<string>();
    let seedAlbumId: string | null = null;
    const seedTags = new Set<string>();
    let seedEnergy: number | null = null;
    let seedBpm: number | null = null;
    const seedCfMap = new Map<string, number>();
    const seedArtistSimMap = new Map<string, number>();
    const extraTrackIds = new Set<string>();

    if (rawTrackId) {
      const trackRow = this.db
        .prepare(`
          SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.genre, t.genres_json, t.mood, t.bpm,
                 f.energy, f.bpm AS feat_bpm
          FROM tracks t
          LEFT JOIN track_audio_features f ON f.track_id = t.id
          WHERE t.id = ? AND t.is_available = 1
        `)
        .get(rawTrackId) as
        | {
            id: string;
            title: string;
            artist_id: string;
            artist_name: string;
            album_id: string;
            genre: string | null;
            genres_json: string | null;
            mood: string | null;
            bpm: number | null;
            energy: number | null;
            feat_bpm: number | null;
          }
        | undefined;

      if (trackRow) {
        seed = {
          type: 'track',
          id: trackRow.id,
          title: `${trackRow.title} Radio`,
          subtitle: trackRow.artist_name,
        };
        seedTrackTitle = trackRow.title;
        seedArtistName = trackRow.artist_name;
        seedAlbumId = trackRow.album_id;
        seedEnergy = trackRow.energy;
        seedBpm = trackRow.feat_bpm ?? trackRow.bpm;
        excludeTrackIds.add(trackRow.id);

        const taRows = this.db
          .prepare('SELECT artist_id FROM track_artists WHERE track_id = ?')
          .all(trackRow.id) as Array<{ artist_id: string }>;
        if (taRows.length > 0) {
          for (const r of taRows) seedArtistIds.add(r.artist_id);
        } else {
          seedArtistIds.add(trackRow.artist_id);
        }

        for (const g of [...parseJsonStringArray(trackRow.genres_json), ...splitCompoundTags(trackRow.genre), ...splitCompoundTags(trackRow.mood)]) {
          seedTags.add(g);
        }
        const ttRows = this.db
          .prepare('SELECT tag FROM track_tags WHERE track_id = ? ORDER BY weight DESC LIMIT 10')
          .all(trackRow.id) as Array<{ tag: string }>;
        for (const r of ttRows) seedTags.add(r.tag);

        const cfRows = this.db
          .prepare('SELECT neighbor_track_id, score FROM item_similarity WHERE track_id = ? ORDER BY score DESC LIMIT 60')
          .all(trackRow.id) as Array<{ neighbor_track_id: string; score: number }>;
        for (const r of cfRows) {
          seedCfMap.set(r.neighbor_track_id, r.score);
          extraTrackIds.add(r.neighbor_track_id);
        }
      }
    } else if (rawArtistId) {
      const artistRow = this.db
        .prepare('SELECT id, name, genre, style, mood FROM artists WHERE id = ?')
        .get(rawArtistId) as
        | { id: string; name: string; genre: string | null; style: string | null; mood: string | null }
        | undefined;
      if (artistRow) {
        seed = {
          type: 'artist',
          id: artistRow.id,
          title: `${artistRow.name} Radio`,
        };
        seedArtistName = artistRow.name;
        seedArtistIds.add(artistRow.id);
        for (const t of [...splitCompoundTags(artistRow.genre), ...splitCompoundTags(artistRow.style), ...splitCompoundTags(artistRow.mood)]) {
          seedTags.add(t);
        }
        const atRows = this.db
          .prepare('SELECT tag FROM artist_tags WHERE artist_id = ? ORDER BY weight DESC LIMIT 10')
          .all(artistRow.id) as Array<{ tag: string }>;
        for (const r of atRows) seedTags.add(r.tag);

        const artistTracks = this.db
          .prepare(`
            SELECT ta.track_id FROM track_artists ta
            JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
            WHERE ta.artist_id = ?
            LIMIT 40
          `)
          .all(artistRow.id) as Array<{ track_id: string }>;
        for (const r of artistTracks) extraTrackIds.add(r.track_id);
      }
    } else if (seedProvider && seedExternalId) {
      const meta = await raceSoftTimeout(
        this.discover.resolveTrackMetadata(seedProvider, seedExternalId),
        EXTERNAL_SOFT_TIMEOUT_MS,
        null
      );
      seedTrackTitle = meta?.title ?? '';
      seedArtistName = meta?.artist ?? '';
      seed = {
        type: 'external',
        id: `ext:${seedProvider}:${seedExternalId}`,
        title: seedTrackTitle ? `${seedTrackTitle} Radio` : 'External Track Radio',
        subtitle: seedArtistName || null,
        provider: seedProvider,
        externalId: seedExternalId,
      };
      if (seedArtistName) {
        const localArt = this.db
          .prepare('SELECT id FROM artists WHERE norm_name = ?')
          .get(normalizeKey(seedArtistName)) as { id: string } | undefined;
        if (localArt) seedArtistIds.add(localArt.id);
      }
    } else if (rawMixId) {
      const mix = await this.getMixDetail(userId, rawMixId, { localHour });
      if (mix) {
        seed = {
          type: 'mix',
          id: mix.id,
          title: `${mix.title} Radio`,
          subtitle: mix.subtitle,
        };
        for (const aid of mix.seedArtistIds ?? []) seedArtistIds.add(aid);
        for (const tag of mix.seedTags ?? []) seedTags.add(tag);
        for (const t of mix.tracks) {
          seedArtistIds.add(t.artistId);
          extraTrackIds.add(t.id);
        }
        seedArtistName = mix.seedArtists[0]?.name ?? mix.tracks[0]?.artistName ?? '';
      }
    } else if (rawMood) {
      const normMood = normalizeKey(rawMood);
      const displayMood = titleCase(normMood.replace(/[_-]+/g, ' '));
      seed = {
        type: 'mood',
        id: normMood,
        title: `${displayMood} Radio`,
      };
      for (const t of expandMoodTokens(rawMood)) seedTags.add(t);
    }

    // Pull similar artists for all seedArtistIds to strengthen radio neighborhood.
    if (seedArtistIds.size > 0) {
      const sArr = [...seedArtistIds];
      const ph = sArr.map(() => '?').join(', ');
      const simArtRows = this.db
        .prepare(`
          SELECT neighbor_artist_id, MAX(score) AS score
          FROM artist_similarity
          WHERE artist_id IN (${ph})
          GROUP BY neighbor_artist_id
          ORDER BY score DESC
          LIMIT 30
        `)
        .all(...sArr) as Array<{ neighbor_artist_id: string; score: number }>;
      for (const r of simArtRows) {
        seedArtistSimMap.set(r.neighbor_artist_id, r.score);
      }
    }

    const energyTarget = resolveEnergyTarget(undefined, opts.energyTarget) ?? seedEnergy;
    const candidates = generateCandidates(this.db, userId, profile, {
      mood: rawMood,
      energyTarget,
      extraTrackIds,
      seedArtistIds,
      extraTags: seedTags,
    });

    const ctx: ScoringContext = {
      userId,
      profile,
      weights: effectiveWeights,
      localHour,
      timeBucket,
      dateSeed: `${utcDateKey()}:${opts.sessionToken ?? 'r0'}`,
      mood: rawMood,
      energyTarget,
      preferredMoods: userPrefs.preferredMoods,
      excludeTrackIds,
      seedBoost:
        seed.type !== 'none'
          ? {
              seedTrackId: seed.type === 'track' ? seed.id ?? undefined : undefined,
              seedArtistIds: seedArtistIds.size > 0 ? seedArtistIds : undefined,
              seedAlbumId,
              seedTags: seedTags.size > 0 ? seedTags : undefined,
              seedEnergy,
              seedBpm,
              seedTitle: seedTrackTitle || undefined,
              seedArtistName: seedArtistName || undefined,
              seedCfMap: seedCfMap.size > 0 ? seedCfMap : undefined,
              seedArtistSimMap: seedArtistSimMap.size > 0 ? seedArtistSimMap : undefined,
            }
          : undefined,
    };

    const { scored } = scoreCandidates(this.db, candidates, ctx);

    const canExternal = this.canUseExternalTracks(settings, opts.includeExternal ?? true);
    const extRatio = Math.max(
      0,
      Math.min(0.5, userPrefs.externalRatio ?? settings.recExternalSlotRatio)
    );
    const externalTarget = canExternal ? Math.min(10, Math.floor(limit * extRatio)) : 0;
    const localTarget = Math.max(1, limit - externalTarget);

    const localSelected = diversifyAndPace(scored, {
      limit: localTarget,
      diversityStrength: Math.max(0.4, effectiveWeights.diversityStrength),
      maxConsecutiveArtist: 2,
      maxPerArtist: Math.max(2, Math.ceil(localTarget * 0.25)),
      maxPerAlbum: Math.max(2, Math.ceil(localTarget * 0.25)),
      paceEnergy: true,
    }).map(formatScoredTrack);

    let externalTracks: RecommendedExternalTrackDto[] = [];
    if (canExternal && externalTarget > 0) {
      try {
        const fetchExt = async (): Promise<ExternalTrackDto[]> => {
          if (seedArtistName) {
            const rel = await this.discover.related(
              seedArtistName,
              seedTrackTitle,
              Math.max(10, externalTarget + 6)
            );
            return rel.tracks;
          }
          const topAr = profile.topArtists[0]?.label;
          if (topAr) {
            const rel = await this.discover.related(topAr, '', Math.max(10, externalTarget + 6));
            if (rel.tracks.length > 0) return rel.tracks;
          }
          const tr = await this.discover.trending(Math.max(10, externalTarget + 6));
          return tr.tracks;
        };

        const rawExt = await raceSoftTimeout(fetchExt(), EXTERNAL_SOFT_TIMEOUT_MS, []);
        const filtered = this.filterExternalTracksByFlac(rawExt, settings);
        const seenExt = new Set<string>(excludeTrackIds);
        for (const et of filtered) {
          if (externalTracks.length >= limit - localSelected.length && externalTracks.length >= externalTarget) {
            break;
          }
          const unifiedId = `ext:${et.provider}:${et.externalId}`;
          if (seenExt.has(unifiedId)) continue;
          seenExt.add(unifiedId);
          externalTracks.push({
            ...formatExternalAsUnifiedTrack(et),
            reason: seedArtistName ? `Online radio match for ${seedArtistName}` : 'Online discovery pick',
            reasonCode: seedArtistName ? 'external_related' : 'external_trending',
            reasonMeta: seedArtistName ? { seedArtistName } : undefined,
          });
        }
      } catch {
        externalTracks = [];
      }
    }

    // If external returned fewer than planned, backfill remaining slots with additional local tracks.
    let finalLocal = localSelected;
    if (finalLocal.length + externalTracks.length < limit && scored.length > finalLocal.length) {
      finalLocal = diversifyAndPace(scored, {
        limit: limit - externalTracks.length,
        diversityStrength: Math.max(0.4, effectiveWeights.diversityStrength),
        maxConsecutiveArtist: 2,
        maxPerArtist: Math.max(2, Math.ceil(limit * 0.28)),
        paceEnergy: true,
      }).map(formatScoredTrack);
    }

    // Smoothly interleave external tracks rather than dumping all at the tail.
    const combined: Array<RecommendedTrackDto | RecommendedExternalTrackDto> = [];
    if (externalTracks.length === 0) {
      combined.push(...finalLocal.slice(0, limit));
    } else if (finalLocal.length === 0) {
      combined.push(...externalTracks.slice(0, limit));
    } else {
      const stride = Math.max(3, Math.floor(limit / externalTracks.length));
      let li = 0;
      let ei = 0;
      let slot = 0;
      while (combined.length < limit && (li < finalLocal.length || ei < externalTracks.length)) {
        const shouldInsertExt =
          ei < externalTracks.length && (li >= finalLocal.length || (slot >= 3 && (slot + 1) % stride === 0));
        if (shouldInsertExt) {
          combined.push(externalTracks[ei++]!);
        } else if (li < finalLocal.length) {
          combined.push(finalLocal[li++]!);
        }
        slot++;
      }
    }

    // Persist/update sessionToken for seamless endless autoplay continuation.
    const sessionToken = validSession?.token ?? generateId();
    const servedSet = new Set<string>(validSession?.servedIds ?? []);
    for (const id of excludeTrackIds) servedSet.add(id);
    for (const t of combined) servedSet.add(t.id);
    const servedIds = [...servedSet].slice(-500);

    this.radioSessions.set(sessionToken, {
      token: sessionToken,
      userId,
      seed,
      seedTrackId: rawTrackId,
      seedArtistId: rawArtistId,
      seedMixId: rawMixId,
      seedMood: rawMood,
      seedProvider,
      seedExternalId,
      servedIds,
      updatedAtMs: Date.now(),
    });

    const localCount = combined.filter((t) => !('isExternal' in t && t.isExternal)).length;
    const externalCount = combined.length - localCount;

    return {
      seed,
      tracks: combined,
      sessionToken,
      hasMore: scored.length > localCount,
      meta: {
        generatedAt: new Date().toISOString(),
        seedType: seed.type,
        mood: rawMood ? normalizeKey(rawMood) : null,
        energyTarget: energyTarget ?? null,
        localCount,
        externalCount,
        excludedCount: excludeTrackIds.size,
      },
    };
  }

  async getSimilarArtists(
    artistId: string,
    opts?: { limit?: number; includeExternal?: boolean }
  ): Promise<SimilarArtistsResponse> {
    const limit = Math.max(1, Math.min(opts?.limit ?? 12, 30));
    const settings = this.getSettings();
    const includeExternal = (opts?.includeExternal ?? true) && settings.discoverEnabled;

    const artist = this.db
      .prepare('SELECT id, name FROM artists WHERE id = ?')
      .get(artistId) as { id: string; name: string } | undefined;
    if (!artist) {
      return { local: [], external: [] };
    }

    this.materializer.ensureMaterialized();

    // Read materialized artist_similarity rows first.
    const simRows = this.db
      .prepare(`
        SELECT neighbor_artist_id, score, collab_score, cf_score, tag_score, external_score
        FROM artist_similarity
        WHERE artist_id = ?
        ORDER BY score DESC
        LIMIT ?
      `)
      .all(artistId, limit) as Array<{
      neighbor_artist_id: string;
      score: number;
      collab_score: number;
      cf_score: number;
      tag_score: number;
      external_score: number;
    }>;

    let rankedLocal = simRows;

    // Fallback live collab query if artist_similarity wasn't populated yet for a newly added artist.
    if (rankedLocal.length === 0) {
      const collabFallback = this.db
        .prepare(`
          SELECT ta2.artist_id AS neighbor_artist_id, COUNT(DISTINCT ta2.track_id) AS shared
          FROM track_artists ta1
          JOIN track_artists ta2 ON ta2.track_id = ta1.track_id AND ta2.artist_id != ta1.artist_id
          JOIN tracks t ON t.id = ta2.track_id AND t.is_available = 1
          WHERE ta1.artist_id = ?
          GROUP BY ta2.artist_id
          ORDER BY shared DESC
          LIMIT ?
        `)
        .all(artistId, limit) as Array<{ neighbor_artist_id: string; shared: number }>;
      rankedLocal = collabFallback.map((r) => ({
        neighbor_artist_id: r.neighbor_artist_id,
        score: Math.min(1, r.shared * 0.35),
        collab_score: Math.min(1, r.shared * 0.35),
        cf_score: 0,
        tag_score: 0,
        external_score: 0,
      }));
    }

    const localIds = rankedLocal.map((r) => r.neighbor_artist_id);
    const summaries = loadArtistSummaries(this.db, localIds);

    // Fetch shared tracks count & shared tags for richer explainability.
    const sharedTracksMap = new Map<string, number>();
    const sharedTagsMap = new Map<string, string[]>();
    if (localIds.length > 0) {
      const ph = localIds.map(() => '?').join(', ');
      const shRows = this.db
        .prepare(`
          SELECT ta2.artist_id, COUNT(DISTINCT ta1.track_id) AS cnt
          FROM track_artists ta1
          JOIN track_artists ta2 ON ta2.track_id = ta1.track_id
          WHERE ta1.artist_id = ? AND ta2.artist_id IN (${ph})
          GROUP BY ta2.artist_id
        `)
        .all(artistId, ...localIds) as Array<{ artist_id: string; cnt: number }>;
      for (const r of shRows) sharedTracksMap.set(r.artist_id, r.cnt);

      const tagRows = this.db
        .prepare(`
          SELECT a2.artist_id, a2.tag
          FROM artist_tags a1
          JOIN artist_tags a2 ON a2.tag = a1.tag AND a2.artist_id IN (${ph})
          WHERE a1.artist_id = ?
          GROUP BY a2.artist_id, a2.tag
          ORDER BY MAX(a2.weight) DESC
        `)
        .all(...localIds, artistId) as Array<{ artist_id: string; tag: string }>;
      for (const r of tagRows) {
        let arr = sharedTagsMap.get(r.artist_id);
        if (!arr) {
          arr = [];
          sharedTagsMap.set(r.artist_id, arr);
        }
        if (arr.length < 4) arr.push(r.tag);
      }
    }

    const local: SimilarLocalArtistDto[] = [];
    for (const r of rankedLocal) {
      const summary = summaries.get(r.neighbor_artist_id);
      if (!summary) continue;
      const sharedTracks = sharedTracksMap.get(r.neighbor_artist_id) ?? 0;
      const sharedTags = sharedTagsMap.get(r.neighbor_artist_id) ?? [];

      let reason = `Similar to ${artist.name}`;
      let reasonCode: 'similar_artist' | 'collaborative_filtering' | 'shared_tags' = 'similar_artist';
      if (r.collab_score >= r.cf_score && r.collab_score >= r.tag_score && sharedTracks > 0) {
        reason = `Collaborated on ${sharedTracks} track${sharedTracks === 1 ? '' : 's'}`;
        reasonCode = 'similar_artist';
      } else if (r.cf_score >= r.tag_score && r.cf_score >= r.external_score && r.cf_score > 0.1) {
        reason = 'Frequently played by the same listeners';
        reasonCode = 'collaborative_filtering';
      } else if (sharedTags.length > 0 && r.tag_score >= r.external_score) {
        reason = `Shared style: ${sharedTags.slice(0, 2).map(titleCase).join(', ')}`;
        reasonCode = 'shared_tags';
      }

      local.push({
        ...summary,
        similarityScore: Number(r.score.toFixed(4)),
        reason,
        reasonCode,
        reasonMeta: { seedArtistId: artist.id, seedArtistName: artist.name, similarity: r.score },
        sharedTracks,
        sharedTags,
      });
    }

    // External similar artists: merge persisted artist_relations + live discover.related.
    const external: SimilarExternalArtistDto[] = [];
    if (includeExternal) {
      const seenNorm = new Set<string>([normalizeKey(artist.name)]);
      try {
        const rel = await raceSoftTimeout(
          this.discover.related(artist.name, '', limit),
          EXTERNAL_SOFT_TIMEOUT_MS,
          { tracks: [], artists: [] as ExternalArtistDto[] }
        );
        for (const ea of rel.artists) {
          if (external.length >= limit) break;
          const norm = normalizeKey(ea.name);
          if (seenNorm.has(norm)) continue;
          seenNorm.add(norm);
          external.push({
            ...ea,
            reason: `Related to ${artist.name} on ${titleCase(ea.provider)}`,
            source: ea.provider,
          });
        }
      } catch {
        // Ignore upstream errors gracefully.
      }

      // Supplement with cached non-local artist_relations if still below limit.
      if (external.length < limit) {
        const relRows = this.db
          .prepare(`
            SELECT related_name, related_norm_name, source, MAX(weight) AS weight
            FROM artist_relations
            WHERE artist_id = ? AND related_local_artist_id IS NULL
            GROUP BY related_norm_name
            ORDER BY weight DESC
            LIMIT ?
          `)
          .all(artistId, limit) as Array<{
          related_name: string;
          related_norm_name: string;
          source: string;
          weight: number;
        }>;
        for (const rr of relRows) {
          if (external.length >= limit) break;
          if (seenNorm.has(rr.related_norm_name)) continue;
          seenNorm.add(rr.related_norm_name);
          external.push({
            externalId: sanitizeExternalRelationId(rr.source, rr.related_norm_name),
            provider: 'deezer',
            name: rr.related_name,
            imageUrl: null,
            genre: null,
            inLibrary: false,
            localArtistId: null,
            similarityScore: Number(rr.weight.toFixed(4)),
            reason: `Related via ${rr.source}`,
            source: rr.source,
          });
        }
      }
    }

    return {
      local,
      external,
      meta: {
        artistId: artist.id,
        artistName: artist.name,
        generatedAt: new Date().toISOString(),
        externalIncluded: includeExternal && external.length > 0,
      },
    };
  }

  async getMixDetail(
    userId: string,
    mixId: string,
    opts?: { refresh?: boolean; localHour?: number }
  ): Promise<MixDetailResponse | null> {
    const home = await this.getHome(userId, {
      includeExternal: false,
      refresh: opts?.refresh,
      localHour: opts?.localHour,
    });
    const mix = home.madeForYou.find((m) => m.id === mixId);
    if (!mix) return null;

    const artistIds = mix.seedArtistIds?.length
      ? mix.seedArtistIds
      : [...new Set(mix.tracks.map((t) => t.artistId))].slice(0, 6);
    const seedArtistsMap = loadArtistSummaries(this.db, artistIds);
    const seedArtists = artistIds
      .map((id) => seedArtistsMap.get(id))
      .filter((a): a is ArtistSummaryDto => Boolean(a));

    return {
      ...mix,
      generatedAt: mix.generatedAt ?? home.meta?.generatedAt ?? new Date().toISOString(),
      canSaveAsPlaylist: mix.tracks.length > 0,
      seedArtists,
    };
  }

  async saveMixAsPlaylist(
    userId: string,
    mixId: string,
    opts?: { name?: string; description?: string; localHour?: number }
  ): Promise<SaveMixResponse | null> {
    const detail = await this.getMixDetail(userId, mixId, { localHour: opts?.localHour });
    if (!detail) return null;

    const playlistId = generateId();
    const nowIso = new Date().toISOString();
    const name = (opts?.name?.trim() || detail.title).slice(0, 100);
    const description = (opts?.description?.trim() ?? detail.description ?? detail.subtitle).slice(0, 500);
    const uniqueTrackIds = [...new Set(detail.tracks.map((t) => t.id))];
    const firstCover = detail.tracks.find((t) => t.coverHash)?.coverHash ?? null;

    const tx = this.db.transaction(() => {
      this.db
        .prepare(`
          INSERT INTO playlists (id, user_id, name, description, cover_hash, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(playlistId, userId, name, description, firstCover, nowIso, nowIso);

      const insTrack = this.db.prepare(`
        INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at)
        VALUES (?, ?, ?, ?)
      `);
      for (let i = 0; i < uniqueTrackIds.length; i++) {
        insTrack.run(playlistId, uniqueTrackIds[i], i, nowIso);
      }
    });
    tx();

    this.onUserActivity(userId, { kind: 'playlist' });

    return {
      playlistId,
      name,
      description,
      trackCount: uniqueTrackIds.length,
      mixId,
      createdAt: nowIso,
    };
  }

  listFeedback(userId: string, targetType?: FeedbackTargetType): UserFeedbackItem[] {
    const nowIso = new Date().toISOString();
    const rows = targetType
      ? (this.db
          .prepare(`
            SELECT target_type, target_id, feedback, reason, created_at, expires_at
            FROM user_feedback
            WHERE user_id = ? AND target_type = ? AND (expires_at IS NULL OR expires_at > ?)
            ORDER BY created_at DESC
          `)
          .all(userId, targetType, nowIso) as Array<{
          target_type: FeedbackTargetType;
          target_id: string;
          feedback: FeedbackAction;
          reason: string | null;
          created_at: string;
          expires_at: string | null;
        }>)
      : (this.db
          .prepare(`
            SELECT target_type, target_id, feedback, reason, created_at, expires_at
            FROM user_feedback
            WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)
            ORDER BY created_at DESC
          `)
          .all(userId, nowIso) as Array<{
          target_type: FeedbackTargetType;
          target_id: string;
          feedback: FeedbackAction;
          reason: string | null;
          created_at: string;
          expires_at: string | null;
        }>);

    const trackIds = rows.filter((r) => r.target_type === 'track').map((r) => r.target_id);
    const artistIds = rows.filter((r) => r.target_type === 'artist').map((r) => r.target_id);

    const trackLabels = new Map<string, string>();
    if (trackIds.length > 0) {
      const ph = trackIds.map(() => '?').join(', ');
      const tRows = this.db
        .prepare(`SELECT id, title, artist_name FROM tracks WHERE id IN (${ph})`)
        .all(...trackIds) as Array<{ id: string; title: string; artist_name: string }>;
      for (const t of tRows) trackLabels.set(t.id, `${t.title} — ${t.artist_name}`);
    }

    const artistLabels = new Map<string, string>();
    if (artistIds.length > 0) {
      const ph = artistIds.map(() => '?').join(', ');
      const aRows = this.db
        .prepare(`SELECT id, name FROM artists WHERE id IN (${ph})`)
        .all(...artistIds) as Array<{ id: string; name: string }>;
      for (const a of aRows) artistLabels.set(a.id, a.name);
    }

    return rows.map((r) => ({
      targetType: r.target_type,
      targetId: r.target_id,
      targetLabel:
        r.target_type === 'track'
          ? trackLabels.get(r.target_id) ?? null
          : r.target_type === 'artist'
            ? artistLabels.get(r.target_id) ?? null
            : titleCase(r.target_id),
      feedback: r.feedback,
      reason: r.reason,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
    }));
  }

  upsertFeedback(
    userId: string,
    input: UserFeedbackInput & { expiresAt?: string | null }
  ): UserFeedbackItem {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const normalizedTargetId =
      input.targetType === 'genre' ? normalizeKey(input.targetId) : input.targetId.trim();

    let expiresAt: string | null = null;
    if (input.expiresAt) {
      const parsed = Date.parse(input.expiresAt);
      if (Number.isFinite(parsed)) expiresAt = new Date(parsed).toISOString();
    } else if (
      typeof input.expiresInDays === 'number' &&
      Number.isFinite(input.expiresInDays) &&
      input.expiresInDays > 0
    ) {
      expiresAt = new Date(nowMs + input.expiresInDays * DAY_MS).toISOString();
    }

    const reason = input.reason?.trim() || null;

    this.db
      .prepare(`
        INSERT INTO user_feedback (user_id, target_type, target_id, feedback, reason, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, target_type, target_id) DO UPDATE SET
          feedback = excluded.feedback,
          reason = excluded.reason,
          created_at = excluded.created_at,
          expires_at = excluded.expires_at
      `)
      .run(userId, input.targetType, normalizedTargetId, input.feedback, reason, nowIso, expiresAt);

    this.onUserActivity(userId, { kind: 'feedback' });

    let targetLabel: string | null = null;
    if (input.targetType === 'track') {
      const t = this.db
        .prepare('SELECT title, artist_name FROM tracks WHERE id = ?')
        .get(normalizedTargetId) as { title: string; artist_name: string } | undefined;
      targetLabel = t ? `${t.title} — ${t.artist_name}` : null;
    } else if (input.targetType === 'artist') {
      const a = this.db
        .prepare('SELECT name FROM artists WHERE id = ?')
        .get(normalizedTargetId) as { name: string } | undefined;
      targetLabel = a?.name ?? null;
    } else {
      targetLabel = titleCase(normalizedTargetId);
    }

    return {
      targetType: input.targetType,
      targetId: normalizedTargetId,
      targetLabel,
      feedback: input.feedback,
      reason,
      createdAt: nowIso,
      expiresAt,
    };
  }

  deleteFeedback(userId: string, targetType: FeedbackTargetType, targetId: string): boolean {
    const normalizedTargetId =
      targetType === 'genre' ? normalizeKey(targetId) : targetId.trim();
    const info = this.db
      .prepare('DELETE FROM user_feedback WHERE user_id = ? AND target_type = ? AND target_id = ?')
      .run(userId, targetType, normalizedTargetId);
    if (info.changes > 0) {
      this.onUserActivity(userId, { kind: 'feedback' });
    }
    return info.changes > 0;
  }

  getPreferences(userId: string): UserRecPreferences {
    const settings = this.getSettings();
    const row = this.db
      .prepare(`
        SELECT user_id, exploration_weight, diversity_strength, external_ratio,
               timezone_offset_min, preferred_moods_json, updated_at
        FROM user_rec_preferences
        WHERE user_id = ?
      `)
      .get(userId) as
      | {
          user_id: string;
          exploration_weight: number;
          diversity_strength: number;
          external_ratio: number;
          timezone_offset_min: number;
          preferred_moods_json: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return {
        userId,
        explorationWeight: settings.recExplorationWeight,
        diversityStrength: settings.recDiversityStrength,
        externalRatio: settings.recExternalSlotRatio,
        timezoneOffsetMin: 0,
        preferredMoods: [],
        updatedAt: new Date(0).toISOString(),
      };
    }

    return {
      userId: row.user_id,
      explorationWeight: Math.max(0, Math.min(1, row.exploration_weight)),
      diversityStrength: Math.max(0, Math.min(1, row.diversity_strength)),
      externalRatio: Math.max(0, Math.min(0.5, row.external_ratio)),
      timezoneOffsetMin: Math.max(-840, Math.min(840, Math.trunc(row.timezone_offset_min))),
      preferredMoods: parseJsonStringArray(row.preferred_moods_json),
      updatedAt: row.updated_at,
    };
  }

  updatePreferences(userId: string, patch: UserRecPreferencesPatch): UserRecPreferences {
    const current = this.getPreferences(userId);
    const nowIso = new Date().toISOString();

    const explorationWeight =
      patch.explorationWeight !== undefined
        ? Math.max(0, Math.min(1, patch.explorationWeight))
        : current.explorationWeight;
    const diversityStrength =
      patch.diversityStrength !== undefined
        ? Math.max(0, Math.min(1, patch.diversityStrength))
        : current.diversityStrength;
    const externalRatio =
      patch.externalRatio !== undefined
        ? Math.max(0, Math.min(0.5, patch.externalRatio))
        : current.externalRatio;
    const timezoneOffsetMin =
      patch.timezoneOffsetMin !== undefined
        ? Math.max(-840, Math.min(840, Math.trunc(patch.timezoneOffsetMin)))
        : current.timezoneOffsetMin;
    const preferredMoods =
      patch.preferredMoods !== undefined
        ? [...new Set(patch.preferredMoods.map((m) => normalizeKey(m)).filter(Boolean))].slice(0, 12)
        : current.preferredMoods;

    this.db
      .prepare(`
        INSERT INTO user_rec_preferences (
          user_id, exploration_weight, diversity_strength, external_ratio,
          timezone_offset_min, preferred_moods_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          exploration_weight = excluded.exploration_weight,
          diversity_strength = excluded.diversity_strength,
          external_ratio = excluded.external_ratio,
          timezone_offset_min = excluded.timezone_offset_min,
          preferred_moods_json = excluded.preferred_moods_json,
          updated_at = excluded.updated_at
      `)
      .run(
        userId,
        explorationWeight,
        diversityStrength,
        externalRatio,
        timezoneOffsetMin,
        JSON.stringify(preferredMoods),
        nowIso
      );

    this.onUserActivity(userId, { kind: 'preferences' });

    return {
      userId,
      explorationWeight,
      diversityStrength,
      externalRatio,
      timezoneOffsetMin,
      preferredMoods,
      updatedAt: nowIso,
    };
  }

  getTasteProfile(userId: string): UserTasteProfile {
    return this.materializer.getUserTasteProfile(userId);
  }

  recordUserEvents(userId: string, events: RecUserEventInput[]): { accepted: number } {
    if (!Array.isArray(events) || events.length === 0) return { accepted: 0 };
    let accepted = 0;

    for (const ev of events.slice(0, 50)) {
      accepted++;
      if (ev.eventType === 'dismiss' && ev.trackId) {
        this.upsertFeedback(userId, {
          targetType: 'track',
          targetId: ev.trackId,
          feedback: 'less_like_this',
          reason: `dismissed:${ev.surface}`,
          expiresInDays: 14,
        });
      } else if (ev.eventType === 'fast_skip' && ev.trackId) {
        this.onUserActivity(userId, {
          kind: 'play',
          trackId: ev.trackId,
          listenedSec: 2,
          skipped: true,
          isFastSkip: true,
        });
      }
    }

    return { accepted };
  }

  onUserActivity(userId: string, event: UserActivityEvent): void {
    this.evictUserMemCache(userId);
    this.materializer.recordUserActivity(userId, event);
  }

  // --- Admin Overview, Analytics, Inspector & Job Control ---

  async getAdminOverview(): Promise<RecAdminOverview> {
    const settings = this.getSettings();
    const nowIso = new Date().toISOString();

    const covRow = this.db
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM tracks WHERE is_available = 1) AS total_tracks,
          (SELECT COUNT(*) FROM tracks WHERE is_available = 1 AND genre IS NOT NULL AND TRIM(genre) != '') AS with_genre,
          (SELECT COUNT(*) FROM tracks WHERE is_available = 1 AND genres_json IS NOT NULL AND TRIM(genres_json) NOT IN ('', '[]')) AS with_multi_genre,
          (SELECT COUNT(*) FROM tracks WHERE is_available = 1 AND year IS NOT NULL) AS with_year,
          (SELECT COUNT(*) FROM tracks WHERE is_available = 1 AND (bpm IS NOT NULL OR EXISTS (SELECT 1 FROM track_audio_features f WHERE f.track_id = tracks.id AND f.bpm IS NOT NULL))) AS with_bpm,
          (SELECT COUNT(*) FROM track_audio_features f JOIN tracks t ON t.id = f.track_id AND t.is_available = 1) AS with_audio,
          (SELECT COUNT(DISTINCT tt.track_id) FROM track_tags tt JOIN tracks t ON t.id = tt.track_id AND t.is_available = 1) AS with_tags,
          (SELECT COUNT(*) FROM tracks WHERE is_available = 1 AND mb_recording_id IS NOT NULL AND TRIM(mb_recording_id) != '') AS with_mbid,
          (SELECT COUNT(DISTINCT ta.artist_id) FROM track_artists ta JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1) AS total_artists,
          (SELECT COUNT(DISTINCT artist_id) FROM artist_tags) AS artists_with_tags,
          (SELECT COUNT(DISTINCT artist_id) FROM artist_relations) AS artists_with_relations,
          (SELECT COUNT(DISTINCT artist_id) FROM artist_relations WHERE related_local_artist_id IS NOT NULL) AS artists_with_local_relations
      `)
      .get() as {
      total_tracks: number;
      with_genre: number;
      with_multi_genre: number;
      with_year: number;
      with_bpm: number;
      with_audio: number;
      with_tags: number;
      with_mbid: number;
      total_artists: number;
      artists_with_tags: number;
      artists_with_relations: number;
      artists_with_local_relations: number;
    };

    const graphRow = this.db
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM item_similarity) AS item_edges,
          (SELECT COUNT(*) FROM artist_similarity) AS artist_edges,
          (SELECT COUNT(*) FROM track_stats_global) AS track_stats,
          (SELECT COUNT(*) FROM user_track_stats) AS user_track_stats,
          (SELECT COUNT(*) FROM user_taste_profiles) AS user_profiles,
          (SELECT COUNT(*) FROM user_taste_profiles WHERE dirty = 1) AS dirty_profiles,
          (SELECT COUNT(*) FROM user_feedback WHERE expires_at IS NULL OR expires_at > ?) AS active_feedback,
          (SELECT COUNT(*) FROM rec_home_cache WHERE expires_at > ?) AS cached_homes
      `)
      .get(nowIso, nowIso) as {
      item_edges: number;
      artist_edges: number;
      track_stats: number;
      user_track_stats: number;
      user_profiles: number;
      dirty_profiles: number;
      active_feedback: number;
      cached_homes: number;
    };

    const jobRows = this.db
      .prepare('SELECT * FROM rec_jobs ORDER BY created_at DESC LIMIT 20')
      .all() as RecJobRow[];
    const recentJobs = jobRows.map(formatRecJobRow);
    const activeJobs = recentJobs.filter((j) => j.status === 'queued' || j.status === 'running');

    const lastCompleted = (kind: RecJobKind): string | null => {
      const row = this.db
        .prepare(`
          SELECT finished_at FROM rec_jobs
          WHERE kind = ? AND status = 'completed'
          ORDER BY finished_at DESC LIMIT 1
        `)
        .get(kind) as { finished_at: string | null } | undefined;
      return row?.finished_at ?? null;
    };

    const ffmpegAvailable = this.audioAnalyzer
      ? await this.audioAnalyzer.isFfmpegAvailable().catch(() => false)
      : false;

    return {
      coverage: {
        totalAvailableTracks: covRow.total_tracks,
        tracksWithGenre: covRow.with_genre,
        tracksWithMultiGenre: covRow.with_multi_genre,
        tracksWithYear: covRow.with_year,
        tracksWithBpm: covRow.with_bpm,
        tracksWithAudioFeatures: covRow.with_audio,
        tracksWithTags: covRow.with_tags,
        tracksWithMbid: covRow.with_mbid,
        totalActiveArtists: covRow.total_artists,
        artistsWithTags: covRow.artists_with_tags,
        artistsWithRelations: covRow.artists_with_relations,
        artistsWithLocalRelations: covRow.artists_with_local_relations,
      },
      graph: {
        itemSimilarityEdges: graphRow.item_edges,
        artistSimilarityEdges: graphRow.artist_edges,
        trackStatsRows: graphRow.track_stats,
        userTrackStatsRows: graphRow.user_track_stats,
        userProfilesCount: graphRow.user_profiles,
        dirtyProfilesCount: graphRow.dirty_profiles,
        activeFeedbackCount: graphRow.active_feedback,
        cachedHomesCount: graphRow.cached_homes,
      },
      enrichment: {
        externalMetadataEnabled: settings.externalMetadataEnabled,
        listenBrainzEnabled: settings.listenBrainzEnabled,
        lastfmEnabled: settings.lastfmEnabled,
        lastfmConfigured: Boolean(this.config.lastfmApiKey),
        audioAnalysisEnabled: settings.audioAnalysisEnabled,
        ffmpegAvailable,
        rebuildIntervalMinutes: this.config.recRebuildIntervalMinutes,
        homeCacheTtlSec: this.config.recHomeCacheTtlSec,
      },
      activeJobs,
      recentJobs,
      lastIndexRebuildAt: lastCompleted('rebuild_index'),
      lastEnrichmentAt: lastCompleted('enrich_metadata'),
      lastAudioAnalysisAt: lastCompleted('audio_analysis'),
    };
  }

  getQualityAnalytics(days = 30): RecQualityAnalytics {
    const safeDays = Math.max(1, Math.min(365, Math.trunc(days)));
    const now = new Date();
    const startMs = now.getTime() - (safeDays - 1) * DAY_MS;
    const startDate = new Date(
      Date.UTC(
        new Date(startMs).getUTCFullYear(),
        new Date(startMs).getUTCMonth(),
        new Date(startMs).getUTCDate()
      )
    );
    const sinceIso = startDate.toISOString();

    const tot = this.db
      .prepare(`
        SELECT
          COUNT(*) AS plays,
          SUM(CASE WHEN COALESCE(completed, 0) = 1 THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN COALESCE(skipped, 0) = 1 THEN 1 ELSE 0 END) AS skipped,
          SUM(CASE WHEN COALESCE(is_fast_skip, 0) = 1 THEN 1 ELSE 0 END) AS fast_skipped,
          COUNT(DISTINCT user_id) AS active_users,
          COUNT(DISTINCT track_id) AS unique_tracks
        FROM play_events
        WHERE played_at >= ?
      `)
      .get(sinceIso) as {
      plays: number;
      completed: number | null;
      skipped: number | null;
      fast_skipped: number | null;
      active_users: number;
      unique_tracks: number;
    };

    const extPlays = (
      this.db
        .prepare('SELECT COUNT(*) AS cnt FROM external_play_events WHERE played_at >= ?')
        .get(sinceIso) as { cnt: number }
    ).cnt;

    const totalAvail = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM tracks WHERE is_available = 1').get() as {
        cnt: number;
      }
    ).cnt;

    const plays = tot.plays || 0;
    const completed = tot.completed ?? 0;
    const skipped = tot.skipped ?? 0;
    const fastSkipped = tot.fast_skipped ?? 0;

    const surfaceRows = this.db
      .prepare(`
        SELECT
          COALESCE(NULLIF(TRIM(source_context), ''), 'unknown') AS surface,
          COUNT(*) AS plays,
          SUM(CASE WHEN COALESCE(completed, 0) = 1 THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN COALESCE(skipped, 0) = 1 THEN 1 ELSE 0 END) AS skipped,
          SUM(CASE WHEN COALESCE(is_fast_skip, 0) = 1 THEN 1 ELSE 0 END) AS fast_skipped,
          AVG(COALESCE(duration_played_sec, listened_sec)) AS avg_sec
        FROM play_events
        WHERE played_at >= ?
        GROUP BY surface
        ORDER BY plays DESC
        LIMIT 25
      `)
      .all(sinceIso) as Array<{
      surface: string;
      plays: number;
      completed: number;
      skipped: number;
      fast_skipped: number;
      avg_sec: number | null;
    }>;

    const dailyRaw = this.db
      .prepare(`
        SELECT
          substr(played_at, 1, 10) AS date,
          COUNT(*) AS plays,
          SUM(CASE WHEN COALESCE(completed, 0) = 1 THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN COALESCE(skipped, 0) = 1 OR COALESCE(is_fast_skip, 0) = 1 THEN 1 ELSE 0 END) AS skipped
        FROM play_events
        WHERE played_at >= ?
        GROUP BY substr(played_at, 1, 10)
        ORDER BY date ASC
      `)
      .all(sinceIso) as Array<{ date: string; plays: number; completed: number; skipped: number }>;

    const dailyMap = new Map(dailyRaw.map((d) => [d.date, d]));
    const dailyQuality: RecQualityAnalytics['dailyQuality'] = [];
    for (let i = 0; i < safeDays; i++) {
      const d = new Date(startDate.getTime() + i * DAY_MS);
      const key = d.toISOString().slice(0, 10);
      const hit = dailyMap.get(key);
      const dp = hit?.plays ?? 0;
      dailyQuality.push({
        date: key,
        plays: dp,
        completionRate: dp > 0 ? Number(((hit?.completed ?? 0) / dp).toFixed(4)) : 0,
        skipRate: dp > 0 ? Number(((hit?.skipped ?? 0) / dp).toFixed(4)) : 0,
      });
    }

    const nowIso = now.toISOString();
    const feedbackBreakdown = this.db
      .prepare(`
        SELECT target_type AS targetType, feedback, COUNT(*) AS count
        FROM user_feedback
        WHERE expires_at IS NULL OR expires_at > ?
        GROUP BY target_type, feedback
        ORDER BY count DESC
      `)
      .all(nowIso) as Array<{
      targetType: FeedbackTargetType;
      feedback: FeedbackAction;
      count: number;
    }>;

    const topEnrichedTags = this.db
      .prepare(`
        SELECT tag,
               COUNT(DISTINCT track_id) AS trackCount,
               (SELECT COUNT(DISTINCT artist_id) FROM artist_tags at WHERE at.tag = tt.tag) AS artistCount
        FROM track_tags tt
        GROUP BY tag
        ORDER BY trackCount DESC
        LIMIT 20
      `)
      .all() as Array<{ tag: string; trackCount: number; artistCount: number }>;

    const tempoBuckets = this.db
      .prepare(`
        SELECT COALESCE(tempo_bucket, 'unknown') AS bucket, COUNT(*) AS count
        FROM track_audio_features
        GROUP BY bucket
        ORDER BY count DESC
      `)
      .all() as Array<{ bucket: string; count: number }>;

    const energyHistogram = this.db
      .prepare(`
        SELECT
          CASE
            WHEN energy IS NULL THEN 'unknown'
            WHEN energy < 0.2 THEN '0.0-0.2'
            WHEN energy < 0.4 THEN '0.2-0.4'
            WHEN energy < 0.6 THEN '0.4-0.6'
            WHEN energy < 0.8 THEN '0.6-0.8'
            ELSE '0.8-1.0'
          END AS bucket,
          COUNT(*) AS count
        FROM track_audio_features
        GROUP BY bucket
        ORDER BY bucket ASC
      `)
      .all() as Array<{ bucket: string; count: number }>;

    return {
      days: safeDays,
      totals: {
        plays,
        completed,
        skipped,
        fastSkipped,
        externalPlays: extPlays,
        completionRate: plays > 0 ? Number((completed / plays).toFixed(4)) : 0,
        skipRate: plays > 0 ? Number((skipped / plays).toFixed(4)) : 0,
        fastSkipRate: plays > 0 ? Number((fastSkipped / plays).toFixed(4)) : 0,
        activeUsers: tot.active_users,
        uniqueTracksPlayed: tot.unique_tracks,
        catalogCoverageRatio: totalAvail > 0 ? Number((tot.unique_tracks / totalAvail).toFixed(4)) : 0,
      },
      bySurface: surfaceRows.map((r) => ({
        surface: r.surface,
        plays: r.plays,
        completed: r.completed,
        skipped: r.skipped,
        fastSkipped: r.fast_skipped,
        completionRate: r.plays > 0 ? Number((r.completed / r.plays).toFixed(4)) : 0,
        skipRate: r.plays > 0 ? Number((r.skipped / r.plays).toFixed(4)) : 0,
        fastSkipRate: r.plays > 0 ? Number((r.fast_skipped / r.plays).toFixed(4)) : 0,
        avgListenedSec: Number((r.avg_sec ?? 0).toFixed(1)),
      })),
      feedbackBreakdown,
      dailyQuality,
      topEnrichedTags,
      audioFeatureDistributions: {
        tempoBuckets,
        energyHistogram,
      },
    };
  }

  async inspectForAdmin(
    req: RecInspectRequest & { explorationWeight?: number }
  ): Promise<RecInspectResponse> {
    const userRow = this.db
      .prepare('SELECT id, username FROM users WHERE id = ?')
      .get(req.userId) as { id: string; username: string } | undefined;
    if (!userRow) throw Errors.notFound('User not found');

    const mode = req.mode ?? 'home';
    const limit = Math.max(1, Math.min(req.limit ?? 25, 100));
    const settings = this.getSettings();
    const userPrefs = this.getPreferences(userRow.id);
    const effectiveWeights = computeEffectiveWeights(settings, userPrefs, {
      explorationWeight: req.explorationWeight,
    });
    const { localHour, timeBucket } = resolveLocalHour(req.localHour, userPrefs.timezoneOffsetMin);

    this.materializer.ensureMaterialized(userRow.id);
    const profile = this.materializer.getUserTasteProfile(userRow.id);

    const extraTrackIds = new Set<string>();
    const seedArtistIds = new Set<string>();
    const seedTags = new Set<string>();
    const seedCfMap = new Map<string, number>();
    const seedArtistSimMap = new Map<string, number>();
    let seedEnergy: number | null = null;
    let seedBoost: ScoringContext['seedBoost'] | undefined;

    if (mode === 'radio' && (req.seedTrackId || req.seedArtistId || req.mood)) {
      if (req.seedTrackId) {
        const t = this.db
          .prepare(`
            SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.genre, t.genres_json, t.mood, t.bpm,
                   f.energy, f.bpm AS feat_bpm
            FROM tracks t
            LEFT JOIN track_audio_features f ON f.track_id = t.id
            WHERE t.id = ? AND t.is_available = 1
          `)
          .get(req.seedTrackId) as
          | {
              id: string;
              title: string;
              artist_id: string;
              artist_name: string;
              album_id: string;
              genre: string | null;
              genres_json: string | null;
              mood: string | null;
              bpm: number | null;
              energy: number | null;
              feat_bpm: number | null;
            }
          | undefined;
        if (t) {
          seedEnergy = t.energy;
          const taRows = this.db
            .prepare('SELECT artist_id FROM track_artists WHERE track_id = ?')
            .all(t.id) as Array<{ artist_id: string }>;
          if (taRows.length > 0) {
            for (const r of taRows) seedArtistIds.add(r.artist_id);
          } else {
            seedArtistIds.add(t.artist_id);
          }

          for (const g of [
            ...parseJsonStringArray(t.genres_json),
            ...splitCompoundTags(t.genre),
            ...splitCompoundTags(t.mood),
          ]) {
            seedTags.add(g);
          }
          const ttRows = this.db
            .prepare('SELECT tag FROM track_tags WHERE track_id = ? ORDER BY weight DESC LIMIT 10')
            .all(t.id) as Array<{ tag: string }>;
          for (const r of ttRows) seedTags.add(r.tag);

          const cfRows = this.db
            .prepare('SELECT neighbor_track_id, score FROM item_similarity WHERE track_id = ? ORDER BY score DESC LIMIT 60')
            .all(t.id) as Array<{ neighbor_track_id: string; score: number }>;
          for (const r of cfRows) {
            seedCfMap.set(r.neighbor_track_id, r.score);
            extraTrackIds.add(r.neighbor_track_id);
          }

          if (seedArtistIds.size > 0) {
            const sArr = [...seedArtistIds];
            const ph = sArr.map(() => '?').join(', ');
            const simRows = this.db
              .prepare(`
                SELECT neighbor_artist_id, MAX(score) AS score
                FROM artist_similarity
                WHERE artist_id IN (${ph})
                GROUP BY neighbor_artist_id
                ORDER BY score DESC
                LIMIT 30
              `)
              .all(...sArr) as Array<{ neighbor_artist_id: string; score: number }>;
            for (const r of simRows) seedArtistSimMap.set(r.neighbor_artist_id, r.score);
          }

          seedBoost = {
            seedTrackId: t.id,
            seedTitle: t.title,
            seedArtistName: t.artist_name,
            seedArtistIds,
            seedAlbumId: t.album_id,
            seedTags: seedTags.size > 0 ? seedTags : undefined,
            seedEnergy: t.energy,
            seedBpm: t.feat_bpm ?? t.bpm,
            seedCfMap: seedCfMap.size > 0 ? seedCfMap : undefined,
            seedArtistSimMap: seedArtistSimMap.size > 0 ? seedArtistSimMap : undefined,
          };
        }
      } else if (req.seedArtistId) {
        const a = this.db
          .prepare('SELECT id, name, genre, style, mood FROM artists WHERE id = ?')
          .get(req.seedArtistId) as
          | { id: string; name: string; genre: string | null; style: string | null; mood: string | null }
          | undefined;
        if (a) {
          seedArtistIds.add(a.id);
          for (const tag of [
            ...splitCompoundTags(a.genre),
            ...splitCompoundTags(a.style),
            ...splitCompoundTags(a.mood),
          ]) {
            seedTags.add(tag);
          }
          const atRows = this.db
            .prepare('SELECT tag FROM artist_tags WHERE artist_id = ? ORDER BY weight DESC LIMIT 10')
            .all(a.id) as Array<{ tag: string }>;
          for (const r of atRows) seedTags.add(r.tag);

          const artistTracks = this.db
            .prepare(`
              SELECT ta.track_id FROM track_artists ta
              JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
              WHERE ta.artist_id = ?
              LIMIT 40
            `)
            .all(a.id) as Array<{ track_id: string }>;
          for (const r of artistTracks) extraTrackIds.add(r.track_id);

          const simRows = this.db
            .prepare('SELECT neighbor_artist_id, score FROM artist_similarity WHERE artist_id = ? ORDER BY score DESC LIMIT 30')
            .all(a.id) as Array<{ neighbor_artist_id: string; score: number }>;
          for (const r of simRows) seedArtistSimMap.set(r.neighbor_artist_id, r.score);
          seedBoost = {
            seedArtistIds,
            seedArtistName: a.name,
            seedTags: seedTags.size > 0 ? seedTags : undefined,
            seedArtistSimMap: seedArtistSimMap.size > 0 ? seedArtistSimMap : undefined,
          };
        }
      } else if (req.mood) {
        for (const mt of expandMoodTokens(req.mood)) seedTags.add(mt);
      }
    }

    const candidates = generateCandidates(this.db, userRow.id, profile, {
      mood: req.mood,
      energyTarget: seedEnergy,
      extraTrackIds,
      seedArtistIds,
      extraTags: seedTags,
    });

    const excludeTrackIds = new Set<string>();
    if (mode === 'radio' && req.seedTrackId) excludeTrackIds.add(req.seedTrackId);

    const { scored, filteredByFeedbackCount } = scoreCandidates(this.db, candidates, {
      userId: userRow.id,
      profile,
      weights: effectiveWeights,
      localHour,
      timeBucket,
      dateSeed: utcDateKey(),
      mood: req.mood,
      energyTarget: seedEnergy,
      preferredMoods: userPrefs.preferredMoods,
      excludeTrackIds,
      seedBoost,
    });

    const reranked = diversifyAndPace(scored, {
      limit,
      diversityStrength: effectiveWeights.diversityStrength,
      maxConsecutiveArtist: 2,
      paceEnergy: mode === 'radio',
    });

    const generatedAt = new Date().toISOString();
    const activeFeedback = loadActiveFeedback(this.db, userRow.id);
    const topArtists = this.resolveTopArtists(profile, 8, activeFeedback);
    const { madeForYou } = buildMixesAndShelves({
      db: this.db,
      profile,
      scored,
      topArtists,
      settings,
      diversityStrength: effectiveWeights.diversityStrength,
      timeBucket,
      mood: req.mood,
      generatedAt,
    });

    return {
      userId: userRow.id,
      username: userRow.username,
      mode,
      generatedAt,
      profile,
      effectiveWeights: {
        preset: settings.recPreset,
        recExplorationWeight: effectiveWeights.explorationWeight,
        recDiversityStrength: effectiveWeights.diversityStrength,
        recCfWeight: settings.recCfWeight,
        recContentWeight: settings.recContentWeight,
        recGraphWeight: settings.recGraphWeight,
        recAudioWeight: settings.recAudioWeight,
        recCooldownHours: settings.recCooldownHours,
        recExternalSlotRatio: userPrefs.externalRatio,
      },
      candidateCount: candidates.length,
      filteredByFeedbackCount,
      items: reranked.map((item: ScoredCandidate, idx: number) => ({
        rank: idx + 1,
        track: formatScoredTrack(item),
        breakdown: item.breakdown,
        reason: item.reason,
        reasonCode: item.reasonCode,
        reasonMeta: item.reasonMeta,
        tags: item.candidate.tags.slice(0, 8),
        audioFeatures: item.candidate.audioFeatures,
      })),
      mixSummaries: madeForYou.map((m) => ({
        id: m.id,
        title: m.title,
        kind: m.kind,
        trackCount: m.tracks.length,
        reason: m.reason,
      })),
    };
  }

  clearCache(opts?: { userId?: string; includeExternalCache?: boolean }): {
    ok: true;
    deletedHomeCacheRows: number;
    deletedExternalCacheRows: number;
  } {
    this.evictUserMemCache(opts?.userId);
    if (!opts?.userId) {
      this.swrDiscoverCache.clear();
    } else {
      const prefix = `${opts.userId}:`;
      for (const k of this.swrDiscoverCache.keys()) {
        if (k.startsWith(prefix)) this.swrDiscoverCache.delete(k);
      }
    }

    const homeRes = opts?.userId
      ? this.db.prepare('DELETE FROM rec_home_cache WHERE user_id = ?').run(opts.userId)
      : this.db.prepare('DELETE FROM rec_home_cache').run();

    let deletedExternalCacheRows = 0;
    if (opts?.includeExternalCache) {
      const extRes = this.db.prepare('DELETE FROM external_cache').run();
      deletedExternalCacheRows = extRes.changes;
    }

    return {
      ok: true,
      deletedHomeCacheRows: homeRes.changes,
      deletedExternalCacheRows,
    };
  }

  startRebuildJob(opts?: { force?: boolean }): RecJobRecord {
    return this.materializer.startRebuildJob(opts);
  }

  startEnrichJob(opts?: {
    limit?: number;
    force?: boolean;
    includeTracks?: boolean;
    includeArtists?: boolean;
  }): RecJobRecord {
    if (!this.enrichment) {
      throw Errors.serviceUnavailable(
        'ENRICHMENT_UNAVAILABLE',
        'Metadata enrichment service is not configured'
      );
    }
    return this.enrichment.startBatchJob(opts);
  }

  startAudioAnalysisJob(opts?: { limit?: number; force?: boolean }): RecJobRecord {
    if (!this.audioAnalyzer) {
      throw Errors.serviceUnavailable(
        'AUDIO_ANALYSIS_UNAVAILABLE',
        'Audio analysis service is not configured'
      );
    }
    return this.audioAnalyzer.startBatchJob(opts);
  }

  listJobs(kind?: RecJobKind, limit = 20): RecJobRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = kind
      ? (this.db
          .prepare('SELECT * FROM rec_jobs WHERE kind = ? ORDER BY created_at DESC LIMIT ?')
          .all(kind, safeLimit) as RecJobRow[])
      : (this.db
          .prepare('SELECT * FROM rec_jobs ORDER BY created_at DESC LIMIT ?')
          .all(safeLimit) as RecJobRow[]);
    return rows.map(formatRecJobRow);
  }

  getJob(jobId: string): RecJobRecord | null {
    const row = this.db
      .prepare('SELECT * FROM rec_jobs WHERE id = ?')
      .get(jobId) as RecJobRow | undefined;
    return row ? formatRecJobRow(row) : null;
  }

  cancelJob(jobId: string): RecJobRecord | null {
    const row = this.db
      .prepare('SELECT * FROM rec_jobs WHERE id = ?')
      .get(jobId) as RecJobRow | undefined;
    if (!row) return null;

    if (row.kind === 'rebuild_index') {
      return this.materializer.cancelJob(jobId);
    }
    if (row.kind === 'enrich_metadata' && this.enrichment) {
      return this.enrichment.cancelJob(jobId);
    }
    if (row.kind === 'audio_analysis' && this.audioAnalyzer) {
      return this.audioAnalyzer.cancelJob(jobId);
    }

    if (row.status === 'queued' || row.status === 'running') {
      this.db
        .prepare("UPDATE rec_jobs SET status = 'cancelled', message = 'Cancelled', finished_at = ? WHERE id = ?")
        .run(new Date().toISOString(), jobId);
    }
    return this.getJob(jobId);
  }

  dispose(): void {
    this.disposed = true;
    this.memHomeCache.clear();
    this.swrDiscoverCache.clear();
    this.swrInFlight.clear();
    this.radioSessions.clear();
    if (this.ownsMaterializer) {
      this.materializer.dispose();
    }
  }
}

// Re-export unused helper reference prevention / convenience for callers needing preset lookup.
export { REC_PRESETS, hourToTimeBucket, hydrateCandidates };
