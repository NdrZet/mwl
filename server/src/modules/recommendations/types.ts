import type { ExternalArtistDto } from '../discover/service';
import type { formatExternalAsUnifiedTrack, formatTrack } from '../library/router';

export type BaseTrackDto = ReturnType<typeof formatTrack>;
export type BaseExternalUnifiedTrackDto = ReturnType<typeof formatExternalAsUnifiedTrack>;

export type RecPresetName = 'balanced' | 'discovery' | 'familiar' | 'community';

export interface RecPresetWeights {
  recExplorationWeight: number;
  recDiversityStrength: number;
  recCfWeight: number;
  recContentWeight: number;
  recGraphWeight: number;
  recAudioWeight: number;
  recCooldownHours: number;
  recExternalSlotRatio: number;
}

export const REC_PRESETS: Readonly<Record<RecPresetName, Readonly<RecPresetWeights>>> = {
  balanced: {
    recExplorationWeight: 0.35,
    recDiversityStrength: 0.45,
    recCfWeight: 0.35,
    recContentWeight: 0.30,
    recGraphWeight: 0.20,
    recAudioWeight: 0.15,
    recCooldownHours: 6,
    recExternalSlotRatio: 0.20,
  },
  discovery: {
    recExplorationWeight: 0.65,
    recDiversityStrength: 0.65,
    recCfWeight: 0.25,
    recContentWeight: 0.30,
    recGraphWeight: 0.30,
    recAudioWeight: 0.15,
    recCooldownHours: 24,
    recExternalSlotRatio: 0.35,
  },
  familiar: {
    recExplorationWeight: 0.15,
    recDiversityStrength: 0.25,
    recCfWeight: 0.40,
    recContentWeight: 0.35,
    recGraphWeight: 0.10,
    recAudioWeight: 0.15,
    recCooldownHours: 2,
    recExternalSlotRatio: 0.10,
  },
  community: {
    recExplorationWeight: 0.40,
    recDiversityStrength: 0.50,
    recCfWeight: 0.55,
    recContentWeight: 0.20,
    recGraphWeight: 0.15,
    recAudioWeight: 0.10,
    recCooldownHours: 8,
    recExternalSlotRatio: 0.15,
  },
};

export type TempoBucket = 'slow' | 'mid' | 'upbeat' | 'fast';
export type TimeBucket = 'morning' | 'afternoon' | 'evening' | 'night';

export type RecReasonCode =
  | 'because_you_listened'
  | 'because_you_liked'
  | 'similar_artist'
  | 'collaborative_filtering'
  | 'session_coplay'
  | 'playlist_cooccurrence'
  | 'top_genre'
  | 'shared_tags'
  | 'audio_vibe_match'
  | 'time_of_day'
  | 'rediscover'
  | 'fresh_in_library'
  | 'household_trending'
  | 'external_related'
  | 'external_trending'
  | 'cold_start_popular'
  | 'radio_seed_match';

export interface RecReasonMeta {
  seedTrackId?: string;
  seedTrackTitle?: string;
  seedArtistId?: string;
  seedArtistName?: string;
  tag?: string;
  genre?: string;
  mood?: string;
  timeBucket?: TimeBucket;
  similarity?: number;
  listenerCount?: number;
  daysSinceLastPlay?: number;
  source?: string;
}

export interface ScoreBreakdown {
  total: number;
  userAffinity: number;
  cfScore: number;
  contentScore: number;
  graphScore: number;
  audioScore: number;
  timeContextBoost: number;
  noveltyBoost: number;
  popularityPrior: number;
  cooldownPenalty: number;
  skipPenalty: number;
  feedbackPenalty: number;
  diversityPenalty: number;
  explorationJitter: number;
}

export interface AudioFeatureSummary {
  lufs: number | null;
  lra: number | null;
  truePeakDb: number | null;
  bpm: number | null;
  musicalKey: string | null;
  energy: number | null;
  chill: number | null;
  tempoBucket: TempoBucket | null;
  moodTags: string[];
  source: string;
}

/**
 * Strictly backward-compatible TrackDto with additive optional recommendation fields.
 * Existing Windows (System.Text.Json) and Android (kotlinx.serialization ignoreUnknownKeys)
 * clients ignore new optional properties; never emit null for non-nullable legacy primitives.
 */
export type RecommendedTrackDto = BaseTrackDto & {
  reason?: string;
  reasonCode?: RecReasonCode;
  reasonMeta?: RecReasonMeta;
  recScore?: number;
  audioFeatures?: AudioFeatureSummary;
};

export type RecommendedExternalTrackDto = BaseExternalUnifiedTrackDto & {
  reason?: string;
  reasonCode?: RecReasonCode;
  reasonMeta?: RecReasonMeta;
  recScore?: number;
};

export interface ArtistSummaryDto {
  id: string;
  name: string;
  thumbUrl: string | null;
  bannerUrl: string | null;
  genre: string | null;
  albumCount: number;
  trackCount: number;
  updatedAt: string;
  coverHash: string | null;
}

export type SimilarLocalArtistDto = ArtistSummaryDto & {
  similarityScore?: number;
  reason?: string;
  reasonCode?: RecReasonCode;
  reasonMeta?: RecReasonMeta;
  sharedTracks?: number;
  sharedTags?: string[];
};

export type SimilarExternalArtistDto = ExternalArtistDto & {
  similarityScore?: number;
  reason?: string;
  source?: string;
};

export type MixKind =
  | 'daily_mix'
  | 'favorites'
  | 'discovery'
  | 'genre'
  | 'recent'
  | 'rediscover'
  | 'mood'
  | 'time_of_day'
  | 'era'
  | 'artist_focus'
  | 'community';

/**
 * Backward-compatible MixCardDto.
 * Always populate full `tracks` alongside `trackIds` (Windows requires embedded tracks[]).
 */
export interface MixCardDto {
  id: string;
  title: string;
  subtitle: string;
  kind: MixKind | (string & {});
  accentColor: string;
  coverHash: string | null;
  coverUrl: string | null;
  trackIds: string[];
  tracks: RecommendedTrackDto[];
  description?: string;
  reason?: string;
  reasonCode?: RecReasonCode;
  reasonMeta?: RecReasonMeta;
  generatedAt?: string;
  seedArtistIds?: string[];
  seedTags?: string[];
  mood?: string;
  energyRange?: [number, number];
  totalDurationSec?: number;
  trackCount?: number;
}

export interface BecauseYouListenedToDto {
  seedArtist: ArtistSummaryDto | null;
  seedTrack: RecommendedTrackDto | null;
  tracks: RecommendedTrackDto[];
  reason?: string;
  reasonCode?: RecReasonCode;
}

export type RecShelfKind =
  | 'quick_picks'
  | 'recently_played'
  | 'recommended'
  | 'because_you_listened'
  | 'rediscover'
  | 'fresh_picks'
  | 'time_of_day'
  | 'mood'
  | 'household_trending'
  | 'deep_cuts'
  | 'discover_online'
  | 'mixes'
  | 'artists';

export interface RecShelfDto {
  id: string;
  title: string;
  subtitle?: string;
  kind: RecShelfKind;
  reason?: string;
  reasonCode?: RecReasonCode;
  reasonMeta?: RecReasonMeta;
  tracks?: RecommendedTrackDto[];
  externalTracks?: RecommendedExternalTrackDto[];
  mixes?: MixCardDto[];
  artists?: ArtistSummaryDto[];
}

export interface HomeResponseMeta {
  generatedAt: string;
  cached: boolean;
  profileVersion: number;
  preset: RecPresetName;
  activeMood: string | null;
  localHour: number;
  timeBucket: TimeBucket;
  candidateCount: number;
  coldStart: boolean;
  externalIncluded: boolean;
}

/**
 * Strictly preserves all 7 legacy top-level keys (arrays non-null; becauseYouListenedTo nullable)
 * plus additive optional v2 fields.
 */
export interface HomeRecommendationsResponse {
  quickPicks: RecommendedTrackDto[];
  recentlyPlayed: RecommendedTrackDto[];
  madeForYou: MixCardDto[];
  recommendedTracks: RecommendedTrackDto[];
  becauseYouListenedTo: BecauseYouListenedToDto | null;
  topArtists: ArtistSummaryDto[];
  discoverOnline: RecommendedExternalTrackDto[];
  shelves?: RecShelfDto[];
  becauseYouListenedToShelves?: BecauseYouListenedToDto[];
  meta?: HomeResponseMeta;
}

export type RadioSeedType = 'track' | 'artist' | 'mix' | 'mood' | 'external' | 'none';

export interface RadioSeedDto {
  type: RadioSeedType;
  id: string | null;
  title: string;
  subtitle?: string | null;
  provider?: 'deezer' | 'itunes' | null;
  externalId?: string | null;
}

export interface RadioResponseMeta {
  generatedAt: string;
  seedType: RadioSeedType;
  mood: string | null;
  energyTarget: number | null;
  localCount: number;
  externalCount: number;
  excludedCount: number;
}

export interface RadioRecommendationsResponse {
  seed: RadioSeedDto;
  tracks: Array<RecommendedTrackDto | RecommendedExternalTrackDto>;
  sessionToken?: string;
  hasMore?: boolean;
  meta?: RadioResponseMeta;
}

export interface SimilarArtistsResponse {
  local: SimilarLocalArtistDto[];
  external: SimilarExternalArtistDto[];
  meta?: {
    artistId: string;
    artistName: string;
    generatedAt: string;
    externalIncluded: boolean;
  };
}

export interface MixDetailResponse extends MixCardDto {
  generatedAt: string;
  canSaveAsPlaylist: boolean;
  seedArtists: ArtistSummaryDto[];
}

export interface SaveMixResponse {
  playlistId: string;
  name: string;
  description: string;
  trackCount: number;
  mixId: string;
  createdAt: string;
}

export interface WeightedEntry {
  id: string;
  label?: string;
  weight: number;
  count?: number;
}

export interface TasteCluster {
  id: string;
  label: string;
  seedArtistIds: string[];
  seedTags: string[];
  centroidEnergy: number | null;
  weight: number;
}

export interface HourlyBucketProfile {
  playShare: number;
  avgEnergy: number | null;
  topGenres: string[];
  topMoods: string[];
}

export interface UserTasteProfile {
  version: number;
  userId: string;
  computedAt: string;
  totalPlays: number;
  totalLikes: number;
  totalPlaylists: number;
  isColdStart: boolean;
  topArtists: WeightedEntry[];
  topGenres: WeightedEntry[];
  topTags: WeightedEntry[];
  topMoods: WeightedEntry[];
  topEras: Array<{ decade: number; weight: number }>;
  topLanguages: WeightedEntry[];
  energyPreference: {
    mean: number | null;
    std: number | null;
    chillMean: number | null;
    bpmMean: number | null;
    bpmStd: number | null;
  };
  hourlyProfile: Record<TimeBucket, HourlyBucketProfile>;
  tasteClusters: TasteCluster[];
  recentArtistIds: string[];
  recentTrackIds: string[];
}

export type FeedbackTargetType = 'track' | 'artist' | 'genre';
export type FeedbackAction = 'dislike' | 'hide' | 'less_like_this';

export interface UserFeedbackInput {
  targetType: FeedbackTargetType;
  targetId: string;
  feedback: FeedbackAction;
  reason?: string | null;
  expiresInDays?: number | null;
}

export interface UserFeedbackItem {
  targetType: FeedbackTargetType;
  targetId: string;
  targetLabel?: string | null;
  feedback: FeedbackAction;
  reason: string | null;
  createdAt: string;
  expiresAt: string | null;
}

export interface UserRecPreferences {
  userId: string;
  explorationWeight: number;
  diversityStrength: number;
  externalRatio: number;
  timezoneOffsetMin: number;
  preferredMoods: string[];
  updatedAt: string;
}

export interface UserRecPreferencesPatch {
  explorationWeight?: number;
  diversityStrength?: number;
  externalRatio?: number;
  timezoneOffsetMin?: number;
  preferredMoods?: string[];
}

export interface HomeRequestOptions {
  includeExternal?: boolean;
  mood?: string;
  energy?: 'low' | 'medium' | 'high';
  localHour?: number;
  timezoneOffsetMin?: number;
  refresh?: boolean;
  explorationWeight?: number;
}

export interface RadioRequestOptions {
  trackId?: string;
  artistId?: string;
  mixId?: string;
  mood?: string;
  seedProvider?: 'deezer' | 'itunes';
  seedExternalId?: string;
  limit?: number;
  includeExternal?: boolean;
  excludeTrackIds?: string[];
  sessionToken?: string;
  energyTarget?: number;
  explorationWeight?: number;
  localHour?: number;
}

export type RecUserEventType =
  | 'impression'
  | 'click'
  | 'play_start'
  | 'play_complete'
  | 'fast_skip'
  | 'save_mix'
  | 'radio_seed'
  | 'dismiss';

export interface RecUserEventInput {
  eventType: RecUserEventType;
  surface: string;
  trackId?: string;
  artistId?: string;
  mixId?: string;
  provider?: 'deezer' | 'itunes';
  externalId?: string;
  position?: number;
  sessionToken?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export type RecJobKind = 'rebuild_index' | 'enrich_metadata' | 'audio_analysis';
export type RecJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface RecJobRecord {
  id: string;
  kind: RecJobKind;
  status: RecJobStatus;
  totalItems: number;
  processedItems: number;
  succeededItems: number;
  failedItems: number;
  message: string | null;
  errorText: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface RecAdminOverview {
  coverage: {
    totalAvailableTracks: number;
    tracksWithGenre: number;
    tracksWithMultiGenre: number;
    tracksWithYear: number;
    tracksWithBpm: number;
    tracksWithAudioFeatures: number;
    tracksWithTags: number;
    tracksWithMbid: number;
    totalActiveArtists: number;
    artistsWithTags: number;
    artistsWithRelations: number;
    artistsWithLocalRelations: number;
  };
  graph: {
    itemSimilarityEdges: number;
    artistSimilarityEdges: number;
    trackStatsRows: number;
    userTrackStatsRows: number;
    userProfilesCount: number;
    dirtyProfilesCount: number;
    activeFeedbackCount: number;
    cachedHomesCount: number;
  };
  enrichment: {
    externalMetadataEnabled: boolean;
    listenBrainzEnabled: boolean;
    lastfmEnabled: boolean;
    lastfmConfigured: boolean;
    audioAnalysisEnabled: boolean;
    ffmpegAvailable: boolean;
    rebuildIntervalMinutes: number;
    homeCacheTtlSec: number;
  };
  activeJobs: RecJobRecord[];
  recentJobs: RecJobRecord[];
  lastIndexRebuildAt: string | null;
  lastEnrichmentAt: string | null;
  lastAudioAnalysisAt: string | null;
}

export interface RecSurfaceMetric {
  surface: string;
  plays: number;
  completed: number;
  skipped: number;
  fastSkipped: number;
  completionRate: number;
  skipRate: number;
  fastSkipRate: number;
  avgListenedSec: number;
}

export interface RecQualityAnalytics {
  days: number;
  totals: {
    plays: number;
    completed: number;
    skipped: number;
    fastSkipped: number;
    externalPlays: number;
    completionRate: number;
    skipRate: number;
    fastSkipRate: number;
    activeUsers: number;
    uniqueTracksPlayed: number;
    catalogCoverageRatio: number;
  };
  bySurface: RecSurfaceMetric[];
  feedbackBreakdown: Array<{
    targetType: FeedbackTargetType;
    feedback: FeedbackAction;
    count: number;
  }>;
  dailyQuality: Array<{
    date: string;
    plays: number;
    completionRate: number;
    skipRate: number;
  }>;
  topEnrichedTags: Array<{
    tag: string;
    trackCount: number;
    artistCount: number;
  }>;
  audioFeatureDistributions: {
    tempoBuckets: Array<{ bucket: string; count: number }>;
    energyHistogram: Array<{ bucket: string; count: number }>;
  };
}

export interface RecInspectRequest {
  userId: string;
  mode?: 'home' | 'radio';
  seedTrackId?: string;
  seedArtistId?: string;
  mood?: string;
  localHour?: number;
  limit?: number;
  includeExternal?: boolean;
}

export interface RecInspectTrackEntry {
  rank: number;
  track: RecommendedTrackDto;
  breakdown: ScoreBreakdown;
  reason: string;
  reasonCode: RecReasonCode;
  reasonMeta?: RecReasonMeta;
  tags: string[];
  audioFeatures: AudioFeatureSummary | null;
}

export interface RecInspectResponse {
  userId: string;
  username: string;
  mode: 'home' | 'radio';
  generatedAt: string;
  profile: UserTasteProfile;
  effectiveWeights: RecPresetWeights & { preset: RecPresetName };
  candidateCount: number;
  filteredByFeedbackCount: number;
  items: RecInspectTrackEntry[];
  mixSummaries: Array<{
    id: string;
    title: string;
    kind: string;
    trackCount: number;
    reason?: string;
  }>;
}

/**
 * Canonical REST route table shared by api-worker and admin-ui-worker.
 *
 * User-facing routes (mounted at /api/v1/recommendations, auth: requireAuth):
 *   GET    /api/v1/recommendations/home
 *          Query: includeExternal?, mood?, energy?, localHour?, tzOffsetMin?, refresh?, explorationWeight?
 *          Res:   HomeRecommendationsResponse (7 legacy keys preserved + shelves, becauseYouListenedToShelves, meta)
 *   GET    /api/v1/recommendations/radio
 *          Query: trackId?, artistId?, mixId?, mood?, seedProvider?, seedExternalId?,
 *                 limit?, includeExternal?, excludeTrackIds?, sessionToken?, energyTarget?, explorationWeight?, localHour?
 *          Res:   RadioRecommendationsResponse (seed, tracks + sessionToken, hasMore, meta)
 *   GET    /api/v1/recommendations/similar-artists/:artistId
 *          Query: limit?, includeExternal?
 *          Res:   SimilarArtistsResponse (local, external + meta)
 *   GET    /api/v1/recommendations/mixes/:mixId
 *          Query: refresh?, localHour?
 *          Res:   MixDetailResponse
 *   POST   /api/v1/recommendations/mixes/:mixId/save
 *          Body:  { name?: string, description?: string }
 *          Res:   201 SaveMixResponse
 *   GET    /api/v1/recommendations/feedback
 *          Query: targetType? ('track' | 'artist' | 'genre')
 *          Res:   { items: UserFeedbackItem[] }
 *   POST   /api/v1/recommendations/feedback
 *          Body:  UserFeedbackInput
 *          Res:   201 { item: UserFeedbackItem }
 *   DELETE /api/v1/recommendations/feedback/:targetType/:targetId
 *          Res:   204
 *   GET    /api/v1/recommendations/preferences
 *          Res:   UserRecPreferences
 *   PATCH  /api/v1/recommendations/preferences
 *          Body:  UserRecPreferencesPatch
 *          Res:   UserRecPreferences
 *   GET    /api/v1/recommendations/profile
 *          Res:   UserTasteProfile
 *   POST   /api/v1/recommendations/events
 *          Body:  RecUserEventInput | { events: RecUserEventInput[] }
 *          Res:   202 { accepted: number }
 *
 * Play telemetry routes (backward-compatible extensions):
 *   POST   /api/v1/me/plays  &  POST /api/v1/user/play-events
 *          Additive optional body fields: playedMs?, sessionId?, localHour?,
 *          provider?, externalId?, artistName?, trackTitle?, genre?
 *
 * Admin routes (mounted at /api/v1/admin/recommendations, auth: requireAuth + requireRole('admin') + requireAdminCsrf):
 *   GET    /api/v1/admin/recommendations/overview                 -> RecAdminOverview
 *   GET    /api/v1/admin/recommendations/analytics?days=30        -> RecQualityAnalytics
 *   POST   /api/v1/admin/recommendations/inspect                  -> Body: RecInspectRequest -> RecInspectResponse
 *   GET    /api/v1/admin/recommendations/jobs?kind=&limit=20      -> { items: RecJobRecord[] }
 *   GET    /api/v1/admin/recommendations/jobs/:jobId              -> RecJobRecord
 *   POST   /api/v1/admin/recommendations/jobs/:jobId/cancel       -> RecJobRecord
 *   POST   /api/v1/admin/recommendations/rebuild-index            -> Body: { force?: boolean } -> 202 RecJobRecord
 *   POST   /api/v1/admin/recommendations/enrich-metadata          -> Body: { limit?: number, force?: boolean, includeTracks?: boolean, includeArtists?: boolean } -> 202 RecJobRecord
 *   POST   /api/v1/admin/recommendations/analyze-audio            -> Body: { limit?: number, force?: boolean } -> 202 RecJobRecord
 *   POST   /api/v1/admin/recommendations/clear-cache              -> Body: { userId?: string, includeExternalCache?: boolean } -> { ok: true, deletedHomeCacheRows: number, deletedExternalCacheRows: number }
 *
 * Admin settings additions (existing GET/PATCH /api/v1/admin/settings):
 *   Returns all ServerSettings fields + slskdApiKeyConfigured: boolean + lastfmConfigured: boolean (never lastfmApiKey).
 */
export const REC_API_ROUTES = {
  user: {
    home: '/api/v1/recommendations/home',
    radio: '/api/v1/recommendations/radio',
    similarArtists: '/api/v1/recommendations/similar-artists/:artistId',
    mixDetail: '/api/v1/recommendations/mixes/:mixId',
    saveMix: '/api/v1/recommendations/mixes/:mixId/save',
    feedbackList: '/api/v1/recommendations/feedback',
    feedbackUpsert: '/api/v1/recommendations/feedback',
    feedbackDelete: '/api/v1/recommendations/feedback/:targetType/:targetId',
    preferencesGet: '/api/v1/recommendations/preferences',
    preferencesPatch: '/api/v1/recommendations/preferences',
    profile: '/api/v1/recommendations/profile',
    events: '/api/v1/recommendations/events',
  },
  admin: {
    overview: '/api/v1/admin/recommendations/overview',
    analytics: '/api/v1/admin/recommendations/analytics',
    inspect: '/api/v1/admin/recommendations/inspect',
    jobsList: '/api/v1/admin/recommendations/jobs',
    jobDetail: '/api/v1/admin/recommendations/jobs/:jobId',
    jobCancel: '/api/v1/admin/recommendations/jobs/:jobId/cancel',
    rebuildIndex: '/api/v1/admin/recommendations/rebuild-index',
    enrichMetadata: '/api/v1/admin/recommendations/enrich-metadata',
    analyzeAudio: '/api/v1/admin/recommendations/analyze-audio',
    clearCache: '/api/v1/admin/recommendations/clear-cache',
    settings: '/api/v1/admin/settings',
  },
} as const;
