import { SqliteDb } from '../../db/client';
import { normalizeKey } from '../../utils/crypto';
import { ServerSettings } from '../../utils/settings';
import { formatTrack, TrackRow } from '../library/router';
import { hourToTimeBucket, parseJsonStringArray, splitCompoundTags } from './materializer';
import type {
  AudioFeatureSummary,
  FeedbackAction,
  RecReasonCode,
  RecReasonMeta,
  RecommendedTrackDto,
  ScoreBreakdown,
  TempoBucket,
  TimeBucket,
  UserTasteProfile,
} from './types';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const SESSION_WINDOW_MS = 45 * 60_000;

export function seededUnitFloat(seedKey: string): number {
  // FNV-1a 32-bit hash -> uniform float in [0, 1).
  let hash = 0x811c9dc5;
  for (let i = 0; i < seedKey.length; i++) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return ((hash >>> 0) % 100_000) / 100_000;
}

export interface HydratedCandidate {
  row: TrackRow & {
    genres_json: string | null;
    bpm: number | null;
    musical_key: string | null;
    mood: string | null;
    language: string | null;
    original_year: number | null;
    artist_genre: string | null;
  };
  artistIds: string[];
  tags: string[];
  tagWeights: Map<string, number>;
  audioFeatures: AudioFeatureSummary | null;
  globalStats: {
    playCount: number;
    uniqueListeners: number;
    completeCount: number;
    skipCount: number;
    likeCount: number;
    playlistCount: number;
    completionRate: number;
    popularityScore: number;
    recentTrendScore: number;
  };
  userStats: {
    playCount: number;
    completeCount: number;
    skipCount: number;
    fastSkipCount: number;
    decayedAffinity: number;
    lastPlayedMs: number;
    firstPlayedMs: number;
  };
  cfMatches: Array<{
    seedTrackId: string;
    seedTrackTitle: string;
    score: number;
    coplayScore: number;
    playlistScore: number;
    likeScore: number;
  }>;
  graphMatches: Array<{
    seedArtistId: string;
    seedArtistName: string;
    score: number;
  }>;
  isRediscoveryCandidate: boolean;
}

export interface ScoredCandidate {
  candidate: HydratedCandidate;
  breakdown: ScoreBreakdown;
  reason: string;
  reasonCode: RecReasonCode;
  reasonMeta?: RecReasonMeta;
}

export interface ScoringWeights {
  cfWeight: number;
  contentWeight: number;
  graphWeight: number;
  audioWeight: number;
  explorationWeight: number;
  diversityStrength: number;
  cooldownHours: number;
}

export interface ScoringContext {
  userId: string;
  profile: UserTasteProfile;
  weights: ScoringWeights;
  localHour: number;
  timeBucket: TimeBucket;
  dateSeed: string;
  mood?: string;
  energyTarget?: number | null;
  preferredMoods: string[];
  excludeTrackIds: Set<string>;
  seedBoost?: {
    seedTrackId?: string;
    seedArtistIds?: Set<string>;
    seedAlbumId?: string | null;
    seedTags?: Set<string>;
    seedEnergy?: number | null;
    seedBpm?: number | null;
    seedTitle?: string;
    seedArtistName?: string;
    seedCfMap?: Map<string, number>;
    seedArtistSimMap?: Map<string, number>;
  };
}

export interface ActiveFeedbackMaps {
  hiddenTracks: Set<string>;
  hiddenArtists: Set<string>;
  hiddenGenres: Set<string>;
  trackPenalty: Map<string, FeedbackAction>;
  artistPenalty: Map<string, FeedbackAction>;
  genrePenalty: Map<string, FeedbackAction>;
}

const MOOD_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  late_night: ['late_night', 'late night', 'night', 'chill', 'ambient', 'calm'],
  'late night': ['late_night', 'late night', 'night', 'chill', 'ambient', 'calm'],
  chill: ['chill', 'calm', 'relax', 'ambient', 'mellow', 'night'],
  focus: ['focus', 'calm', 'ambient', 'instrumental', 'study', 'mellow'],
  workout: ['workout', 'energetic', 'upbeat', 'fast', 'hype', 'intense'],
  energetic: ['energetic', 'upbeat', 'fast', 'hype', 'workout'],
  feel_good: ['feel_good', 'feel good', 'happy', 'upbeat', 'groove'],
  'feel good': ['feel_good', 'feel good', 'happy', 'upbeat', 'groove'],
  high_energy: ['high_energy', 'high energy', 'energetic', 'upbeat', 'fast', 'hype'],
  melancholic: ['melancholic', 'sad', 'mellow', 'chill', 'calm'],
  sad: ['sad', 'melancholic', 'mellow', 'chill'],
};

export function expandMoodTokens(mood?: string | null): Set<string> {
  const out = new Set<string>();
  if (!mood || !mood.trim()) return out;
  const baseNorm = normalizeKey(mood);
  const parts = splitCompoundTags(mood);
  const seeds = baseNorm ? [baseNorm, ...parts] : parts;

  for (const token of seeds) {
    out.add(token);
    const spaced = token.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (spaced && spaced !== token) out.add(spaced);
    const mapped = MOOD_SYNONYMS[token] ?? MOOD_SYNONYMS[spaced];
    if (mapped) {
      for (const syn of mapped) out.add(syn);
    }
    if (token.includes('_') || token.includes('-')) {
      for (const sub of token.split(/[_-]+/)) {
        const clean = sub.trim();
        if (clean.length >= 3) out.add(clean);
      }
    }
  }
  return out;
}

interface LiveSessionContext {
  recentTracks: Set<string>;
  recentArtists: Set<string>;
  skippedTracks: Set<string>;
  skippedArtistCounts: Map<string, number>;
}

export function resolveEnergyTarget(
  energy?: 'low' | 'medium' | 'high',
  explicitTarget?: number
): number | null {
  if (typeof explicitTarget === 'number' && Number.isFinite(explicitTarget)) {
    return Math.max(0, Math.min(1, explicitTarget));
  }
  if (energy === 'low') return 0.25;
  if (energy === 'medium') return 0.55;
  if (energy === 'high') return 0.82;
  return null;
}

export function computeEffectiveWeights(
  settings: ServerSettings,
  userPrefs?: { explorationWeight: number; diversityStrength: number } | null,
  overrides?: { explorationWeight?: number }
): ScoringWeights {
  const explorationWeight = Math.max(
    0,
    Math.min(
      1,
      overrides?.explorationWeight ?? userPrefs?.explorationWeight ?? settings.recExplorationWeight
    )
  );
  const diversityStrength = Math.max(
    0,
    Math.min(1, userPrefs?.diversityStrength ?? settings.recDiversityStrength)
  );
  const sum =
    settings.recCfWeight +
    settings.recContentWeight +
    settings.recGraphWeight +
    settings.recAudioWeight;
  const norm = sum > 0.001 ? sum : 1;
  return {
    cfWeight: (settings.recCfWeight / norm) * 0.85,
    contentWeight: (settings.recContentWeight / norm) * 0.85,
    graphWeight: (settings.recGraphWeight / norm) * 0.85,
    audioWeight: (settings.recAudioWeight / norm) * 0.85,
    explorationWeight,
    diversityStrength,
    cooldownHours: settings.recCooldownHours,
  };
}

export function loadActiveFeedback(db: SqliteDb, userId: string): ActiveFeedbackMaps {
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare(`
      SELECT target_type, target_id, feedback
      FROM user_feedback
      WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)
    `)
    .all(userId, nowIso) as Array<{
    target_type: 'track' | 'artist' | 'genre';
    target_id: string;
    feedback: FeedbackAction;
  }>;

  const maps: ActiveFeedbackMaps = {
    hiddenTracks: new Set(),
    hiddenArtists: new Set(),
    hiddenGenres: new Set(),
    trackPenalty: new Map(),
    artistPenalty: new Map(),
    genrePenalty: new Map(),
  };

  for (const r of rows) {
    if (r.target_type === 'track') {
      if (r.feedback === 'hide') maps.hiddenTracks.add(r.target_id);
      else maps.trackPenalty.set(r.target_id, r.feedback);
    } else if (r.target_type === 'artist') {
      if (r.feedback === 'hide') maps.hiddenArtists.add(r.target_id);
      else maps.artistPenalty.set(r.target_id, r.feedback);
    } else if (r.target_type === 'genre') {
      const gKey = normalizeKey(r.target_id);
      if (r.feedback === 'hide') maps.hiddenGenres.add(gKey);
      else maps.genrePenalty.set(gKey, r.feedback);
    }
  }

  return maps;
}

export function loadLiveSessionContext(db: SqliteDb, userId: string): LiveSessionContext {
  const sinceIso = new Date(Date.now() - SESSION_WINDOW_MS).toISOString();
  const rows = db
    .prepare(`
      SELECT pe.track_id, COALESCE(pe.skipped, 0) AS skipped, COALESCE(pe.is_fast_skip, 0) AS is_fast_skip,
             t.artist_id
      FROM play_events pe
      JOIN tracks t ON t.id = pe.track_id
      WHERE pe.user_id = ? AND pe.played_at >= ?
      ORDER BY pe.played_at DESC
      LIMIT 60
    `)
    .all(userId, sinceIso) as Array<{
    track_id: string;
    skipped: number;
    is_fast_skip: number;
    artist_id: string;
  }>;

  const recentTracks = new Set<string>();
  const recentArtists = new Set<string>();
  const skippedTracks = new Set<string>();
  const skippedArtistCounts = new Map<string, number>();

  for (const r of rows) {
    recentTracks.add(r.track_id);
    recentArtists.add(r.artist_id);
    if (r.skipped === 1 || r.is_fast_skip === 1) {
      skippedTracks.add(r.track_id);
      skippedArtistCounts.set(r.artist_id, (skippedArtistCounts.get(r.artist_id) ?? 0) + 1);
    }
  }

  return { recentTracks, recentArtists, skippedTracks, skippedArtistCounts };
}

/**
 * Stage 1: Indexed candidate generation (O(K) queries, never full-table scanning 50k+ tracks).
 */
export function generateCandidates(
  db: SqliteDb,
  userId: string,
  profile: UserTasteProfile,
  opts?: {
    mood?: string;
    energyTarget?: number | null;
    extraTrackIds?: Iterable<string>;
    seedArtistIds?: Iterable<string>;
    extraTags?: Iterable<string>;
  }
): HydratedCandidate[] {
  const candidateIds = new Set<string>();
  const rediscoveryIds = new Set<string>();

  if (opts?.extraTrackIds) {
    for (const tid of opts.extraTrackIds) candidateIds.add(tid);
  }

  // 1. User's top affinity tracks (indexed on (user_id, decayed_affinity DESC)).
  const topUserTracks = db
    .prepare(`
      SELECT track_id, decayed_affinity
      FROM user_track_stats
      WHERE user_id = ?
      ORDER BY decayed_affinity DESC
      LIMIT 150
    `)
    .all(userId) as Array<{ track_id: string; decayed_affinity: number }>;
  for (const r of topUserTracks) candidateIds.add(r.track_id);

  // 2. User's liked tracks (ensures liked-favorites & high-intent seeds are always available).
  const userLikes = db
    .prepare(`
      SELECT l.track_id
      FROM likes l
      JOIN tracks t ON t.id = l.track_id AND t.is_available = 1
      WHERE l.user_id = ?
      ORDER BY l.created_at DESC
      LIMIT 120
    `)
    .all(userId) as Array<{ track_id: string }>;
  for (const r of userLikes) candidateIds.add(r.track_id);

  // 3. Rediscovery candidates (high affinity played 30..180d ago, or liked unplayed >=21d).
  const nowMs = Date.now();
  const ago21d = new Date(nowMs - 21 * DAY_MS).toISOString();
  const ago30d = new Date(nowMs - 30 * DAY_MS).toISOString();
  const ago180d = new Date(nowMs - 180 * DAY_MS).toISOString();

  const redPlays = db
    .prepare(`
      SELECT track_id
      FROM user_track_stats
      WHERE user_id = ?
        AND last_played_at IS NOT NULL
        AND last_played_at <= ?
        AND last_played_at >= ?
        AND decayed_affinity > 0
      ORDER BY decayed_affinity DESC
      LIMIT 80
    `)
    .all(userId, ago30d, ago180d) as Array<{ track_id: string }>;
  for (const r of redPlays) {
    candidateIds.add(r.track_id);
    rediscoveryIds.add(r.track_id);
  }

  const redLikes = db
    .prepare(`
      SELECT l.track_id
      FROM likes l
      LEFT JOIN user_track_stats u ON u.user_id = l.user_id AND u.track_id = l.track_id
      WHERE l.user_id = ? AND (u.last_played_at IS NULL OR u.last_played_at <= ?)
      LIMIT 60
    `)
    .all(userId, ago21d) as Array<{ track_id: string }>;
  for (const r of redLikes) {
    candidateIds.add(r.track_id);
    rediscoveryIds.add(r.track_id);
  }

  // 4. Item-Item CF neighbors from user's top 20 seed tracks.
  const seedTrackIds: string[] = [];
  const seedSeen = new Set<string>();
  for (const r of topUserTracks) {
    if (r.decayed_affinity > 0.3 && !seedSeen.has(r.track_id) && seedTrackIds.length < 15) {
      seedSeen.add(r.track_id);
      seedTrackIds.push(r.track_id);
    }
  }
  for (const r of userLikes) {
    if (!seedSeen.has(r.track_id) && seedTrackIds.length < 20) {
      seedSeen.add(r.track_id);
      seedTrackIds.push(r.track_id);
    }
  }

  const cfByCandidate = new Map<
    string,
    Array<{
      seedTrackId: string;
      seedTrackTitle: string;
      score: number;
      coplayScore: number;
      playlistScore: number;
      likeScore: number;
    }>
  >();

  if (seedTrackIds.length > 0) {
    const ph = seedTrackIds.map(() => '?').join(', ');
    const cfRows = db
      .prepare(`
        SELECT s.neighbor_track_id, s.track_id AS seed_track_id, t.title AS seed_title,
               s.score, s.coplay_score, s.playlist_score, s.like_score
        FROM item_similarity s
        JOIN tracks t ON t.id = s.track_id
        WHERE s.track_id IN (${ph})
        ORDER BY s.score DESC
        LIMIT 220
      `)
      .all(...seedTrackIds) as Array<{
      neighbor_track_id: string;
      seed_track_id: string;
      seed_title: string;
      score: number;
      coplay_score: number;
      playlist_score: number;
      like_score: number;
    }>;

    for (const r of cfRows) {
      candidateIds.add(r.neighbor_track_id);
      let list = cfByCandidate.get(r.neighbor_track_id);
      if (!list) {
        list = [];
        cfByCandidate.set(r.neighbor_track_id, list);
      }
      if (list.length < 4) {
        list.push({
          seedTrackId: r.seed_track_id,
          seedTrackTitle: r.seed_title,
          score: r.score,
          coplayScore: r.coplay_score,
          playlistScore: r.playlist_score,
          likeScore: r.like_score,
        });
      }
    }
  }

  // 5. Graph-similar artist tracks from user's top 12 artists + explicit radio seed artists.
  const topArtistSeeds = profile.topArtists.slice(0, 12).map((a) => a.id);
  const seedArtistSet = new Set<string>(topArtistSeeds);
  if (opts?.seedArtistIds) {
    for (const aid of opts.seedArtistIds) seedArtistSet.add(aid);
  }
  const allSeedArtistIds = [...seedArtistSet];

  const graphMatchesByArtist = new Map<
    string,
    Array<{ seedArtistId: string; seedArtistName: string; score: number }>
  >();

  if (allSeedArtistIds.length > 0) {
    const ph = allSeedArtistIds.map(() => '?').join(', ');
    const simArtists = db
      .prepare(`
        SELECT s.neighbor_artist_id, s.artist_id AS seed_artist_id, ar.name AS seed_artist_name, s.score
        FROM artist_similarity s
        JOIN artists ar ON ar.id = s.artist_id
        WHERE s.artist_id IN (${ph})
        ORDER BY s.score DESC
        LIMIT 60
      `)
      .all(...allSeedArtistIds) as Array<{
      neighbor_artist_id: string;
      seed_artist_id: string;
      seed_artist_name: string;
      score: number;
    }>;

    const targetArtists = new Set<string>(allSeedArtistIds.slice(0, 10));
    for (const r of simArtists) {
      targetArtists.add(r.neighbor_artist_id);
      let list = graphMatchesByArtist.get(r.neighbor_artist_id);
      if (!list) {
        list = [];
        graphMatchesByArtist.set(r.neighbor_artist_id, list);
      }
      if (list.length < 3) {
        list.push({
          seedArtistId: r.seed_artist_id,
          seedArtistName: r.seed_artist_name,
          score: r.score,
        });
      }
    }

    const targetArr = [...targetArtists].slice(0, 24);
    if (targetArr.length > 0) {
      // Per-artist indexed lookup avoids sorting thousands of joined rows across 40+ artists.
      const perArtistLimit = Math.max(6, Math.ceil(180 / targetArr.length));
      const artistTrackStmt = db.prepare(`
        SELECT ta.track_id
        FROM track_artists ta
        JOIN track_stats_global g ON g.track_id = ta.track_id
        WHERE ta.artist_id = ?
        ORDER BY g.popularity_score DESC
        LIMIT ?
      `);
      for (const aid of targetArr) {
        const rows = artistTrackStmt.all(aid, perArtistLimit) as Array<{ track_id: string }>;
        for (const r of rows) candidateIds.add(r.track_id);
      }
    }
  }

  // 6. Top tag/genre & mood/audio matches (per-tag index range scan on (tag, weight DESC)).
  const tagSeeds = new Set<string>(profile.topTags.slice(0, 8).map((t) => t.id));
  for (const g of profile.topGenres.slice(0, 5)) tagSeeds.add(g.id);
  if (opts?.mood) {
    for (const mt of expandMoodTokens(opts.mood)) tagSeeds.add(mt);
  }
  if (opts?.extraTags) {
    for (const et of opts.extraTags) tagSeeds.add(et);
  }

  const tagArr = [...tagSeeds].slice(0, 10);
  if (tagArr.length > 0) {
    const perTagLimit = Math.max(12, Math.ceil(140 / tagArr.length));
    const tagTrackStmt = db.prepare(`
      SELECT track_id
      FROM track_tags
      WHERE tag = ?
      ORDER BY weight DESC
      LIMIT ?
    `);
    for (const tag of tagArr) {
      const rows = tagTrackStmt.all(tag, perTagLimit) as Array<{ track_id: string }>;
      for (const r of rows) candidateIds.add(r.track_id);
    }
  }

  if (opts?.energyTarget !== undefined && opts.energyTarget !== null) {
    const lo = Math.max(0, opts.energyTarget - 0.22);
    const hi = Math.min(1, opts.energyTarget + 0.22);
    const audioRows = db
      .prepare(`
        SELECT f.track_id
        FROM track_audio_features f
        LEFT JOIN track_stats_global g ON g.track_id = f.track_id
        WHERE f.energy BETWEEN ? AND ?
        ORDER BY COALESCE(g.popularity_score, 0) DESC
        LIMIT 90
      `)
      .all(lo, hi) as Array<{ track_id: string }>;
    for (const r of audioRows) candidateIds.add(r.track_id);
  }

  // 7. Community trending & high-completion popular (powers cold-start & community showcase).
  const trendRows = db
    .prepare(`
      SELECT track_id FROM track_stats_global
      ORDER BY recent_trend_score DESC, popularity_score DESC
      LIMIT 60
    `)
    .all() as Array<{ track_id: string }>;
  for (const r of trendRows) candidateIds.add(r.track_id);

  const popRows = db
    .prepare(`
      SELECT track_id FROM track_stats_global
      ORDER BY popularity_score DESC, completion_rate DESC
      LIMIT 80
    `)
    .all() as Array<{ track_id: string }>;
  for (const r of popRows) candidateIds.add(r.track_id);

  // 8. Recently added tracks (solves new-track cold-start).
  const recentAddedRows = db
    .prepare(`
      SELECT id FROM tracks
      WHERE is_available = 1
      ORDER BY created_at DESC
      LIMIT 80
    `)
    .all() as Array<{ id: string }>;
  for (const r of recentAddedRows) candidateIds.add(r.id);

  // Small-library safety fallback: if candidate pool is still small, ensure up to 120 available tracks.
  if (candidateIds.size < 60) {
    const fill = db
      .prepare('SELECT id FROM tracks WHERE is_available = 1 ORDER BY updated_at DESC LIMIT 120')
      .all() as Array<{ id: string }>;
    for (const r of fill) candidateIds.add(r.id);
  }

  return hydrateCandidates(db, userId, [...candidateIds], cfByCandidate, graphMatchesByArtist, rediscoveryIds);
}

export function hydrateCandidates(
  db: SqliteDb,
  userId: string,
  trackIds: string[],
  cfByCandidate: Map<
    string,
    Array<{
      seedTrackId: string;
      seedTrackTitle: string;
      score: number;
      coplayScore: number;
      playlistScore: number;
      likeScore: number;
    }>
  >,
  graphMatchesByArtist: Map<
    string,
    Array<{ seedArtistId: string; seedArtistName: string; score: number }>
  >,
  rediscoveryIds: Set<string>
): HydratedCandidate[] {
  if (trackIds.length === 0) return [];

  type HydratedRow = TrackRow & {
    genres_json: string | null;
    bpm: number | null;
    musical_key: string | null;
    mood: string | null;
    language: string | null;
    original_year: number | null;
    artist_genre: string | null;
    g_play_count: number | null;
    g_unique_listeners: number | null;
    g_complete_count: number | null;
    g_skip_count: number | null;
    g_like_count: number | null;
    g_playlist_count: number | null;
    g_completion_rate: number | null;
    g_popularity_score: number | null;
    g_recent_trend_score: number | null;
    u_play_count: number | null;
    u_complete_count: number | null;
    u_skip_count: number | null;
    u_fast_skip_count: number | null;
    u_decayed_affinity: number | null;
    u_last_played_at: string | null;
    u_first_played_at: string | null;
    f_lufs: number | null;
    f_lra: number | null;
    f_true_peak_db: number | null;
    f_bpm: number | null;
    f_musical_key: string | null;
    f_energy: number | null;
    f_chill: number | null;
    f_tempo_bucket: string | null;
    f_mood_tags_json: string | null;
    f_source: string | null;
  };

  const rows: HydratedRow[] = [];
  const artistsByTrack = new Map<string, string[]>();
  const tagsByTrack = new Map<string, Map<string, number>>();

  const CHUNK = 450;
  for (let i = 0; i < trackIds.length; i += CHUNK) {
    const chunk = trackIds.slice(i, i + CHUNK);
    const ph = chunk.map(() => '?').join(', ');

    const batch = db
      .prepare(`
        SELECT t.id, t.rel_path, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
               t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
               t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
               t.cover_hash, t.is_available, t.created_at, t.updated_at,
               t.genres_json, t.bpm, t.musical_key, t.mood, t.language, t.original_year,
               ar.genre AS artist_genre,
               CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked,
               g.play_count AS g_play_count,
               g.unique_listeners AS g_unique_listeners,
               g.complete_count AS g_complete_count,
               g.skip_count AS g_skip_count,
               g.like_count AS g_like_count,
               g.playlist_count AS g_playlist_count,
               g.completion_rate AS g_completion_rate,
               g.popularity_score AS g_popularity_score,
               g.recent_trend_score AS g_recent_trend_score,
               u.play_count AS u_play_count,
               u.complete_count AS u_complete_count,
               u.skip_count AS u_skip_count,
               u.fast_skip_count AS u_fast_skip_count,
               u.decayed_affinity AS u_decayed_affinity,
               u.last_played_at AS u_last_played_at,
               u.first_played_at AS u_first_played_at,
               f.lufs AS f_lufs,
               f.lra AS f_lra,
               f.true_peak_db AS f_true_peak_db,
               f.bpm AS f_bpm,
               f.musical_key AS f_musical_key,
               f.energy AS f_energy,
               f.chill AS f_chill,
               f.tempo_bucket AS f_tempo_bucket,
               f.mood_tags_json AS f_mood_tags_json,
               f.source AS f_source
        FROM tracks t
        LEFT JOIN artists ar ON ar.id = t.artist_id
        LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
        LEFT JOIN track_stats_global g ON g.track_id = t.id
        LEFT JOIN user_track_stats u ON u.user_id = ? AND u.track_id = t.id
        LEFT JOIN track_audio_features f ON f.track_id = t.id
        WHERE t.id IN (${ph}) AND t.is_available = 1
      `)
      .all(userId, userId, ...chunk) as HydratedRow[];
    rows.push(...batch);

    const taRows = db
      .prepare(`SELECT track_id, artist_id FROM track_artists WHERE track_id IN (${ph}) ORDER BY position ASC`)
      .all(...chunk) as Array<{ track_id: string; artist_id: string }>;
    for (const r of taRows) {
      let arr = artistsByTrack.get(r.track_id);
      if (!arr) {
        arr = [];
        artistsByTrack.set(r.track_id, arr);
      }
      arr.push(r.artist_id);
    }

    const ttRows = db
      .prepare(`
        SELECT track_id, tag, MAX(weight) AS weight
        FROM track_tags
        WHERE track_id IN (${ph})
        GROUP BY track_id, tag
      `)
      .all(...chunk) as Array<{ track_id: string; tag: string; weight: number }>;
    for (const r of ttRows) {
      let map = tagsByTrack.get(r.track_id);
      if (!map) {
        map = new Map();
        tagsByTrack.set(r.track_id, map);
      }
      map.set(r.tag, r.weight);
    }
  }

  return rows.map((r) => {
    const artistIds = artistsByTrack.get(r.id) ?? [r.artist_id];
    const tagWeights = tagsByTrack.get(r.id) ?? new Map<string, number>();

    // Ensure inline genre/mood tags are also represented even before a full tag rollup.
    for (const g of [...parseJsonStringArray(r.genres_json), ...splitCompoundTags(r.genre)]) {
      if (!tagWeights.has(g)) tagWeights.set(g, 0.9);
    }
    for (const m of splitCompoundTags(r.mood)) {
      if (!tagWeights.has(m)) tagWeights.set(m, 0.75);
    }
    if (tagWeights.size === 0 && r.artist_genre) {
      for (const ag of splitCompoundTags(r.artist_genre)) {
        tagWeights.set(ag, 0.6);
      }
    }

    const tags = [...tagWeights.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t);

    const hasFeatures =
      r.f_source !== null ||
      r.f_energy !== null ||
      r.f_lufs !== null ||
      r.f_bpm !== null ||
      r.bpm !== null;

    const moodTags = parseJsonStringArray(r.f_mood_tags_json);
    const validTempo =
      r.f_tempo_bucket === 'slow' ||
      r.f_tempo_bucket === 'mid' ||
      r.f_tempo_bucket === 'upbeat' ||
      r.f_tempo_bucket === 'fast'
        ? (r.f_tempo_bucket as TempoBucket)
        : null;

    const audioFeatures: AudioFeatureSummary | null = hasFeatures
      ? {
          lufs: r.f_lufs,
          lra: r.f_lra,
          truePeakDb: r.f_true_peak_db,
          bpm: r.f_bpm ?? r.bpm,
          musicalKey: r.f_musical_key ?? r.musical_key,
          energy: r.f_energy,
          chill: r.f_chill,
          tempoBucket: validTempo,
          moodTags,
          source: r.f_source ?? 'tags',
        }
      : null;

    const graphMatches: Array<{ seedArtistId: string; seedArtistName: string; score: number }> = [];
    const seenSeedArt = new Set<string>();
    for (const aid of artistIds) {
      for (const gm of graphMatchesByArtist.get(aid) ?? []) {
        if (seenSeedArt.has(gm.seedArtistId)) continue;
        seenSeedArt.add(gm.seedArtistId);
        graphMatches.push(gm);
      }
    }
    graphMatches.sort((a, b) => b.score - a.score);

    const lastPlayedMs = r.u_last_played_at ? Date.parse(r.u_last_played_at) : 0;
    const firstPlayedMs = r.u_first_played_at ? Date.parse(r.u_first_played_at) : 0;

    return {
      row: r,
      artistIds,
      tags,
      tagWeights,
      audioFeatures,
      globalStats: {
        playCount: r.g_play_count ?? 0,
        uniqueListeners: r.g_unique_listeners ?? 0,
        completeCount: r.g_complete_count ?? 0,
        skipCount: r.g_skip_count ?? 0,
        likeCount: r.g_like_count ?? 0,
        playlistCount: r.g_playlist_count ?? 0,
        completionRate: r.g_completion_rate ?? 0.5,
        popularityScore: r.g_popularity_score ?? 0,
        recentTrendScore: r.g_recent_trend_score ?? 0,
      },
      userStats: {
        playCount: r.u_play_count ?? 0,
        completeCount: r.u_complete_count ?? 0,
        skipCount: r.u_skip_count ?? 0,
        fastSkipCount: r.u_fast_skip_count ?? 0,
        decayedAffinity: r.u_decayed_affinity ?? 0,
        lastPlayedMs: Number.isFinite(lastPlayedMs) ? lastPlayedMs : 0,
        firstPlayedMs: Number.isFinite(firstPlayedMs) ? firstPlayedMs : 0,
      },
      cfMatches: cfByCandidate.get(r.id) ?? [],
      graphMatches,
      isRediscoveryCandidate: rediscoveryIds.has(r.id),
    };
  });
}

function circadianTargetEnergy(bucket: TimeBucket): number {
  switch (bucket) {
    case 'morning':
      return 0.56;
    case 'afternoon':
      return 0.68;
    case 'evening':
      return 0.48;
    case 'night':
      return 0.30;
  }
}

function moodEnergyHint(mood: string): number | null {
  const m = normalizeKey(mood);
  if (/(chill|calm|relax|sleep|ambient|lofi|lo-fi|study|acoustic|soft|night)/.test(m)) return 0.25;
  if (/(focus|deep|mellow|indie|dream|sad|melanchol)/.test(m)) return 0.40;
  if (/(happy|feel|groov|upbeat|sunny|morning|pop|funk)/.test(m)) return 0.68;
  if (/(workout|gym|energy|party|hype|intense|rock|metal|dance|edm|run|fast)/.test(m)) return 0.85;
  return null;
}

/**
 * Stage 2: Calibrated multi-signal scoring with full ScoreBreakdown & explainability.
 */
export function scoreCandidates(
  db: SqliteDb,
  candidates: HydratedCandidate[],
  ctx: ScoringContext
): { scored: ScoredCandidate[]; filteredByFeedbackCount: number } {
  const feedback = loadActiveFeedback(db, ctx.userId);
  const liveSession = loadLiveSessionContext(db, ctx.userId);
  const nowMs = Date.now();

  const artistWeightMap = new Map(ctx.profile.topArtists.map((a) => [a.id, a.weight]));
  const genreWeightMap = new Map(ctx.profile.topGenres.map((g) => [g.id, g.weight]));
  const tagWeightMap = new Map(ctx.profile.topTags.map((t) => [t.id, t.weight]));
  const moodWeightMap = new Map(ctx.profile.topMoods.map((m) => [m.id, m.weight]));
  const eraWeightMap = new Map(ctx.profile.topEras.map((e) => [e.decade, e.weight]));

  const requestedMoodTokens = ctx.mood ? expandMoodTokens(ctx.mood) : null;
  const preferredMoodSet = new Set(ctx.preferredMoods.map((m) => normalizeKey(m)).filter(Boolean));
  const targetEnergy =
    ctx.energyTarget ??
    (ctx.mood ? moodEnergyHint(ctx.mood) : null) ??
    ctx.seedBoost?.seedEnergy ??
    ctx.profile.hourlyProfile[ctx.timeBucket].avgEnergy ??
    ctx.profile.energyPreference.mean ??
    circadianTargetEnergy(ctx.timeBucket);

  const hourlyBucket = ctx.profile.hourlyProfile[ctx.timeBucket];
  const hourlyGenreSet = new Set(hourlyBucket.topGenres);
  const hourlyMoodSet = new Set(hourlyBucket.topMoods);

  const scored: ScoredCandidate[] = [];
  let filteredByFeedbackCount = 0;

  for (const cand of candidates) {
    const { row, artistIds, tags, tagWeights, audioFeatures, globalStats, userStats } = cand;

    if (ctx.excludeTrackIds.has(row.id)) {
      continue;
    }

    if (
      feedback.hiddenTracks.has(row.id) ||
      artistIds.some((aid) => feedback.hiddenArtists.has(aid)) ||
      (feedback.hiddenGenres.size > 0 && tags.some((t) => feedback.hiddenGenres.has(t)))
    ) {
      filteredByFeedbackCount++;
      continue;
    }

    // 1. Personal track affinity (cleanly bounded [0, 1]; likes already folded into user_track_stats).
    let rawAffinity = userStats.decayedAffinity;
    if (row.is_liked && rawAffinity < 1.8 && userStats.fastSkipCount === 0 && userStats.skipCount === 0) {
      rawAffinity = Math.max(rawAffinity, 2.2);
    }
    const userAffinity = rawAffinity > 0 ? Math.tanh(rawAffinity / 4.5) : 0;

    // 2. Collaborative filtering score (item_similarity).
    let cfRaw = 0;
    for (const m of cand.cfMatches) {
      cfRaw += m.score;
    }
    if (ctx.seedBoost?.seedCfMap) {
      cfRaw += (ctx.seedBoost.seedCfMap.get(row.id) ?? 0) * 1.6;
    }
    const cfScore = cfRaw > 0 ? Math.tanh(cfRaw / 0.8) : 0;

    // 3. Content score (artist + tag/genre + era).
    let maxArtistAff = 0;
    for (const aid of artistIds) {
      const w = artistWeightMap.get(aid) ?? 0;
      if (w > maxArtistAff) maxArtistAff = w;
    }

    let tagOverlapNum = 0;
    let tagOverlapDen = 0;
    let bestTagMatch: { tag: string; score: number } | null = null;
    for (const [tag, tw] of tagWeights) {
      const uw = Math.max(tagWeightMap.get(tag) ?? 0, (genreWeightMap.get(tag) ?? 0) * 0.95);
      tagOverlapNum += uw * tw;
      tagOverlapDen += tw;
      if (uw * tw > (bestTagMatch?.score ?? 0)) {
        bestTagMatch = { tag, score: uw * tw };
      }
    }
    const tagScore = tagOverlapDen > 0 ? Math.min(1, tagOverlapNum / Math.max(1.2, tagOverlapDen)) : 0;

    const effYear = row.original_year ?? row.year;
    const decade = effYear && effYear >= 1920 && effYear <= 2100 ? Math.floor(effYear / 10) * 10 : null;
    const eraScore = decade !== null ? Math.min(1, (eraWeightMap.get(decade) ?? 0) * 2.2) : 0;

    let contentScore = Math.min(1, maxArtistAff * 0.52 + tagScore * 0.38 + eraScore * 0.14);

    // 4. Artist similarity graph score.
    let graphScore = 0;
    let topGraphSeed = cand.graphMatches[0] ?? null;
    if (cand.graphMatches.length > 0) {
      let gAcc = 0;
      for (const gm of cand.graphMatches) {
        const seedAff = artistWeightMap.get(gm.seedArtistId) ?? 0.5;
        gAcc = Math.max(gAcc, gm.score * (0.45 + 0.55 * seedAff));
      }
      graphScore = Math.min(1, gAcc);
    }
    if (ctx.seedBoost?.seedArtistSimMap) {
      for (const aid of artistIds) {
        const sSim = ctx.seedBoost.seedArtistSimMap.get(aid) ?? 0;
        if (sSim > graphScore) {
          graphScore = Math.min(1, sSim);
        }
      }
    }

    // 5. Audio / mood / vibe score.
    let audioScore = 0;
    let matchedMoodLabel: string | null = null;
    const trackMoodSet = new Set<string>([
      ...splitCompoundTags(row.mood),
      ...(audioFeatures?.moodTags ?? []),
      ...tags,
    ]);

    if (audioFeatures?.energy !== null && audioFeatures?.energy !== undefined) {
      const spread = Math.max(0.18, ctx.profile.energyPreference.std ?? 0.24);
      const diff = audioFeatures.energy - targetEnergy;
      audioScore += Math.exp(-(diff * diff) / (2 * spread * spread)) * 0.65;
    }

    const refBpm = ctx.seedBoost?.seedBpm ?? ctx.profile.energyPreference.bpmMean;
    if (refBpm && audioFeatures?.bpm) {
      const bpmDiff = Math.abs(audioFeatures.bpm - refBpm);
      // Treat half-time / double-time BPM as harmonically compatible.
      const harmonicDiff = Math.min(
        bpmDiff,
        Math.abs(audioFeatures.bpm * 2 - refBpm),
        Math.abs(audioFeatures.bpm * 0.5 - refBpm)
      );
      audioScore += Math.exp(-(harmonicDiff * harmonicDiff) / (2 * 22 * 22)) * 0.25;
    }

    if (requestedMoodTokens && requestedMoodTokens.size > 0) {
      let moodHit = false;
      for (const mt of requestedMoodTokens) {
        if (trackMoodSet.has(mt)) {
          moodHit = true;
          matchedMoodLabel = mt;
          break;
        }
      }
      if (moodHit) {
        audioScore += 0.45;
      } else if (audioFeatures?.energy !== null && audioFeatures?.energy !== undefined) {
        const hint = moodEnergyHint(ctx.mood ?? '');
        if (hint !== null && Math.abs(audioFeatures.energy - hint) <= 0.18) {
          audioScore += 0.2;
          matchedMoodLabel = ctx.mood ?? null;
        } else {
          audioScore -= 0.25;
        }
      } else {
        audioScore -= 0.2;
      }
    } else {
      for (const pm of preferredMoodSet) {
        if (trackMoodSet.has(pm)) {
          audioScore += 0.2;
          matchedMoodLabel = pm;
          break;
        }
      }
      for (const m of trackMoodSet) {
        const mw = moodWeightMap.get(m) ?? 0;
        if (mw > 0.25) {
          audioScore += mw * 0.15;
          if (!matchedMoodLabel) matchedMoodLabel = m;
          break;
        }
      }
    }
    audioScore = Math.max(-0.3, Math.min(1, audioScore));

    // 6. Time-of-day contextual boost.
    let timeContextBoost = 0;
    let timeHit = false;
    for (const g of tags) {
      if (hourlyGenreSet.has(g) || hourlyMoodSet.has(g)) {
        timeContextBoost += 0.5;
        timeHit = true;
        break;
      }
    }
    if (
      audioFeatures?.energy !== null &&
      audioFeatures?.energy !== undefined &&
      hourlyBucket.avgEnergy !== null
    ) {
      const diff = Math.abs(audioFeatures.energy - hourlyBucket.avgEnergy);
      timeContextBoost += Math.max(0, 0.5 - diff);
    }
    timeContextBoost = Math.min(1, timeContextBoost);

    // 7. Novelty, rediscovery & fresh-arrival boost.
    const daysSinceLastPlay =
      userStats.lastPlayedMs > 0 ? Math.max(0, (nowMs - userStats.lastPlayedMs) / DAY_MS) : null;
    const createdMs = Date.parse(row.created_at);
    const daysSinceAdded = Number.isFinite(createdMs)
      ? Math.max(0, (nowMs - createdMs) / DAY_MS)
      : 999;

    let noveltyBoost = 0;
    if (userStats.playCount === 0 && !row.is_liked) {
      noveltyBoost += 0.28 * ctx.weights.explorationWeight;
    } else if (daysSinceLastPlay !== null && daysSinceLastPlay >= 30 && rawAffinity > 0.5) {
      noveltyBoost += 0.22 * (0.4 + 0.6 * ctx.weights.explorationWeight);
    }
    if (daysSinceAdded <= 14) {
      noveltyBoost += 0.16 * (1 - daysSinceAdded / 15);
    }

    // 8. Community popularity prior.
    const popularityPrior =
      globalStats.popularityScore * 0.65 + globalStats.recentTrendScore * 0.35;

    // 9. Radio seed boost (when scoring inside radio mode).
    let radioSeedBonus = 0;
    if (ctx.seedBoost) {
      const sharesSeedArtist =
        ctx.seedBoost.seedArtistIds !== undefined &&
        artistIds.some((aid) => ctx.seedBoost!.seedArtistIds!.has(aid));
      if (sharesSeedArtist) {
        radioSeedBonus += 0.42;
      }
      if (ctx.seedBoost.seedAlbumId && row.album_id === ctx.seedBoost.seedAlbumId) {
        radioSeedBonus += 0.18;
      }
      if (ctx.seedBoost.seedTags && ctx.seedBoost.seedTags.size > 0) {
        let overlap = 0;
        for (const t of tags) {
          if (ctx.seedBoost.seedTags.has(t)) overlap++;
        }
        if (overlap > 0) {
          radioSeedBonus += Math.min(0.28, overlap * 0.12);
        }
      }
      contentScore = Math.min(1, contentScore + radioSeedBonus * 0.5);
    }

    // 10. Cooldown penalty (exponential over recCooldownHours + recent artist spacing).
    let cooldownPenalty = 0;
    if (userStats.lastPlayedMs > 0 && ctx.weights.cooldownHours > 0) {
      const hoursSince = Math.max(0, (nowMs - userStats.lastPlayedMs) / HOUR_MS);
      if (hoursSince < ctx.weights.cooldownHours * 1.5) {
        cooldownPenalty += 0.72 * Math.exp(-hoursSince / Math.max(0.5, ctx.weights.cooldownHours * 0.45));
      }
    }
    if (liveSession.recentTracks.has(row.id)) {
      cooldownPenalty = Math.max(cooldownPenalty, 0.78);
    } else if (artistIds.some((aid) => liveSession.recentArtists.has(aid))) {
      cooldownPenalty += 0.12;
    }

    // 11. Skip penalty (long-term skip imbalance + live session skip suppression).
    let skipPenalty = 0;
    if (userStats.fastSkipCount > 0 || userStats.skipCount > userStats.completeCount) {
      skipPenalty += Math.min(
        0.95,
        userStats.fastSkipCount * 0.30 + Math.max(0, userStats.skipCount - userStats.completeCount) * 0.18
      );
    }
    if (liveSession.skippedTracks.has(row.id)) {
      skipPenalty += 0.65;
    } else {
      let maxArtSkips = 0;
      for (const aid of artistIds) {
        maxArtSkips = Math.max(maxArtSkips, liveSession.skippedArtistCounts.get(aid) ?? 0);
      }
      if (maxArtSkips >= 2) {
        skipPenalty += 0.25;
      }
    }

    // 12. Explicit negative feedback soft penalties (hide already hard-excluded above).
    let feedbackPenalty = 0;
    const tFb = feedback.trackPenalty.get(row.id);
    if (tFb === 'dislike') feedbackPenalty += 1.25;
    else if (tFb === 'less_like_this') feedbackPenalty += 0.55;

    for (const aid of artistIds) {
      const aFb = feedback.artistPenalty.get(aid);
      if (aFb === 'dislike') feedbackPenalty = Math.max(feedbackPenalty, 0.95);
      else if (aFb === 'less_like_this') feedbackPenalty = Math.max(feedbackPenalty, 0.45);
    }
    for (const t of tags) {
      const gFb = feedback.genrePenalty.get(t);
      if (gFb === 'dislike') feedbackPenalty += 0.40;
      else if (gFb === 'less_like_this') feedbackPenalty += 0.25;
    }

    // 13. Deterministic daily exploration jitter.
    const jitterUnit = seededUnitFloat(`${ctx.userId}:${ctx.dateSeed}:${row.id}`) - 0.5;
    const explorationJitter = jitterUnit * 0.16 * (0.25 + ctx.weights.explorationWeight);

    // Final calibrated total score.
    let total: number;
    if (ctx.profile.isColdStart && !ctx.seedBoost) {
      const qualityBonus = globalStats.completionRate * 0.15;
      total =
        popularityPrior * 0.50 +
        noveltyBoost * 0.85 +
        audioScore * 0.18 +
        timeContextBoost * 0.10 +
        qualityBonus +
        explorationJitter * 1.4 -
        cooldownPenalty -
        skipPenalty -
        feedbackPenalty;
    } else {
      const familiarFactor = 1 - 0.52 * ctx.weights.explorationWeight;
      total =
        userAffinity * (0.38 * familiarFactor) +
        cfScore * ctx.weights.cfWeight +
        contentScore * ctx.weights.contentWeight +
        graphScore * ctx.weights.graphWeight +
        audioScore * ctx.weights.audioWeight +
        radioSeedBonus * 0.65 +
        timeContextBoost * 0.12 +
        noveltyBoost +
        popularityPrior * 0.12 +
        explorationJitter -
        cooldownPenalty -
        skipPenalty -
        feedbackPenalty;
    }

    const breakdown: ScoreBreakdown = {
      total: Number(total.toFixed(4)),
      userAffinity: Number(userAffinity.toFixed(4)),
      cfScore: Number(cfScore.toFixed(4)),
      contentScore: Number(contentScore.toFixed(4)),
      graphScore: Number(graphScore.toFixed(4)),
      audioScore: Number(audioScore.toFixed(4)),
      timeContextBoost: Number(timeContextBoost.toFixed(4)),
      noveltyBoost: Number(noveltyBoost.toFixed(4)),
      popularityPrior: Number(popularityPrior.toFixed(4)),
      cooldownPenalty: Number(cooldownPenalty.toFixed(4)),
      skipPenalty: Number(skipPenalty.toFixed(4)),
      feedbackPenalty: Number(feedbackPenalty.toFixed(4)),
      diversityPenalty: 0,
      explorationJitter: Number(explorationJitter.toFixed(4)),
    };

    const explanation = deriveExplanation({
      cand,
      breakdown,
      isColdStart: ctx.profile.isColdStart,
      bestTag: bestTagMatch?.tag ?? tags[0] ?? null,
      matchedMood: matchedMoodLabel,
      timeHit,
      timeBucket: ctx.timeBucket,
      daysSinceLastPlay,
      daysSinceAdded,
      topGraphSeed,
      seedBoost: ctx.seedBoost,
    });

    scored.push({
      candidate: cand,
      breakdown,
      reason: explanation.reason,
      reasonCode: explanation.reasonCode,
      reasonMeta: explanation.reasonMeta,
    });
  }

  scored.sort(
    (a, b) =>
      b.breakdown.total - a.breakdown.total ||
      b.candidate.globalStats.popularityScore - a.candidate.globalStats.popularityScore ||
      a.candidate.row.id.localeCompare(b.candidate.row.id)
  );

  return { scored, filteredByFeedbackCount };
}

function titleCase(str: string): string {
  return str.replace(/\b\w/g, (c) => c.toUpperCase());
}

function deriveExplanation(args: {
  cand: HydratedCandidate;
  breakdown: ScoreBreakdown;
  isColdStart: boolean;
  bestTag: string | null;
  matchedMood: string | null;
  timeHit: boolean;
  timeBucket: TimeBucket;
  daysSinceLastPlay: number | null;
  daysSinceAdded: number;
  topGraphSeed: { seedArtistId: string; seedArtistName: string; score: number } | null;
  seedBoost?: ScoringContext['seedBoost'];
}): { reason: string; reasonCode: RecReasonCode; reasonMeta?: RecReasonMeta } {
  const { cand, breakdown, isColdStart, bestTag, matchedMood, timeHit, timeBucket, daysSinceLastPlay, daysSinceAdded, topGraphSeed, seedBoost } = args;

  if (seedBoost) {
    if (seedBoost.seedTrackId && cand.cfMatches.some((m) => m.seedTrackId === seedBoost.seedTrackId)) {
      return {
        reason: seedBoost.seedTitle ? `Often played with ${seedBoost.seedTitle}` : 'Matches your radio seed',
        reasonCode: 'session_coplay',
        reasonMeta: { seedTrackId: seedBoost.seedTrackId, seedTrackTitle: seedBoost.seedTitle },
      };
    }
    if (seedBoost.seedArtistName) {
      return {
        reason: `Radio match for ${seedBoost.seedArtistName}`,
        reasonCode: 'radio_seed_match',
        reasonMeta: { seedArtistName: seedBoost.seedArtistName },
      };
    }
  }

  if (isColdStart) {
    if (cand.globalStats.recentTrendScore >= 0.25) {
      return {
        reason: 'Trending across listeners',
        reasonCode: 'household_trending',
        reasonMeta: { listenerCount: cand.globalStats.uniqueListeners },
      };
    }
    if (daysSinceAdded <= 14 && cand.globalStats.popularityScore < 0.2) {
      return {
        reason: 'Recently added to your library',
        reasonCode: 'fresh_in_library',
      };
    }
    return {
      reason: 'Popular in your library',
      reasonCode: 'cold_start_popular',
      reasonMeta: { listenerCount: cand.globalStats.uniqueListeners },
    };
  }

  if (cand.isRediscoveryCandidate && daysSinceLastPlay !== null && daysSinceLastPlay >= 21) {
    return {
      reason: 'Rediscover a past favorite',
      reasonCode: 'rediscover',
      reasonMeta: { daysSinceLastPlay: Math.round(daysSinceLastPlay) },
    };
  }

  const topCf = cand.cfMatches[0];
  if (topCf && breakdown.cfScore >= 0.22 && breakdown.cfScore >= breakdown.graphScore) {
    if (topCf.playlistScore > topCf.coplayScore && topCf.playlistScore > 0.1) {
      return {
        reason: `Appears in playlists with ${topCf.seedTrackTitle}`,
        reasonCode: 'playlist_cooccurrence',
        reasonMeta: {
          seedTrackId: topCf.seedTrackId,
          seedTrackTitle: topCf.seedTrackTitle,
          similarity: topCf.score,
        },
      };
    }
    return {
      reason: `Because you listened to ${topCf.seedTrackTitle}`,
      reasonCode: 'because_you_listened',
      reasonMeta: {
        seedTrackId: topCf.seedTrackId,
        seedTrackTitle: topCf.seedTrackTitle,
        similarity: topCf.score,
      },
    };
  }

  if (topGraphSeed && breakdown.graphScore >= 0.25) {
    return {
      reason: `Similar to ${topGraphSeed.seedArtistName}`,
      reasonCode: 'similar_artist',
      reasonMeta: {
        seedArtistId: topGraphSeed.seedArtistId,
        seedArtistName: topGraphSeed.seedArtistName,
        similarity: topGraphSeed.score,
      },
    };
  }

  if (matchedMood && breakdown.audioScore >= 0.35) {
    return {
      reason: `Matches your ${titleCase(matchedMood.replace(/[_-]+/g, ' '))} vibe`,
      reasonCode: 'audio_vibe_match',
      reasonMeta: { mood: matchedMood },
    };
  }

  if (timeHit && breakdown.timeContextBoost >= 0.45) {
    return {
      reason: `Great for ${timeBucket} listening`,
      reasonCode: 'time_of_day',
      reasonMeta: { timeBucket },
    };
  }

  if (cand.row.is_liked && breakdown.userAffinity >= 0.35) {
    return {
      reason: 'One of your liked favorites',
      reasonCode: 'because_you_liked',
    };
  }

  if (bestTag && breakdown.contentScore >= 0.2) {
    return {
      reason: `Matches your ${titleCase(bestTag)} taste`,
      reasonCode: 'top_genre',
      reasonMeta: { tag: bestTag, genre: bestTag },
    };
  }

  if (cand.globalStats.recentTrendScore >= 0.3) {
    return {
      reason: 'Trending across listeners',
      reasonCode: 'household_trending',
      reasonMeta: { listenerCount: cand.globalStats.uniqueListeners },
    };
  }

  if (daysSinceAdded <= 14) {
    return {
      reason: 'Fresh arrival in your library',
      reasonCode: 'fresh_in_library',
    };
  }

  return {
    reason: 'Picked for your library taste',
    reasonCode: 'collaborative_filtering',
  };
}

export interface DiversifyOptions {
  limit: number;
  diversityStrength: number;
  maxConsecutiveArtist?: number;
  maxPerArtist?: number;
  maxPerAlbum?: number;
  paceEnergy?: boolean;
}

function sharesAnyArtist(a: readonly string[], b: readonly string[]): boolean {
  for (const x of a) {
    if (b.includes(x)) return true;
  }
  return false;
}

function candidateSimilarity(a: HydratedCandidate, b: HydratedCandidate): number {
  let sim = 0;
  if (sharesAnyArtist(a.artistIds, b.artistIds)) sim += 0.55;
  if (a.row.album_id === b.row.album_id) sim += 0.35;
  if (a.tags.length > 0 && b.tags.length > 0) {
    let inter = 0;
    const bSet = new Set(b.tags.slice(0, 6));
    const aSlice = a.tags.slice(0, 6);
    for (const t of aSlice) if (bSet.has(t)) inter++;
    const union = aSlice.length + bSet.size - inter;
    if (union > 0) sim += 0.22 * (inter / union);
  }
  if (
    a.audioFeatures?.tempoBucket &&
    b.audioFeatures?.tempoBucket &&
    a.audioFeatures.tempoBucket === b.audioFeatures.tempoBucket
  ) {
    sim += 0.08;
  }
  return Math.min(1, sim);
}

/**
 * Stage 3: Collab-aware MMR diversity reranking + optional smooth energy/BPM wave pacing.
 */
export function diversifyAndPace(
  scored: ScoredCandidate[],
  opts: DiversifyOptions
): ScoredCandidate[] {
  const limit = Math.max(0, opts.limit);
  if (limit === 0 || scored.length === 0) return [];

  const maxConsecutiveArtist = opts.maxConsecutiveArtist ?? 1;
  const maxPerArtist = opts.maxPerArtist ?? Math.max(2, Math.ceil(limit * 0.25));
  const maxPerAlbum = opts.maxPerAlbum ?? Math.max(2, Math.ceil(limit * 0.25));
  const diversityStrength = Math.max(0, Math.min(0.85, opts.diversityStrength));

  // Consider top bounded slice for MMR so even large candidate pools stay <2ms.
  const pool = scored.slice(0, Math.min(scored.length, Math.max(limit * 6, 120)));
  const maxScore = pool[0]?.breakdown.total ?? 1;
  const minScore = pool[pool.length - 1]?.breakdown.total ?? 0;
  const span = Math.max(0.25, maxScore - minScore);

  const selected: ScoredCandidate[] = [];
  const used = new Set<number>();
  const artistCounts = new Map<string, number>();
  const albumCounts = new Map<string, number>();

  const violatesConsecutive = (cand: HydratedCandidate): boolean => {
    if (selected.length === 0 || maxConsecutiveArtist <= 0) return false;
    // Count how many consecutive tail items share any artist with cand.
    let streak = 0;
    for (let i = selected.length - 1; i >= 0; i--) {
      if (sharesAnyArtist(selected[i]!.candidate.artistIds, cand.artistIds)) {
        streak++;
      } else {
        break;
      }
    }
    return streak >= maxConsecutiveArtist;
  };

  const violatesCaps = (cand: HydratedCandidate): boolean => {
    if ((albumCounts.get(cand.row.album_id) ?? 0) >= maxPerAlbum) return true;
    for (const aid of cand.artistIds) {
      if ((artistCounts.get(aid) ?? 0) >= maxPerArtist) return true;
    }
    return false;
  };

  while (selected.length < limit && used.size < pool.length) {
    let bestIdx = -1;
    let bestMmr = -Infinity;
    let bestPenalty = 0;

    // Pass 1: strict caps + consecutive artist constraint. Pass 2: relax caps if pool exhausted.
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < pool.length; i++) {
        if (used.has(i)) continue;
        const item = pool[i]!;
        if (pass === 0 && (violatesCaps(item.candidate) || violatesConsecutive(item.candidate))) {
          continue;
        }
        if (pass === 1 && violatesConsecutive(item.candidate)) {
          continue;
        }

        const normRel = (item.breakdown.total - minScore) / span;
        let maxSim = 0;
        const lookbackStart = Math.max(0, selected.length - 12);
        for (let j = lookbackStart; j < selected.length; j++) {
          const recencyBias = j === selected.length - 1 ? 1.15 : 1.0;
          const sim = candidateSimilarity(item.candidate, selected[j]!.candidate) * recencyBias;
          if (sim > maxSim) maxSim = sim;
        }

        const divPenalty = diversityStrength * Math.min(1, maxSim);
        const mmr = (1 - diversityStrength * 0.65) * normRel - divPenalty;
        if (mmr > bestMmr) {
          bestMmr = mmr;
          bestIdx = i;
          bestPenalty = divPenalty;
        }
      }
      if (bestIdx !== -1) break;
    }

    if (bestIdx === -1) {
      // Absolute fallback: pick next highest-scoring unused item.
      for (let i = 0; i < pool.length; i++) {
        if (!used.has(i)) {
          bestIdx = i;
          break;
        }
      }
    }
    if (bestIdx === -1) break;

    used.add(bestIdx);
    const chosen = pool[bestIdx]!;
    const updatedBreakdown: ScoreBreakdown = {
      ...chosen.breakdown,
      diversityPenalty: Number(bestPenalty.toFixed(4)),
    };
    selected.push({ ...chosen, breakdown: updatedBreakdown });

    albumCounts.set(chosen.candidate.row.album_id, (albumCounts.get(chosen.candidate.row.album_id) ?? 0) + 1);
    for (const aid of chosen.candidate.artistIds) {
      artistCounts.set(aid, (artistCounts.get(aid) ?? 0) + 1);
    }
  }

  if (opts.paceEnergy && selected.length >= 5) {
    return paceSmoothWave(selected, maxConsecutiveArtist);
  }
  return selected;
}

/**
 * Gently paces mixes/radio so adjacent tracks transition smoothly in energy/BPM
 * without violating artist spacing or burying the top hook track.
 */
function paceSmoothWave(items: ScoredCandidate[], maxConsecutiveArtist: number): ScoredCandidate[] {
  const withEnergy = items.filter((x) => x.candidate.audioFeatures?.energy !== null && x.candidate.audioFeatures?.energy !== undefined);
  if (withEnergy.length < 3) return items;

  const remaining = [...items];
  const paced: ScoredCandidate[] = [remaining.shift()!]; // Keep strongest opener first.

  while (remaining.length > 0) {
    const prev = paced[paced.length - 1]!;
    const prevEnergy = prev.candidate.audioFeatures?.energy ?? 0.5;
    const prevBpm = prev.candidate.audioFeatures?.bpm ?? null;
    // Gentle arc target: lift slightly through first 60%, settle gracefully toward end.
    const progress = paced.length / items.length;
    const arcBias = progress < 0.6 ? 0.04 : -0.04;
    const desiredEnergy = Math.max(0.15, Math.min(0.9, prevEnergy + arcBias));

    let bestIdx = 0;
    let bestCost = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i]!;
      let streak = 0;
      for (let k = paced.length - 1; k >= 0; k--) {
        if (sharesAnyArtist(paced[k]!.candidate.artistIds, cand.candidate.artistIds)) streak++;
        else break;
      }
      const artistPenalty = streak >= maxConsecutiveArtist ? 2.0 : 0;

      const cEnergy = cand.candidate.audioFeatures?.energy ?? desiredEnergy;
      const energyJump = Math.abs(cEnergy - desiredEnergy);

      let bpmJump = 0;
      const cBpm = cand.candidate.audioFeatures?.bpm ?? null;
      if (prevBpm && cBpm) {
        const minDiff = Math.min(
          Math.abs(cBpm - prevBpm),
          Math.abs(cBpm * 2 - prevBpm),
          Math.abs(cBpm * 0.5 - prevBpm)
        );
        bpmJump = Math.min(0.4, minDiff / 120);
      }

      // Preserve relevance ordering gently (penalize jumping far down the ranked list).
      const rankDrift = (i / Math.max(1, remaining.length)) * 0.25;
      const cost = energyJump * 0.65 + bpmJump * 0.25 + rankDrift + artistPenalty;
      if (cost < bestCost) {
        bestCost = cost;
        bestIdx = i;
      }
    }

    paced.push(remaining.splice(bestIdx, 1)[0]!);
  }

  return paced;
}

export function formatScoredTrack(item: ScoredCandidate): RecommendedTrackDto {
  const base = formatTrack(item.candidate.row);
  const dto: RecommendedTrackDto = {
    ...base,
    reason: item.reason,
    reasonCode: item.reasonCode,
    recScore: item.breakdown.total,
  };
  if (item.reasonMeta) {
    dto.reasonMeta = item.reasonMeta;
  }
  if (item.candidate.audioFeatures) {
    dto.audioFeatures = item.candidate.audioFeatures;
  }
  return dto;
}

export function resolveLocalHour(
  explicitHour: number | undefined,
  timezoneOffsetMin: number
): { localHour: number; timeBucket: TimeBucket } {
  const hour =
    explicitHour !== undefined && Number.isFinite(explicitHour)
      ? ((Math.trunc(explicitHour) % 24) + 24) % 24
      : new Date(Date.now() + timezoneOffsetMin * 60_000).getUTCHours();
  return { localHour: hour, timeBucket: hourToTimeBucket(hour) };
}
