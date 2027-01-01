import { SqliteDb } from '../../db/client';
import { normalizeKey } from '../../utils/crypto';
import { ServerSettings } from '../../utils/settings';
import { splitCompoundTags } from './materializer';
import {
  diversifyAndPace,
  expandMoodTokens,
  formatScoredTrack,
  ScoredCandidate,
} from './scoring';
import type {
  ArtistSummaryDto,
  BecauseYouListenedToDto,
  MixCardDto,
  MixKind,
  RecReasonCode,
  RecReasonMeta,
  RecShelfDto,
  TimeBucket,
  UserTasteProfile,
} from './types';

const DAY_MS = 86_400_000;

const DAILY_MIX_COLORS = [
  '#1ED760',
  '#509BF5',
  '#AF2896',
  '#F59B23',
  '#00B8A9',
  '#E13300',
] as const;

const TIME_BUCKET_META: Record<
  TimeBucket,
  { title: string; subtitle: string; color: string; targetEnergy: number }
> = {
  morning: {
    title: 'Morning Boost',
    subtitle: 'Bright, focused cuts to start your day',
    color: '#F59B23',
    targetEnergy: 0.58,
  },
  afternoon: {
    title: 'Afternoon Flow',
    subtitle: 'Upbeat momentum tailored to your taste',
    color: '#1ED760',
    targetEnergy: 0.68,
  },
  evening: {
    title: 'Evening Unwind',
    subtitle: 'Smooth transitions as the day winds down',
    color: '#509BF5',
    targetEnergy: 0.46,
  },
  night: {
    title: 'Late Night Vibe',
    subtitle: 'Atmospheric and chill selections for after hours',
    color: '#7D4B32',
    targetEnergy: 0.28,
  },
};

function titleCase(str: string): string {
  return str.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function loadArtistSummaries(
  db: SqliteDb,
  artistIds: string[]
): Map<string, ArtistSummaryDto> {
  const result = new Map<string, ArtistSummaryDto>();
  const unique = [...new Set(artistIds.filter(Boolean))];
  if (unique.length === 0) return result;

  for (let i = 0; i < unique.length; i += 400) {
    const chunk = unique.slice(i, i + 400);
    const ph = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(`
        SELECT ar.id, ar.name, ar.thumb_url, ar.banner_url, ar.genre, ar.updated_at,
               COUNT(DISTINCT t.album_id) AS album_count,
               COUNT(DISTINCT t.id) AS track_count,
               COALESCE(MAX(al.cover_hash), MAX(t.cover_hash)) AS cover_hash
        FROM artists ar
        JOIN track_artists ta ON ta.artist_id = ar.id
        JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
        LEFT JOIN albums al ON al.id = t.album_id
        WHERE ar.id IN (${ph})
        GROUP BY ar.id
      `)
      .all(...chunk) as Array<{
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

    for (const r of rows) {
      result.set(r.id, {
        id: r.id,
        name: r.name,
        thumbUrl: r.thumb_url,
        bannerUrl: r.banner_url,
        genre: r.genre,
        albumCount: r.album_count,
        trackCount: r.track_count,
        updatedAt: r.updated_at,
        coverHash: r.cover_hash,
      });
    }
  }

  return result;
}

export function buildMixCard(args: {
  id: string;
  title: string;
  subtitle: string;
  kind: MixKind;
  accentColor: string;
  items: ScoredCandidate[];
  generatedAt: string;
  description?: string;
  reason?: string;
  reasonCode?: RecReasonCode;
  reasonMeta?: RecReasonMeta;
  seedArtistIds?: string[];
  seedTags?: string[];
  mood?: string;
}): MixCardDto | null {
  if (args.items.length === 0) return null;
  const formatted = args.items.slice(0, 25).map(formatScoredTrack);
  const coverTrack = formatted.find((t) => Boolean(t.coverHash)) ?? null;
  const coverHash = coverTrack?.coverHash ?? null;
  const coverUrl = coverTrack ? `/api/v1/tracks/${coverTrack.id}/cover` : null;

  let minE = Infinity;
  let maxE = -Infinity;
  let totalDurationSec = 0;
  for (const item of args.items.slice(0, 25)) {
    totalDurationSec += item.candidate.row.duration_sec;
    const e = item.candidate.audioFeatures?.energy;
    if (e !== null && e !== undefined) {
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }
  }

  const card: MixCardDto = {
    id: args.id,
    title: args.title,
    subtitle: args.subtitle,
    kind: args.kind,
    accentColor: args.accentColor,
    coverHash,
    coverUrl,
    trackIds: formatted.map((t) => t.id),
    tracks: formatted,
    generatedAt: args.generatedAt,
    totalDurationSec: Math.round(totalDurationSec),
    trackCount: formatted.length,
  };

  if (args.description) card.description = args.description;
  if (args.reason) card.reason = args.reason;
  if (args.reasonCode) card.reasonCode = args.reasonCode;
  if (args.reasonMeta) card.reasonMeta = args.reasonMeta;
  if (args.seedArtistIds && args.seedArtistIds.length > 0) card.seedArtistIds = args.seedArtistIds;
  if (args.seedTags && args.seedTags.length > 0) card.seedTags = args.seedTags;
  if (args.mood) card.mood = args.mood;
  if (Number.isFinite(minE) && Number.isFinite(maxE)) {
    card.energyRange = [Number(minE.toFixed(2)), Number(maxE.toFixed(2))];
  }

  return card;
}

export interface MixesBuildResult {
  madeForYou: MixCardDto[];
  becauseYouListenedTo: BecauseYouListenedToDto | null;
  becauseYouListenedToShelves: BecauseYouListenedToDto[];
  shelves: RecShelfDto[];
}

export function buildMixesAndShelves(args: {
  db: SqliteDb;
  profile: UserTasteProfile;
  scored: ScoredCandidate[];
  topArtists: ArtistSummaryDto[];
  settings: ServerSettings;
  diversityStrength: number;
  timeBucket: TimeBucket;
  mood?: string;
  generatedAt: string;
}): MixesBuildResult {
  const { db, profile, scored, topArtists, settings, diversityStrength, timeBucket, mood, generatedAt } = args;
  const nowMs = Date.now();
  const cleanPool = scored.filter(
    (s) => s.breakdown.feedbackPenalty < 0.8 && s.breakdown.skipPenalty < 0.75
  );
  const workingPool = cleanPool.length > 0 ? cleanPool : scored;

  const madeForYou: MixCardDto[] = [];
  const usedInDailyMixes = new Set<string>();
  const targetDailyCount = Math.max(1, Math.min(6, settings.recDailyMixCount));

  // Preload artist_similarity neighbors for cluster seed artists so mixes pull coherent related artists.
  const clusterArtistSet = new Set<string>();
  for (const c of profile.tasteClusters.slice(0, targetDailyCount)) {
    for (const aid of c.seedArtistIds) clusterArtistSet.add(aid);
  }
  const clusterNeighborWeights = new Map<string, Map<string, number>>();
  if (clusterArtistSet.size > 0) {
    const ids = [...clusterArtistSet];
    const ph = ids.map(() => '?').join(', ');
    const simRows = db
      .prepare(`
        SELECT artist_id, neighbor_artist_id, score
        FROM artist_similarity
        WHERE artist_id IN (${ph}) AND score >= 0.15
      `)
      .all(...ids) as Array<{ artist_id: string; neighbor_artist_id: string; score: number }>;
    for (const r of simRows) {
      let m = clusterNeighborWeights.get(r.artist_id);
      if (!m) {
        m = new Map();
        clusterNeighborWeights.set(r.artist_id, m);
      }
      m.set(r.neighbor_artist_id, r.score);
    }
  }

  const artistNameLookup = new Map<string, string>();
  for (const a of topArtists) artistNameLookup.set(a.id, a.name);
  for (const a of profile.topArtists) {
    if (a.label) artistNameLookup.set(a.id, a.label);
  }

  // 1. Clustered Daily Mixes 1..N.
  const clusters = profile.tasteClusters.slice(0, targetDailyCount);
  for (let i = 0; i < clusters.length; i++) {
    const cluster = clusters[i]!;
    const seedArtists = new Set(cluster.seedArtistIds);
    const seedTags = new Set(cluster.seedTags);

    const neighborBoost = new Map<string, number>();
    for (const aid of cluster.seedArtistIds) {
      for (const [nid, sc] of clusterNeighborWeights.get(aid) ?? []) {
        neighborBoost.set(nid, Math.max(neighborBoost.get(nid) ?? 0, sc));
      }
    }

    const rankedForCluster = workingPool
      .map((item) => {
        let clusterFit = 0;
        const directArtistMatch = item.candidate.artistIds.some((aid) => seedArtists.has(aid));
        if (directArtistMatch) clusterFit += 0.72;

        let maxNbr = 0;
        for (const aid of item.candidate.artistIds) {
          const nw = neighborBoost.get(aid) ?? 0;
          if (nw > maxNbr) maxNbr = nw;
        }
        clusterFit += maxNbr * 0.42;

        if (seedTags.size > 0) {
          let tagHits = 0;
          for (const t of item.candidate.tags) {
            if (seedTags.has(t)) tagHits++;
          }
          clusterFit += Math.min(0.42, tagHits * 0.18);
        }

        if (
          cluster.centroidEnergy !== null &&
          item.candidate.audioFeatures?.energy !== null &&
          item.candidate.audioFeatures?.energy !== undefined
        ) {
          const diff = Math.abs(item.candidate.audioFeatures.energy - cluster.centroidEnergy);
          clusterFit += Math.max(0, 0.16 - diff * 0.3);
        }

        const dupPenalty = usedInDailyMixes.has(item.candidate.row.id) ? 0.65 : 0;
        const score = item.breakdown.total * 0.55 + clusterFit - dupPenalty;
        return { item, score, clusterFit };
      })
      .filter((x) => x.clusterFit > 0.05 || clusters.length === 1)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.item);

    const mixItems = diversifyAndPace(rankedForCluster, {
      limit: 25,
      diversityStrength: Math.max(0.35, diversityStrength),
      maxConsecutiveArtist: 2,
      maxPerArtist: 4,
      maxPerAlbum: 3,
      paceEnergy: true,
    });

    if (mixItems.length === 0) continue;
    for (const m of mixItems) usedInDailyMixes.add(m.candidate.row.id);

    const subtitleArtists = cluster.seedArtistIds
      .map((aid) => artistNameLookup.get(aid))
      .filter((n): n is string => Boolean(n))
      .slice(0, 3);
    const subtitle =
      subtitleArtists.length > 0
        ? `${subtitleArtists.join(', ')}${cluster.seedTags[0] ? ` • ${titleCase(cluster.seedTags[0])}` : ''}`
        : cluster.label;

    const card = buildMixCard({
      id: `daily-mix-${i + 1}`,
      title: `Daily Mix ${i + 1}`,
      subtitle,
      kind: 'daily_mix',
      accentColor: DAILY_MIX_COLORS[i % DAILY_MIX_COLORS.length]!,
      items: mixItems,
      generatedAt,
      description: `A personalized mix blending ${subtitle} with fresh discoveries.`,
      reason: `Built around ${subtitle}`,
      reasonCode: 'similar_artist',
      reasonMeta: {
        seedArtistId: cluster.seedArtistIds[0],
        seedArtistName: subtitleArtists[0],
        tag: cluster.seedTags[0],
      },
      seedArtistIds: cluster.seedArtistIds,
      seedTags: cluster.seedTags,
    });
    if (card) madeForYou.push(card);
  }

  // Cold-start / sparse-cluster guarantee: always emit at least daily-mix-1 when library has tracks.
  if (madeForYou.length === 0 && workingPool.length > 0) {
    const fallbackDaily = diversifyAndPace(workingPool, {
      limit: 20,
      diversityStrength: Math.max(0.4, diversityStrength),
      maxConsecutiveArtist: 2,
      maxPerArtist: 4,
      maxPerAlbum: 3,
      paceEnergy: true,
    });
    const fallbackSub =
      topArtists.slice(0, 3).map((a) => a.name).join(', ') || 'Curated from your library';
    const card = buildMixCard({
      id: 'daily-mix-1',
      title: 'Daily Mix 1',
      subtitle: fallbackSub,
      kind: 'daily_mix',
      accentColor: DAILY_MIX_COLORS[0],
      items: fallbackDaily,
      generatedAt,
      reason: profile.isColdStart ? 'Popular cuts across your library' : `Based on ${fallbackSub}`,
      reasonCode: profile.isColdStart ? 'cold_start_popular' : 'collaborative_filtering',
    });
    if (card) madeForYou.push(card);
  }

  // 2. Mood Mix (if explicitly filtered) OR Time-of-Day Mix.
  let timeOrMoodItems: ScoredCandidate[] = [];
  if (mood && mood.trim()) {
    const normMood = normalizeKey(mood);
    const displayMood = titleCase(normMood.replace(/[_-]+/g, ' '));
    const moodTokens = expandMoodTokens(mood);
    const moodCandidates = workingPool
      .map((item) => {
        const trackTags = new Set([
          ...item.candidate.tags,
          ...(item.candidate.audioFeatures?.moodTags ?? []),
          ...splitCompoundTags(item.candidate.row.mood),
        ]);
        let hit = 0;
        for (const mt of moodTokens) if (trackTags.has(mt)) hit += 1;
        return { item, score: item.breakdown.total + hit * 0.8 };
      })
      .sort((a, b) => b.score - a.score)
      .map((x) => x.item);

    timeOrMoodItems = diversifyAndPace(moodCandidates, {
      limit: 20,
      diversityStrength,
      maxConsecutiveArtist: 2,
      maxPerArtist: 3,
      paceEnergy: true,
    });

    const card = buildMixCard({
      id: `mood-${encodeURIComponent(normMood)}`,
      title: `${displayMood} Mix`,
      subtitle: `Tailored ${displayMood} atmosphere from your collection`,
      kind: 'mood',
      accentColor: '#00B8A9',
      items: timeOrMoodItems,
      generatedAt,
      reason: `Matched to ${displayMood} mood`,
      reasonCode: 'audio_vibe_match',
      reasonMeta: { mood: normMood },
      mood: normMood,
    });
    if (card) madeForYou.push(card);
  } else {
    const bucketCfg = TIME_BUCKET_META[timeBucket];
    const bucketPref = profile.hourlyProfile[timeBucket];
    const targetE = bucketPref.avgEnergy ?? bucketCfg.targetEnergy;
    const bucketGenres = new Set(bucketPref.topGenres);

    const timeRanked = workingPool
      .map((item) => {
        let boost = item.breakdown.timeContextBoost * 0.45;
        if (item.candidate.audioFeatures?.energy !== null && item.candidate.audioFeatures?.energy !== undefined) {
          boost += Math.max(0, 0.35 - Math.abs(item.candidate.audioFeatures.energy - targetE));
        }
        if (item.candidate.tags.some((t) => bucketGenres.has(t))) {
          boost += 0.25;
        }
        return { item, score: item.breakdown.total * 0.65 + boost };
      })
      .sort((a, b) => b.score - a.score)
      .map((x) => x.item);

    timeOrMoodItems = diversifyAndPace(timeRanked, {
      limit: 20,
      diversityStrength,
      maxConsecutiveArtist: 2,
      maxPerArtist: 3,
      paceEnergy: true,
    });

    const card = buildMixCard({
      id: `time-${timeBucket}`,
      title: bucketCfg.title,
      subtitle: bucketCfg.subtitle,
      kind: 'time_of_day',
      accentColor: bucketCfg.color,
      items: timeOrMoodItems,
      generatedAt,
      reason: `Tuned for ${timeBucket} listening`,
      reasonCode: 'time_of_day',
      reasonMeta: { timeBucket },
    });
    if (card) madeForYou.push(card);
  }

  // 3. Rediscover Mix (high-affinity / liked tracks unplayed >= 21 days).
  const rediscoverPool = workingPool
    .filter((s) => {
      const lastMs = s.candidate.userStats.lastPlayedMs;
      const daysAgo = lastMs > 0 ? (nowMs - lastMs) / DAY_MS : 999;
      return (
        s.candidate.isRediscoveryCandidate ||
        (s.candidate.row.is_liked && daysAgo >= 21) ||
        (s.candidate.userStats.decayedAffinity > 0.5 && daysAgo >= 30)
      );
    })
    .sort((a, b) => b.candidate.userStats.decayedAffinity - a.candidate.userStats.decayedAffinity);

  const rediscoverItems =
    rediscoverPool.length >= 2
      ? diversifyAndPace(rediscoverPool, {
          limit: 20,
          diversityStrength,
          maxConsecutiveArtist: 2,
          maxPerArtist: 3,
          paceEnergy: true,
        })
      : [];

  if (rediscoverItems.length >= 2) {
    const card = buildMixCard({
      id: 'rediscover',
      title: 'Rediscover',
      subtitle: 'Favorites you have not spun in a while',
      kind: 'rediscover',
      accentColor: '#E13300',
      items: rediscoverItems,
      generatedAt,
      reason: 'High-affinity tracks waiting for a comeback',
      reasonCode: 'rediscover',
    });
    if (card) madeForYou.push(card);
  }

  // 4. Liked Favorites (cooldown-aware pacing).
  const likedPool = workingPool
    .filter((s) => Boolean(s.candidate.row.is_liked))
    .sort((a, b) => b.breakdown.total - a.breakdown.total);
  if (likedPool.length > 0) {
    const likedItems = diversifyAndPace(likedPool, {
      limit: 25,
      diversityStrength: Math.min(0.45, diversityStrength),
      maxConsecutiveArtist: 2,
      maxPerArtist: 4,
      paceEnergy: true,
    });
    const card = buildMixCard({
      id: 'liked-favorites',
      title: 'Liked Favorites',
      subtitle: 'Songs you keep coming back to',
      kind: 'favorites',
      accentColor: '#509BF5',
      items: likedItems,
      generatedAt,
      reason: 'Your liked tracks, paced for replay',
      reasonCode: 'because_you_liked',
    });
    if (card) madeForYou.push(card);
  }

  // 5. Fresh Picks (high-scoring unplayed tracks matched via CF, artist graph & tags).
  const freshPool = workingPool.filter(
    (s) => s.candidate.userStats.playCount === 0 && !s.candidate.row.is_liked
  );
  if (freshPool.length > 0) {
    const freshItems = diversifyAndPace(freshPool, {
      limit: 25,
      diversityStrength: Math.max(0.45, diversityStrength),
      maxConsecutiveArtist: 1,
      maxPerArtist: 3,
      maxPerAlbum: 2,
      paceEnergy: true,
    });
    const card = buildMixCard({
      id: 'fresh-picks',
      title: 'Fresh Picks',
      subtitle: 'Unplayed tracks matched to your taste',
      kind: 'discovery',
      accentColor: '#E91429',
      items: freshItems,
      generatedAt,
      reason: 'Unplayed catalog matched via collaborative filtering and similar artists',
      reasonCode: 'fresh_in_library',
    });
    if (card) madeForYou.push(card);
  }

  // 6. Top Genre Mix.
  const topGenreEntry = profile.topGenres[0] ?? profile.topTags[0] ?? null;
  if (topGenreEntry) {
    const targetGenre = topGenreEntry.id;
    const genrePool = workingPool.filter((s) => s.candidate.tags.includes(targetGenre));
    if (genrePool.length > 0) {
      const genreItems = diversifyAndPace(genrePool, {
        limit: 25,
        diversityStrength,
        maxConsecutiveArtist: 2,
        maxPerArtist: 4,
        paceEnergy: true,
      });
      const displayGenre = titleCase(targetGenre);
      const card = buildMixCard({
        id: `genre-${encodeURIComponent(targetGenre)}`,
        title: `${displayGenre} Mix`,
        subtitle: `Top ${displayGenre} cuts from your collection`,
        kind: 'genre',
        accentColor: '#AF2896',
        items: genreItems,
        generatedAt,
        reason: `Built around your top genre: ${displayGenre}`,
        reasonCode: 'top_genre',
        reasonMeta: { genre: targetGenre, tag: targetGenre },
        seedTags: [targetGenre],
      });
      if (card) madeForYou.push(card);
    }
  }

  // 7. Recently Added Mix.
  const recentAddedPool = [...workingPool]
    .sort((a, b) => b.candidate.row.created_at.localeCompare(a.candidate.row.created_at))
    .slice(0, 40);
  if (recentAddedPool.length > 0) {
    const recentItems = diversifyAndPace(recentAddedPool, {
      limit: 20,
      diversityStrength: 0.35,
      maxConsecutiveArtist: 2,
      maxPerArtist: 4,
      paceEnergy: false,
    });
    const card = buildMixCard({
      id: 'recently-added',
      title: 'Recently Added',
      subtitle: 'Newest arrivals in your library',
      kind: 'recent',
      accentColor: '#F59B23',
      items: recentItems,
      generatedAt,
      reason: 'Latest additions to your library',
      reasonCode: 'fresh_in_library',
    });
    if (card) madeForYou.push(card);
  }

  // 8. "Because you listened to ..." multi-shelves (up to 3 distinct artist/track seeds).
  const seedCandidates = workingPool
    .filter((s) => s.candidate.userStats.playCount > 0 || Boolean(s.candidate.row.is_liked))
    .sort(
      (a, b) =>
        b.candidate.userStats.decayedAffinity - a.candidate.userStats.decayedAffinity ||
        b.breakdown.total - a.breakdown.total
    );

  const chosenSeeds: ScoredCandidate[] = [];
  const usedSeedArtists = new Set<string>();
  for (const s of seedCandidates) {
    if (chosenSeeds.length >= 3) break;
    if (usedSeedArtists.has(s.candidate.row.artist_id)) continue;
    usedSeedArtists.add(s.candidate.row.artist_id);
    chosenSeeds.push(s);
  }

  const seedArtistSummaryMap = loadArtistSummaries(
    db,
    chosenSeeds.map((s) => s.candidate.row.artist_id)
  );

  const becauseYouListenedToShelves: BecauseYouListenedToDto[] = [];
  for (const seed of chosenSeeds) {
    const seedId = seed.candidate.row.id;
    const seedArtistId = seed.candidate.row.artist_id;
    const seedTags = new Set(seed.candidate.tags.slice(0, 6));

    // Look up direct CF neighbors for this specific seed track and similar artists for seedArtistId.
    const directCf = new Map<string, number>();
    const cfRows = db
      .prepare('SELECT neighbor_track_id, score FROM item_similarity WHERE track_id = ? ORDER BY score DESC LIMIT 40')
      .all(seedId) as Array<{ neighbor_track_id: string; score: number }>;
    for (const r of cfRows) directCf.set(r.neighbor_track_id, r.score);

    const directSimArtists = new Map<string, number>();
    const artRows = db
      .prepare('SELECT neighbor_artist_id, score FROM artist_similarity WHERE artist_id = ? ORDER BY score DESC LIMIT 20')
      .all(seedArtistId) as Array<{ neighbor_artist_id: string; score: number }>;
    for (const r of artRows) directSimArtists.set(r.neighbor_artist_id, r.score);

    const relatedPool = workingPool
      .filter((c) => c.candidate.row.id !== seedId)
      .map((c) => {
        let rel = directCf.get(c.candidate.row.id) ?? 0;
        if (c.candidate.artistIds.includes(seedArtistId)) rel += 0.48;
        if (c.candidate.row.album_id === seed.candidate.row.album_id) rel += 0.25;
        for (const aid of c.candidate.artistIds) {
          rel += (directSimArtists.get(aid) ?? 0) * 0.55;
        }
        let sharedTagCount = 0;
        for (const t of c.candidate.tags) if (seedTags.has(t)) sharedTagCount++;
        rel += Math.min(0.35, sharedTagCount * 0.14);
        return { item: c, rel, combined: rel * 0.75 + c.breakdown.total * 0.25 };
      })
      .filter((x) => x.rel > 0.08)
      .sort((a, b) => b.combined - a.combined)
      .map((x) => x.item);

    const diversifiedRelated = diversifyAndPace(relatedPool, {
      limit: 12,
      diversityStrength,
      maxConsecutiveArtist: 2,
      maxPerArtist: 4,
    });
    if (diversifiedRelated.length === 0) continue;

    const seedArtist = seedArtistSummaryMap.get(seedArtistId) ?? null;
    becauseYouListenedToShelves.push({
      seedArtist,
      seedTrack: formatScoredTrack(seed),
      tracks: diversifiedRelated.map(formatScoredTrack),
      reason: `Because you listened to ${seed.candidate.row.title}`,
      reasonCode: 'because_you_listened',
    });
  }

  // 9. Additive structured shelves for modern clients & Admin Inspector.
  const shelves: RecShelfDto[] = [];

  if (rediscoverItems.length >= 3) {
    shelves.push({
      id: 'shelf-rediscover',
      title: 'Rediscover',
      subtitle: 'Past favorites worth another spin',
      kind: 'rediscover',
      reason: 'High-affinity tracks unplayed recently',
      reasonCode: 'rediscover',
      tracks: rediscoverItems.slice(0, 12).map(formatScoredTrack),
    });
  }

  const trendingPool = workingPool
    .filter((s) => s.candidate.globalStats.recentTrendScore > 0.05 || s.candidate.globalStats.popularityScore > 0.1)
    .sort(
      (a, b) =>
        b.candidate.globalStats.recentTrendScore - a.candidate.globalStats.recentTrendScore ||
        b.candidate.globalStats.popularityScore - a.candidate.globalStats.popularityScore
    );
  if (trendingPool.length >= 2) {
    const trendingItems = diversifyAndPace(trendingPool, {
      limit: 12,
      diversityStrength,
      maxConsecutiveArtist: 1,
      maxPerArtist: 2,
    });
    shelves.push({
      id: 'shelf-household-trending',
      title: 'Trending in Library',
      subtitle: 'Most replayed and completed across listeners',
      kind: 'household_trending',
      reason: 'High completion rate and recent plays',
      reasonCode: 'household_trending',
      tracks: trendingItems.map(formatScoredTrack),
    });
  }

  if (timeOrMoodItems.length >= 2) {
    const bucketCfg = TIME_BUCKET_META[timeBucket];
    const displayMood = mood ? titleCase(normalizeKey(mood).replace(/[_-]+/g, ' ')) : '';
    shelves.push({
      id: mood ? `shelf-mood-${encodeURIComponent(normalizeKey(mood))}` : `shelf-time-${timeBucket}`,
      title: mood ? `${displayMood} Vibe` : bucketCfg.title,
      subtitle: mood ? `Matched to ${displayMood}` : bucketCfg.subtitle,
      kind: mood ? 'mood' : 'time_of_day',
      reason: mood ? `Filtered by ${displayMood}` : `Tailored for ${timeBucket}`,
      reasonCode: mood ? 'audio_vibe_match' : 'time_of_day',
      tracks: timeOrMoodItems.slice(0, 12).map(formatScoredTrack),
    });
  }

  const deepCutsPool = workingPool.filter(
    (s) =>
      s.candidate.userStats.playCount === 0 &&
      !s.candidate.row.is_liked &&
      (s.breakdown.graphScore >= 0.15 || s.breakdown.cfScore >= 0.15 || s.breakdown.contentScore >= 0.25)
  );
  if (deepCutsPool.length >= 2) {
    const deepCutItems = diversifyAndPace(deepCutsPool, {
      limit: 12,
      diversityStrength: Math.max(0.45, diversityStrength),
      maxConsecutiveArtist: 1,
      maxPerArtist: 2,
    });
    shelves.push({
      id: 'shelf-deep-cuts',
      title: 'Hidden Gems & Deep Cuts',
      subtitle: 'Unplayed tracks connected to your favorites',
      kind: 'deep_cuts',
      reason: 'Discovered via collaborative filtering and artist graph',
      reasonCode: 'collaborative_filtering',
      tracks: deepCutItems.map(formatScoredTrack),
    });
  }

  return {
    madeForYou,
    becauseYouListenedTo: becauseYouListenedToShelves[0] ?? null,
    becauseYouListenedToShelves,
    shelves,
  };
}
