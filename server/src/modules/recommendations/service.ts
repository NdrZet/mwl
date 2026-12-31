import { SqliteDb } from '../../db/client';
import { normalizeKey } from '../../utils/crypto';
import { DiscoverService, ExternalArtistDto } from '../discover/service';
import { formatExternalAsUnifiedTrack, formatTrack, TrackRow } from '../library/router';

export interface MixCardDto {
  id: string;
  title: string;
  subtitle: string;
  kind: string;
  accentColor: string;
  coverHash: string | null;
  coverUrl: string | null;
  trackIds: string[];
  tracks: ReturnType<typeof formatTrack>[];
}

interface ArtistSummaryDto {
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

interface ScoredTrack {
  row: TrackRow;
  artistIds: string[];
  score: number;
  playCount: number;
  completedCount: number;
  skipCount: number;
  lastPlayedMs: number;
}

const DAY_MS = 86_400_000;
const HALF_LIFE_DAYS = 21;
const CO_PLAY_WINDOW_MS = 30 * 60_000;

function recencyWeight(playedAtMs: number, nowMs: number): number {
  if (!Number.isFinite(playedAtMs)) return 0.25;
  const ageDays = Math.max(0, (nowMs - playedAtMs) / DAY_MS);
  return Math.exp(-ageDays / HALF_LIFE_DAYS);
}

function loadAvailableTracksWithArtists(db: SqliteDb, userId: string): {
  tracks: TrackRow[];
  artistIdsByTrack: Map<string, string[]>;
} {
  const tracks = db
    .prepare(`
      SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
             t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
             t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
             t.cover_hash, t.is_available, t.created_at, t.updated_at,
             CASE WHEN l.track_id IS NOT NULL THEN 1 ELSE 0 END AS is_liked
      FROM tracks t
      LEFT JOIN likes l ON l.track_id = t.id AND l.user_id = ?
      WHERE t.is_available = 1
    `)
    .all(userId) as TrackRow[];

  const links = db
    .prepare('SELECT track_id, artist_id FROM track_artists ORDER BY position ASC')
    .all() as Array<{ track_id: string; artist_id: string }>;

  const artistIdsByTrack = new Map<string, string[]>();
  for (const link of links) {
    let list = artistIdsByTrack.get(link.track_id);
    if (!list) {
      list = [];
      artistIdsByTrack.set(link.track_id, list);
    }
    list.push(link.artist_id);
  }
  for (const t of tracks) {
    if (!artistIdsByTrack.has(t.id)) {
      artistIdsByTrack.set(t.id, [t.artist_id]);
    }
  }

  return { tracks, artistIdsByTrack };
}

function loadArtistSummaries(db: SqliteDb, artistIds: string[]): Map<string, ArtistSummaryDto> {
  const result = new Map<string, ArtistSummaryDto>();
  if (artistIds.length === 0) return result;
  const ph = artistIds.map(() => '?').join(', ');
  const rows = db
    .prepare(`
      SELECT ar.id, ar.name, ar.thumb_url, ar.banner_url, ar.genre, ar.updated_at,
             COUNT(DISTINCT t.album_id) AS album_count,
             COUNT(DISTINCT t.id) AS track_count,
             COALESCE(
               (SELECT al.cover_hash
                FROM albums al
                JOIN tracks t2 ON t2.album_id = al.id
                JOIN track_artists ta2 ON ta2.track_id = t2.id
                WHERE ta2.artist_id = ar.id AND t2.is_available = 1 AND al.cover_hash IS NOT NULL
                ORDER BY COALESCE(al.year, 0) DESC, al.title COLLATE NOCASE ASC
                LIMIT 1),
               (SELECT t3.cover_hash
                FROM tracks t3
                JOIN track_artists ta3 ON ta3.track_id = t3.id
                WHERE ta3.artist_id = ar.id AND t3.is_available = 1 AND t3.cover_hash IS NOT NULL
                ORDER BY COALESCE(t3.year, 0) DESC, t3.title COLLATE NOCASE ASC
                LIMIT 1)
             ) AS cover_hash
      FROM artists ar
      JOIN track_artists ta ON ta.artist_id = ar.id
      JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
      WHERE ar.id IN (${ph})
      GROUP BY ar.id
    `)
    .all(...artistIds) as Array<{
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
  return result;
}

function computeCoPlayMap(
  db: SqliteDb,
  seedTrackIds: Set<string>
): Map<string, number> {
  const scores = new Map<string, number>();
  if (seedTrackIds.size === 0) return scores;

  const events = db
    .prepare(`
      SELECT user_id, track_id, played_at
      FROM play_events
      ORDER BY user_id ASC, played_at ASC
      LIMIT 5000
    `)
    .all() as Array<{ user_id: string; track_id: string; played_at: string }>;

  // Build rolling 30-minute listening session windows per user.
  let curUser = '';
  let windowEvents: Array<{ trackId: string; ms: number }> = [];

  const flushSession = () => {
    const present = new Set(windowEvents.map((e) => e.trackId));
    let hasSeed = false;
    for (const tid of present) {
      if (seedTrackIds.has(tid)) {
        hasSeed = true;
        break;
      }
    }
    if (!hasSeed || present.size < 2) return;
    for (const tid of present) {
      if (seedTrackIds.has(tid)) continue;
      scores.set(tid, (scores.get(tid) ?? 0) + 1);
    }
  };

  for (const ev of events) {
    const ms = Date.parse(ev.played_at);
    if (!Number.isFinite(ms)) continue;
    if (ev.user_id !== curUser) {
      flushSession();
      curUser = ev.user_id;
      windowEvents = [{ trackId: ev.track_id, ms }];
      continue;
    }
    const prev = windowEvents[windowEvents.length - 1];
    if (prev && ms - prev.ms <= CO_PLAY_WINDOW_MS) {
      windowEvents.push({ trackId: ev.track_id, ms });
    } else {
      flushSession();
      windowEvents = [{ trackId: ev.track_id, ms }];
    }
  }
  flushSession();

  return scores;
}

export class RecommendationsService {
  constructor(
    private readonly db: SqliteDb,
    private readonly discover: DiscoverService
  ) {}

  private computeUserSignals(userId: string) {
    const nowMs = Date.now();
    const { tracks, artistIdsByTrack } = loadAvailableTracksWithArtists(this.db, userId);
    const trackById = new Map(tracks.map((t) => [t.id, t]));

    const events = this.db
      .prepare(`
        SELECT track_id, listened_sec, COALESCE(duration_played_sec, listened_sec) AS played_sec,
               COALESCE(completed, 0) AS completed, COALESCE(skipped, 0) AS skipped, played_at
        FROM play_events
        WHERE user_id = ?
        ORDER BY played_at DESC
        LIMIT 3000
      `)
      .all(userId) as Array<{
      track_id: string;
      listened_sec: number;
      played_sec: number;
      completed: number;
      skipped: number;
      played_at: string;
    }>;

    const trackStats = new Map<
      string,
      {
        affinity: number;
        playCount: number;
        completedCount: number;
        skipCount: number;
        lastPlayedMs: number;
      }
    >();
    const artistAffinity = new Map<string, number>();
    const albumAffinity = new Map<string, number>();
    const genreAffinity = new Map<string, number>();
    const recentOrder: string[] = [];
    const recentSeen = new Set<string>();

    for (const ev of events) {
      const t = trackById.get(ev.track_id);
      if (!t) continue;
      const ms = Date.parse(ev.played_at);
      const decay = recencyWeight(ms, nowMs);

      if (!recentSeen.has(t.id)) {
        recentSeen.add(t.id);
        recentOrder.push(t.id);
      }

      const completionRatio =
        t.duration_sec > 0 ? Math.min(1, ev.played_sec / t.duration_sec) : 0.5;
      const isCompleted = ev.completed === 1 || completionRatio >= 0.8;
      const isEarlySkip = ev.skipped === 1 || (!isCompleted && ev.played_sec < Math.min(20, t.duration_sec * 0.25));

      let delta = 0;
      if (isCompleted) delta = 2.5 * decay;
      else if (isEarlySkip) delta = -1.5 * decay;
      else delta = 1.2 * decay * Math.max(0.2, completionRatio);

      let st = trackStats.get(t.id);
      if (!st) {
        st = { affinity: 0, playCount: 0, completedCount: 0, skipCount: 0, lastPlayedMs: 0 };
        trackStats.set(t.id, st);
      }
      st.affinity += delta;
      st.playCount += 1;
      if (isCompleted) st.completedCount += 1;
      if (isEarlySkip) st.skipCount += 1;
      if (Number.isFinite(ms) && ms > st.lastPlayedMs) st.lastPlayedMs = ms;

      for (const aid of artistIdsByTrack.get(t.id) ?? [t.artist_id]) {
        artistAffinity.set(aid, (artistAffinity.get(aid) ?? 0) + delta);
      }
      albumAffinity.set(t.album_id, (albumAffinity.get(t.album_id) ?? 0) + delta);
      const gKey = t.genre ? normalizeKey(t.genre) : '';
      if (gKey) {
        genreAffinity.set(gKey, (genreAffinity.get(gKey) ?? 0) + delta);
      }
    }

    // Apply explicit like boosts.
    for (const t of tracks) {
      if (!t.is_liked) continue;
      let st = trackStats.get(t.id);
      if (!st) {
        st = { affinity: 0, playCount: 0, completedCount: 0, skipCount: 0, lastPlayedMs: 0 };
        trackStats.set(t.id, st);
      }
      st.affinity += 4.0;
      for (const aid of artistIdsByTrack.get(t.id) ?? [t.artist_id]) {
        artistAffinity.set(aid, (artistAffinity.get(aid) ?? 0) + 2.5);
      }
      albumAffinity.set(t.album_id, (albumAffinity.get(t.album_id) ?? 0) + 1.5);
      const gKey = t.genre ? normalizeKey(t.genre) : '';
      if (gKey) {
        genreAffinity.set(gKey, (genreAffinity.get(gKey) ?? 0) + 2.0);
      }
    }

    const seedTracks = new Set(
      [...trackStats.entries()]
        .filter(([, st]) => st.affinity > 1.0)
        .sort((a, b) => b[1].affinity - a[1].affinity)
        .slice(0, 15)
        .map(([tid]) => tid)
    );
    const coPlayMap = computeCoPlayMap(this.db, seedTracks);

    const scored: ScoredTrack[] = tracks.map((row) => {
      const st = trackStats.get(row.id) ?? {
        affinity: 0,
        playCount: 0,
        completedCount: 0,
        skipCount: 0,
        lastPlayedMs: 0,
      };
      const aIds = artistIdsByTrack.get(row.id) ?? [row.artist_id];
      const maxArtistAff = aIds.reduce((m, aid) => Math.max(m, artistAffinity.get(aid) ?? 0), 0);
      const albAff = albumAffinity.get(row.album_id) ?? 0;
      const gKey = row.genre ? normalizeKey(row.genre) : '';
      const genAff = gKey ? genreAffinity.get(gKey) ?? 0 : 0;
      const coPlay = coPlayMap.get(row.id) ?? 0;
      const freqBoost = Math.log1p(st.playCount) * 0.9;
      const skipPenalty = st.skipCount > st.completedCount ? (st.skipCount - st.completedCount) * 1.1 : 0;
      const likeBoost = row.is_liked ? 3.5 : 0;

      const score =
        st.affinity +
        freqBoost +
        likeBoost +
        maxArtistAff * 0.55 +
        albAff * 0.3 +
        genAff * 0.35 +
        coPlay * 1.8 -
        skipPenalty;

      return {
        row,
        artistIds: aIds,
        score,
        playCount: st.playCount,
        completedCount: st.completedCount,
        skipCount: st.skipCount,
        lastPlayedMs: st.lastPlayedMs,
      };
    });

    return {
      tracks,
      trackById,
      artistIdsByTrack,
      artistAffinity,
      albumAffinity,
      genreAffinity,
      recentOrder,
      scored,
    };
  }

  private formatWithDiversity<T extends { artistId: string }>(
    items: T[],
    limit: number,
    maxConsecutiveSameArtist = 2
  ): T[] {
    const out: T[] = [];
    const pool = [...items];
    while (out.length < limit && pool.length > 0) {
      let pickedIdx = 0;
      const tailArtist = out.length > 0 ? out[out.length - 1]!.artistId : null;
      let streak = 0;
      for (let i = out.length - 1; i >= 0 && out[i]!.artistId === tailArtist; i--) streak++;
      if (tailArtist && streak >= maxConsecutiveSameArtist) {
        const alt = pool.findIndex((p) => p.artistId !== tailArtist);
        if (alt !== -1) pickedIdx = alt;
      }
      out.push(pool.splice(pickedIdx, 1)[0]!);
    }
    return out;
  }

  async getHome(userId: string, includeExternal = true) {
    const sig = this.computeUserSignals(userId);
    const byScore = [...sig.scored].sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id));

    const recentlyPlayed = sig.recentOrder
      .slice(0, 12)
      .map((id) => sig.trackById.get(id))
      .filter((t): t is TrackRow => Boolean(t))
      .map(formatTrack);

    const quickPicks = this.formatWithDiversity(
      byScore.map((s) => formatTrack(s.row)),
      8,
      1
    );

    const recommendedRaw = byScore.filter((s) => s.skipCount <= s.completedCount + 1);
    const recommendedTracks = this.formatWithDiversity(
      recommendedRaw.map((s) => formatTrack(s.row)),
      20,
      2
    );

    const topArtistIds = [...sig.artistAffinity.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([id]) => id);
    if (topArtistIds.length === 0 && sig.tracks.length > 0) {
      const counts = new Map<string, number>();
      for (const t of sig.tracks) {
        counts.set(t.artist_id, (counts.get(t.artist_id) ?? 0) + 1);
      }
      topArtistIds.push(
        ...[...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([id]) => id)
      );
    }
    const artistMap = loadArtistSummaries(this.db, topArtistIds);
    const topArtists = topArtistIds
      .map((id) => artistMap.get(id))
      .filter((a): a is ArtistSummaryDto => Boolean(a));

    // "Because you listened to ..." section based on the top positive-affinity artist/track.
    let becauseYouListenedTo: {
      seedArtist: ArtistSummaryDto | null;
      seedTrack: ReturnType<typeof formatTrack> | null;
      tracks: ReturnType<typeof formatTrack>[];
    } | null = null;

    const topSeedTrack = byScore.find((s) => s.playCount > 0 || s.row.is_liked);
    if (topSeedTrack) {
      const seedArtist = artistMap.get(topSeedTrack.row.artist_id) ??
        loadArtistSummaries(this.db, [topSeedTrack.row.artist_id]).get(topSeedTrack.row.artist_id) ??
        null;
      const seedGenre = topSeedTrack.row.genre ? normalizeKey(topSeedTrack.row.genre) : '';
      const relatedTracks = byScore
        .filter((s) => s.row.id !== topSeedTrack.row.id)
        .filter(
          (s) =>
            s.artistIds.includes(topSeedTrack.row.artist_id) ||
            (seedGenre && s.row.genre && normalizeKey(s.row.genre) === seedGenre) ||
            s.row.album_id === topSeedTrack.row.album_id
        )
        .slice(0, 12)
        .map((s) => formatTrack(s.row));

      if (relatedTracks.length > 0) {
        becauseYouListenedTo = {
          seedArtist,
          seedTrack: formatTrack(topSeedTrack.row),
          tracks: relatedTracks,
        };
      }
    }

    // Build personalized MixCards.
    const madeForYou: MixCardDto[] = [];
    const buildMix = (
      id: string,
      title: string,
      subtitle: string,
      kind: string,
      accentColor: string,
      rows: TrackRow[]
    ) => {
      if (rows.length === 0) return;
      const formatted = rows.slice(0, 25).map(formatTrack);
      const firstCover = formatted.find((t) => t.coverHash)?.coverHash ?? null;
      madeForYou.push({
        id,
        title,
        subtitle,
        kind,
        accentColor,
        coverHash: firstCover,
        coverUrl: firstCover ? `/api/v1/tracks/${formatted.find((t) => t.coverHash === firstCover)!.id}/cover` : null,
        trackIds: formatted.map((t) => t.id),
        tracks: formatted,
      });
    };

    const dailyMixRows = this.formatWithDiversity(
      byScore.map((s) => formatTrack(s.row)),
      20,
      2
    );
    const dailyIds = new Set(dailyMixRows.map((t) => t.id));
    buildMix(
      'daily-mix-1',
      'Daily Mix 1',
      topArtists.slice(0, 3).map((a) => a.name).join(', ') || 'Based on your library',
      'daily_mix',
      '#1ED760',
      sig.tracks.filter((t) => dailyIds.has(t.id))
    );

    const likedRows = byScore.filter((s) => s.row.is_liked).map((s) => s.row);
    buildMix(
      'liked-favorites',
      'Liked Favorites',
      'Songs you keep coming back to',
      'favorites',
      '#509BF5',
      likedRows
    );

    const freshRows = byScore
      .filter((s) => s.playCount === 0 && !s.row.is_liked)
      .map((s) => s.row);
    buildMix(
      'fresh-picks',
      'Fresh Picks',
      'Unplayed tracks matched to your taste',
      'discovery',
      '#E91429',
      freshRows
    );

    const topGenreEntry = [...sig.genreAffinity.entries()].sort((a, b) => b[1] - a[1])[0];
    if (topGenreEntry) {
      const targetGenre = topGenreEntry[0];
      const genreRows = byScore
        .filter((s) => s.row.genre && normalizeKey(s.row.genre) === targetGenre)
        .map((s) => s.row);
      const displayGenre = genreRows[0]?.genre ?? targetGenre;
      buildMix(
        `genre-${encodeURIComponent(targetGenre)}`,
        `${displayGenre} Mix`,
        `Top ${displayGenre} cuts from your collection`,
        'genre',
        '#AF2896',
        genreRows
      );
    }

    const recentAddedRows = [...sig.tracks]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 20);
    buildMix(
      'recently-added',
      'Recently Added',
      'Newest arrivals in your library',
      'recent',
      '#F59B23',
      recentAddedRows
    );

    let discoverOnline: ReturnType<typeof formatExternalAsUnifiedTrack>[] = [];
    if (includeExternal) {
      try {
        if (topArtists[0]) {
          const rel = await this.discover.related(topArtists[0].name, '', 12);
          discoverOnline = rel.tracks
            .filter((t) => !t.inLibrary)
            .slice(0, 10)
            .map(formatExternalAsUnifiedTrack);
        }
        if (discoverOnline.length === 0) {
          const tr = await this.discover.trending(12);
          discoverOnline = tr.tracks
            .filter((t) => !t.inLibrary)
            .slice(0, 10)
            .map(formatExternalAsUnifiedTrack);
        }
      } catch {
        discoverOnline = [];
      }
    }

    return {
      quickPicks,
      recentlyPlayed,
      madeForYou,
      recommendedTracks,
      becauseYouListenedTo,
      topArtists,
      discoverOnline,
    };
  }

  async getRadio(
    userId: string,
    opts: { trackId?: string; artistId?: string; limit?: number; includeExternal?: boolean }
  ) {
    const limit = Math.max(1, Math.min(opts.limit ?? 25, 100));
    const sig = this.computeUserSignals(userId);

    let seedType: 'track' | 'artist' | 'none' = 'none';
    let seedId: string | null = null;
    let seedTitle = 'Your Radio';
    let seedArtistName = '';
    let seedTrackTitle = '';
    let seedArtistIds = new Set<string>();
    let seedAlbumId: string | null = null;
    let seedGenre = '';

    if (opts.trackId) {
      const seedTrack = sig.trackById.get(opts.trackId);
      if (seedTrack) {
        seedType = 'track';
        seedId = seedTrack.id;
        seedTitle = `${seedTrack.title} Radio`;
        seedArtistName = seedTrack.artist_name;
        seedTrackTitle = seedTrack.title;
        seedArtistIds = new Set(sig.artistIdsByTrack.get(seedTrack.id) ?? [seedTrack.artist_id]);
        seedAlbumId = seedTrack.album_id;
        seedGenre = seedTrack.genre ? normalizeKey(seedTrack.genre) : '';
      }
    } else if (opts.artistId) {
      const artistRow = this.db
        .prepare('SELECT id, name FROM artists WHERE id = ?')
        .get(opts.artistId) as { id: string; name: string } | undefined;
      if (artistRow) {
        seedType = 'artist';
        seedId = artistRow.id;
        seedTitle = `${artistRow.name} Radio`;
        seedArtistName = artistRow.name;
        seedArtistIds = new Set([artistRow.id]);
        const genreRow = sig.tracks.find(
          (t) => (sig.artistIdsByTrack.get(t.id) ?? [t.artist_id]).includes(artistRow.id) && t.genre
        );
        if (genreRow?.genre) seedGenre = normalizeKey(genreRow.genre);
      }
    }

    const coPlaySeed =
      seedType === 'track' && seedId
        ? new Set([seedId])
        : new Set(
            sig.tracks
              .filter((t) => (sig.artistIdsByTrack.get(t.id) ?? []).some((aid) => seedArtistIds.has(aid)))
              .map((t) => t.id)
          );
    const coPlayMap = computeCoPlayMap(this.db, coPlaySeed);

    const rankedLocal = sig.scored
      .filter((s) => !(seedType === 'track' && s.row.id === seedId))
      .map((s) => {
        let radioScore = s.score * 0.4;
        const sharesArtist = s.artistIds.some((aid) => seedArtistIds.has(aid));
        if (sharesArtist) {
          radioScore += s.row.artist_id === [...seedArtistIds][0] ? 8.0 : 6.0;
        }
        if (seedAlbumId && s.row.album_id === seedAlbumId) radioScore += 4.0;
        if (seedGenre && s.row.genre && normalizeKey(s.row.genre) === seedGenre) radioScore += 3.5;
        radioScore += (coPlayMap.get(s.row.id) ?? 0) * 5.0;
        return { row: s.row, radioScore };
      })
      .sort((a, b) => b.radioScore - a.radioScore || a.row.id.localeCompare(b.row.id));

    const externalTarget = opts.includeExternal ? Math.max(0, Math.min(5, Math.floor(limit * 0.25))) : 0;
    const localLimit = limit - externalTarget;
    const localTracks = this.formatWithDiversity(
      rankedLocal.map((r) => formatTrack(r.row)),
      localLimit,
      2
    );

    let externalTracks: ReturnType<typeof formatExternalAsUnifiedTrack>[] = [];
    if (opts.includeExternal) {
      try {
        if (seedArtistName) {
          const rel = await this.discover.related(seedArtistName, seedTrackTitle, Math.max(10, externalTarget + 4));
          externalTracks = rel.tracks
            .filter((t) => !t.inLibrary)
            .slice(0, limit - localTracks.length)
            .map(formatExternalAsUnifiedTrack);
        } else {
          const tr = await this.discover.trending(Math.max(10, externalTarget + 4));
          externalTracks = tr.tracks
            .filter((t) => !t.inLibrary)
            .slice(0, limit - localTracks.length)
            .map(formatExternalAsUnifiedTrack);
        }
      } catch {
        externalTracks = [];
      }
    }

    return {
      seed: { type: seedType, id: seedId, title: seedTitle },
      tracks: [...localTracks, ...externalTracks].slice(0, limit),
    };
  }

  async getSimilarArtists(artistId: string): Promise<{
    local: ArtistSummaryDto[];
    external: ExternalArtistDto[];
  }> {
    const artist = this.db
      .prepare('SELECT id, name FROM artists WHERE id = ?')
      .get(artistId) as { id: string; name: string } | undefined;
    if (!artist) {
      return { local: [], external: [] };
    }

    // Collab score: other artists sharing tracks via track_artists.
    const collabRows = this.db
      .prepare(`
        SELECT ta2.artist_id, COUNT(DISTINCT ta2.track_id) AS shared_tracks
        FROM track_artists ta1
        JOIN track_artists ta2 ON ta2.track_id = ta1.track_id AND ta2.artist_id != ta1.artist_id
        JOIN tracks t ON t.id = ta2.track_id AND t.is_available = 1
        WHERE ta1.artist_id = ?
        GROUP BY ta2.artist_id
      `)
      .all(artistId) as Array<{ artist_id: string; shared_tracks: number }>;

    // Genre overlap score.
    const seedGenres = (
      this.db
        .prepare(`
          SELECT DISTINCT t.genre
          FROM tracks t
          JOIN track_artists ta ON ta.track_id = t.id AND ta.artist_id = ?
          WHERE t.is_available = 1 AND t.genre IS NOT NULL AND TRIM(t.genre) != ''
        `)
        .all(artistId) as Array<{ genre: string }>
    ).map((r) => normalizeKey(r.genre));

    const scoreByArtist = new Map<string, number>();
    for (const c of collabRows) {
      scoreByArtist.set(c.artist_id, (scoreByArtist.get(c.artist_id) ?? 0) + c.shared_tracks * 6);
    }

    if (seedGenres.length > 0) {
      const genreCandidates = this.db
        .prepare(`
          SELECT ta.artist_id, t.genre, COUNT(DISTINCT t.id) AS cnt
          FROM tracks t
          JOIN track_artists ta ON ta.track_id = t.id
          WHERE t.is_available = 1 AND ta.artist_id != ? AND t.genre IS NOT NULL
          GROUP BY ta.artist_id, t.genre
        `)
        .all(artistId) as Array<{ artist_id: string; genre: string; cnt: number }>;
      const seedSet = new Set(seedGenres);
      for (const row of genreCandidates) {
        if (seedSet.has(normalizeKey(row.genre))) {
          scoreByArtist.set(
            row.artist_id,
            (scoreByArtist.get(row.artist_id) ?? 0) + Math.min(row.cnt, 5) * 1.5
          );
        }
      }
    }

    // Co-play similarity across listening sessions.
    const seedTrackIds = new Set(
      (
        this.db
          .prepare(`
            SELECT ta.track_id FROM track_artists ta
            JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
            WHERE ta.artist_id = ?
          `)
          .all(artistId) as Array<{ track_id: string }>
      ).map((r) => r.track_id)
    );
    const coPlayMap = computeCoPlayMap(this.db, seedTrackIds);
    if (coPlayMap.size > 0) {
      const coTrackIds = [...coPlayMap.keys()];
      const ph = coTrackIds.map(() => '?').join(', ');
      const coArtists = this.db
        .prepare(`SELECT track_id, artist_id FROM track_artists WHERE track_id IN (${ph}) AND artist_id != ?`)
        .all(...coTrackIds, artistId) as Array<{ track_id: string; artist_id: string }>;
      for (const ca of coArtists) {
        scoreByArtist.set(
          ca.artist_id,
          (scoreByArtist.get(ca.artist_id) ?? 0) + (coPlayMap.get(ca.track_id) ?? 0) * 2
        );
      }
    }

    const topIds = [...scoreByArtist.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([id]) => id);
    const localMap = loadArtistSummaries(this.db, topIds);
    const local = topIds
      .map((id) => localMap.get(id))
      .filter((a): a is ArtistSummaryDto => Boolean(a));

    let external: ExternalArtistDto[] = [];
    try {
      const rel = await this.discover.related(artist.name, '', 12);
      external = rel.artists;
    } catch {
      external = [];
    }

    return { local, external };
  }
}
