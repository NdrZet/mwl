import path from 'path';
import { SqliteDb } from '../db/client';
import { generateId, normalizeKey } from './crypto';

const FEAT_SPLIT_RE = /\s+(?:feat\.?|ft\.?|featuring)\s+/i;
const PAREN_FEAT_RE = /\s*[(\uff08]\s*(?:feat\.?|ft\.?|featuring)\s+([^()\uff08\uff09]+)[)\uff09]/gi;
const BRACKET_FEAT_RE = /\s*\[\s*(?:feat\.?|ft\.?|featuring)\s+([^\[\]]+)\]/gi;
// Require whitespace around '/' (or after it, e.g. "Alan Walker/ Au/Ra/ Daya")
// so names like "Au/Ra" and "AC/DC" remain intact. Also handle fullwidth Japanese delimiters.
const SLASH_OR_SEMI_RE = /\s*[;\uff1b]\s*|\s+[\/\uff0f]\s*|[\/\uff0f]\s+/;
// Split comma+space (or fullwidth comma) except suffixes like "Jr." / "Sr." / "Inc." / "Ltd.".
const COMMA_SPLIT_RE = /,\s+(?!(?:jr\.?|sr\.?|inc\.?|ltd\.?)\b)|\uff0c\s*/i;
const TRAILING_PAREN_RE = /^(.+?)\s*[(\uff08]([^()\uff08\uff09]+)[)\uff09]\s*$/;
const SOFT_COLLAB_RE = /\s+(?:&|\uff06|x|\u00d7|vs\.?|with|\+)\s+/i;
const STRICT_BOTH_KNOWN_RE = /^(?:x|with|\+)$/i;
const BAND_TAIL_RE = /^(?:the|his|her|their|friends|band|orchestra|choir|ensemble|crew|gang|family|boys|girls|brothers|sisters|co\.?|company|machine|rockets)\b/i;

const SOFT_COLLAB_ALLOWLIST = new Set([
  'simon & garfunkel',
  'above & beyond',
  'earth, wind & fire',
  'hall & oates',
  'chase & status',
  'brooks & dunn',
  'tegan & sara',
  'sam & dave',
  'sonny & cher',
  'mumford & sons',
  'florence + the machine',
  'kool & the gang',
  'crosby, stills & nash',
  'crosby, stills, nash & young',
  'emerson, lake & palmer',
  'milk & bone',
  'crooks & nannies',
  'daryl hall & john oates',
  'ike & tina turner',
  'mike + the mechanics',
  'love & rockets',
  'tears & fears',
  'faith + hope',
  'salt & pepa',
  'peaches & herb',
  'loggins & messina',
  'richard & linda thompson',
  'mark & clark band',
  'alison krauss & union station',
  'death & taxes',
  'black & decker',
]);

const COMMA_ARTIST_ALLOWLIST = new Set([
  'tyler, the creator',
  'earth, wind & fire',
  'crosby, stills & nash',
  'crosby, stills, nash & young',
  'emerson, lake & palmer',
  'peter, paul and mary',
  'black country, new road',
  'now, now',
  'hello, goodbye',
  'wait, wait',
]);

function pushUnique(result: string[], seen: Set<string>, candidate: string): void {
  const cleaned = candidate.trim().replace(/^[,;/\uff0c\uff1b\uff0f\s]+|[,;/\uff0c\uff1b\uff0f\s]+$/g, '');
  if (!cleaned) return;
  const key = normalizeKey(cleaned);
  if (!key || seen.has(key)) return;
  seen.add(key);
  result.push(cleaned);
}

function splitByCommaSafe(segment: string): string[] {
  const trimmed = segment.trim();
  if (!trimmed || (!trimmed.includes(',') && !trimmed.includes('\uff0c'))) return [trimmed];
  if (COMMA_ARTIST_ALLOWLIST.has(normalizeKey(trimmed))) return [trimmed];
  return trimmed.split(COMMA_SPLIT_RE);
}

function expandCredit(raw: string, result: string[], seen: Set<string>): void {
  const extracted: string[] = [];
  let remainder = raw.replace(PAREN_FEAT_RE, (_m, inner: string) => {
    extracted.push(inner);
    return ' ';
  });
  remainder = remainder.replace(BRACKET_FEAT_RE, (_m, inner: string) => {
    extracted.push(inner);
    return ' ';
  });

  const parts = [remainder, ...extracted];
  for (const part of parts) {
    for (const seg of part.split(SLASH_OR_SEMI_RE)) {
      for (const featPiece of seg.split(FEAT_SPLIT_RE)) {
        for (const piece of splitByCommaSafe(featPiece)) {
          pushUnique(result, seen, piece);
        }
      }
    }
  }
}

/**
 * Splits combined collaboration credits into distinct artist names while
 * keeping band/stage names containing bare slashes, ampersands, or known commas intact.
 */
export function splitArtistCredits(
  rawArtist?: string | null,
  tagArtists?: readonly string[] | null
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  if (tagArtists && tagArtists.length > 0) {
    for (const entry of tagArtists) {
      if (entry && entry.trim()) {
        expandCredit(entry, result, seen);
      }
    }
  }

  if (result.length === 0 && rawArtist && rawArtist.trim()) {
    expandCredit(rawArtist, result, seen);
  } else if (rawArtist && rawArtist.trim() && result.length === 1) {
    // Some taggers store the unsplit string in both artist and artists[0].
    expandCredit(rawArtist, result, seen);
  }

  if (result.length === 0) {
    result.push('Unknown Artist');
  }

  return result;
}

function stripTrailingParen(name: string): string | null {
  const m = TRAILING_PAREN_RE.exec(name.trim());
  const base = m?.[1]?.trim();
  if (!base || base.length < 2) return null;
  return base;
}

/**
 * Collapses parenthetical alias/member artist variants like
 * "Creepy Nuts(R-Shitei&DJ Matsunaga)" or "Creepy Nuts(R-指定&DJ松永)"
 * into the canonical base artist "Creepy Nuts" when the base artist already exists.
 */
export function collapseParentheticalArtistAliases(db: SqliteDb): number {
  const active = db
    .prepare(`
      SELECT ar.id, ar.name, ar.norm_name
      FROM artists ar
      JOIN track_artists ta ON ta.artist_id = ar.id
      JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
      GROUP BY ar.id
    `)
    .all() as Array<{ id: string; name: string; norm_name: string }>;

  const byNorm = new Map<string, { id: string; name: string }>();
  for (const row of active) {
    if (!stripTrailingParen(row.name)) {
      byNorm.set(row.norm_name, { id: row.id, name: row.name });
    }
  }

  const redirects: Array<{ aliasId: string; baseId: string }> = [];
  for (const row of active) {
    const baseName = stripTrailingParen(row.name);
    if (!baseName) continue;
    const base = byNorm.get(normalizeKey(baseName));
    if (base && base.id !== row.id) {
      redirects.push({ aliasId: row.id, baseId: base.id });
    }
  }

  if (redirects.length === 0) return 0;

  const copyLinks = db.prepare(`
    INSERT OR IGNORE INTO track_artists (track_id, artist_id, position)
    SELECT track_id, ?, position FROM track_artists WHERE artist_id = ?
  `);
  const deleteLinks = db.prepare('DELETE FROM track_artists WHERE artist_id = ?');
  const nowIso = new Date().toISOString();
  const updatePrimary = db.prepare('UPDATE tracks SET artist_id = ?, updated_at = ? WHERE artist_id = ?');

  const tx = db.transaction(() => {
    for (const { aliasId, baseId } of redirects) {
      copyLinks.run(baseId, aliasId);
      deleteLinks.run(aliasId);
      updatePrimary.run(baseId, nowIso, aliasId);
    }
  });
  tx();

  return redirects.length;
}

/**
 * Splits soft collaboration credits like "C418 & Big Giant Circles", "C418 & Deadmau5",
 * "Camilo Forero & Joseph", "A x B", "A vs. B", or "A + B" when at least one side
 * already exists as a standalone artist in the library.
 * Preserves real bands via allowlist and "<Name> & The <Band>" guard.
 */
export function splitKnownCollaborations(db: SqliteDb): number {
  let totalSplit = 0;
  const findArtist = db.prepare('SELECT id FROM artists WHERE norm_name = ?');
  const insertArtist = db.prepare(
    'INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)'
  );
  const getTrackPositions = db.prepare(
    'SELECT track_id, position FROM track_artists WHERE artist_id = ?'
  );
  const insertLink = db.prepare(
    'INSERT OR IGNORE INTO track_artists (track_id, artist_id, position) VALUES (?, ?, ?)'
  );
  const deleteLinks = db.prepare('DELETE FROM track_artists WHERE artist_id = ?');
  const updatePrimary = db.prepare('UPDATE tracks SET artist_id = ?, updated_at = ? WHERE artist_id = ?');

  for (let pass = 0; pass < 3; pass++) {
    const active = db
      .prepare(`
        SELECT ar.id, ar.name, ar.norm_name
        FROM artists ar
        JOIN track_artists ta ON ta.artist_id = ar.id
        JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
        GROUP BY ar.id
      `)
      .all() as Array<{ id: string; name: string; norm_name: string }>;

    const standaloneNorms = new Set<string>();
    for (const row of active) {
      if (!SOFT_COLLAB_RE.test(row.name)) {
        standaloneNorms.add(row.norm_name);
      }
    }

    const actions: Array<{ oldId: string; parts: string[] }> = [];
    for (const row of active) {
      if (!SOFT_COLLAB_RE.test(row.name)) continue;
      if (SOFT_COLLAB_ALLOWLIST.has(row.norm_name)) continue;

      const rawParts = row.name
        .split(SOFT_COLLAB_RE)
        .map((p) => p.trim())
        .filter(Boolean);
      if (rawParts.length < 2) continue;

      // Protect "<Frontman> & The <Backing Band>" patterns (e.g. "Tom Petty & The Heartbreakers").
      if (rawParts.slice(1).some((p) => BAND_TAIL_RE.test(p))) continue;

      // Require all sides to be known standalone artists for ambiguous delimiters (" x ", " + ", " with ").
      const delimMatches = row.name.match(new RegExp(SOFT_COLLAB_RE.source, 'gi')) ?? [];
      const hasAmbiguousDelim = delimMatches.some((d) => STRICT_BOTH_KNOWN_RE.test(d.trim()));
      const knownCount = rawParts.filter((p) => standaloneNorms.has(normalizeKey(p))).length;
      if (hasAmbiguousDelim ? knownCount < rawParts.length : knownCount < 1) continue;

      const seen = new Set<string>();
      const uniqueParts: string[] = [];
      for (const p of rawParts) {
        const k = normalizeKey(p);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        uniqueParts.push(p);
      }
      if (uniqueParts.length < 2) continue;

      actions.push({ oldId: row.id, parts: uniqueParts });
    }

    if (actions.length === 0) break;

    const nowIso = new Date().toISOString();
    const tx = db.transaction(() => {
      for (const { oldId, parts } of actions) {
        const partIds: string[] = [];
        for (const name of parts) {
          const norm = normalizeKey(name);
          const existing = findArtist.get(norm) as { id: string } | undefined;
          if (existing) {
            partIds.push(existing.id);
          } else {
            const id = generateId();
            insertArtist.run(id, name, norm, nowIso);
            partIds.push(id);
          }
        }
        if (partIds.length < 2) continue;

        const links = getTrackPositions.all(oldId) as Array<{ track_id: string; position: number }>;
        for (const { track_id, position } of links) {
          for (let i = 0; i < partIds.length; i++) {
            insertLink.run(track_id, partIds[i], position + i);
          }
        }
        deleteLinks.run(oldId);
        updatePrimary.run(partIds[0], nowIso, oldId);
        totalSplit++;
      }
    });
    tx();
  }

  return totalSplit;
}

/**
 * Populates track_artists for tracks missing links, or refreshes tracks whose
 * raw artist_name contains multi-artist delimiters (e.g. after splitter upgrades).
 */
export function backfillTrackArtists(db: SqliteDb, refreshDelimited = false): void {
  const rows = refreshDelimited
    ? (db
        .prepare(`
          SELECT DISTINCT t.id, t.artist_id, t.artist_name
          FROM tracks t
          LEFT JOIN track_artists ta ON ta.track_id = t.id
          WHERE ta.track_id IS NULL
             OR t.artist_name LIKE '%,%'
             OR t.artist_name LIKE '%/%'
             OR t.artist_name LIKE '%;%'
             OR t.artist_name LIKE '%\uff0c%'
             OR t.artist_name LIKE '%\uff0f%'
             OR t.artist_name LIKE '%\uff1b%'
        `)
        .all() as Array<{ id: string; artist_id: string; artist_name: string }>)
    : (db
        .prepare(`
          SELECT t.id, t.artist_id, t.artist_name
          FROM tracks t
          LEFT JOIN track_artists ta ON ta.track_id = t.id
          WHERE ta.track_id IS NULL
        `)
        .all() as Array<{ id: string; artist_id: string; artist_name: string }>);

  if (rows.length === 0) return;

  const findArtist = db.prepare('SELECT id FROM artists WHERE norm_name = ?');
  const insertArtist = db.prepare(
    'INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)'
  );
  const deleteLinks = db.prepare('DELETE FROM track_artists WHERE track_id = ?');
  const insertLink = db.prepare(
    'INSERT OR IGNORE INTO track_artists (track_id, artist_id, position) VALUES (?, ?, ?)'
  );
  const updateTrackPrimary = db.prepare(
    'UPDATE tracks SET artist_id = ?, updated_at = ? WHERE id = ? AND artist_id != ?'
  );

  const nowIso = new Date().toISOString();
  const tx = db.transaction(() => {
    for (const row of rows) {
      const names = splitArtistCredits(row.artist_name);
      const artistIds: string[] = [];
      for (const name of names) {
        const norm = normalizeKey(name);
        const existing = findArtist.get(norm) as { id: string } | undefined;
        if (existing) {
          artistIds.push(existing.id);
        } else {
          const id = generateId();
          insertArtist.run(id, name, norm, nowIso);
          artistIds.push(id);
        }
      }

      if (artistIds.length === 0) continue;
      if (refreshDelimited) {
        deleteLinks.run(row.id);
      }
      for (let i = 0; i < artistIds.length; i++) {
        insertLink.run(row.id, artistIds[i], i);
      }
      if (artistIds[0] !== row.artist_id) {
        updateTrackPrimary.run(artistIds[0], nowIso, row.id, artistIds[0]);
      }
    }
  });
  tx();
}

interface AlbumCandidate {
  id: string;
  title: string;
  album_artist: string;
  year: number | null;
  cover_hash: string | null;
  track_count: number;
  artistTokens: Set<string>;
  dirs: Set<string>;
}

function setsOverlap(a: Set<string>, b: Set<string>): boolean {
  for (const v of a) {
    if (b.has(v)) return true;
  }
  return false;
}

function shouldMergeAlbums(
  a: AlbumCandidate,
  b: AlbumCandidate,
  albumTitlesByDir: Map<string, Set<string>>
): boolean {
  const overlapArtist = setsOverlap(a.artistTokens, b.artistTokens);
  const overlapDir = setsOverlap(a.dirs, b.dirs);
  const sameCover = Boolean(a.cover_hash && b.cover_hash && a.cover_hash === b.cover_hash);
  const sameYear = a.year !== null && b.year !== null && a.year === b.year;
  const compatibleYear = a.year === null || b.year === null || a.year === b.year;
  const compatibleCover = a.cover_hash === null || b.cover_hash === null || a.cover_hash === b.cover_hash;

  // Same title + same dedicated directory (all tracks in that folder belong to this album title).
  // Prevents merging unrelated "Greatest Hits" / "Untitled" albums dumped in a shared Downloads folder.
  if (overlapDir) {
    const dedicatedDir = [...a.dirs].some(
      (dir) => b.dirs.has(dir) && (albumTitlesByDir.get(dir)?.size ?? 0) === 1
    );
    if (dedicatedDir || sameCover) return true;
  }
  // Same title + same non-null cover + same year (e.g. Cyberpunk 2077 OST split across composers).
  if (sameCover && sameYear) return true;
  // Same title + overlapping artist + (same cover OR same year OR both fields compatible).
  if (overlapArtist && (sameCover || sameYear || (compatibleYear && compatibleCover))) return true;
  return false;
}

/**
 * Merges duplicate album rows created by differing collaboration album_artist strings
 * or split soundtrack composers (e.g. "Ado" vs "Ado, HATSUNE MIKU", "Sou" vs "Eve/ Sou",
 * "P.T. Adamczyk" vs "Marcin Przybyłowicz" for the same Cyberpunk 2077 OST).
 */
export function mergeDuplicateAlbums(db: SqliteDb): number {
  const rows = db
    .prepare(`
      SELECT al.id, al.title, al.album_artist, al.year, al.cover_hash,
             (SELECT COUNT(*) FROM tracks t WHERE t.album_id = al.id AND t.is_available = 1) AS track_count
      FROM albums al
    `)
    .all() as Array<{
    id: string;
    title: string;
    album_artist: string;
    year: number | null;
    cover_hash: string | null;
    track_count: number;
  }>;

  const dirRows = db
    .prepare('SELECT album_id, album_title, root_id, rel_path FROM tracks WHERE is_available = 1')
    .all() as Array<{ album_id: string; album_title: string; root_id: string; rel_path: string }>;

  const dirsByAlbum = new Map<string, Set<string>>();
  const albumTitlesByDir = new Map<string, Set<string>>();
  for (const dr of dirRows) {
    const dirKey = `${dr.root_id}::${path.posix.dirname(dr.rel_path)}`;
    let set = dirsByAlbum.get(dr.album_id);
    if (!set) {
      set = new Set<string>();
      dirsByAlbum.set(dr.album_id, set);
    }
    set.add(dirKey);

    let titleSet = albumTitlesByDir.get(dirKey);
    if (!titleSet) {
      titleSet = new Set<string>();
      albumTitlesByDir.set(dirKey, titleSet);
    }
    titleSet.add(normalizeKey(dr.album_title || 'Unknown Album'));
  }

  const byTitle = new Map<string, AlbumCandidate[]>();
  for (const row of rows) {
    const key = normalizeKey(row.title || 'Unknown Album');
    const tokens = new Set<string>();
    for (const part of splitArtistCredits(row.album_artist)) {
      const stripped = stripTrailingParen(part) ?? part;
      const normPart = normalizeKey(stripped);
      if (SOFT_COLLAB_RE.test(stripped) && !SOFT_COLLAB_ALLOWLIST.has(normPart)) {
        const subParts = stripped.split(SOFT_COLLAB_RE).map((p) => p.trim()).filter(Boolean);
        if (subParts.length >= 2 && !subParts.slice(1).some((p) => BAND_TAIL_RE.test(p))) {
          for (const sp of subParts) tokens.add(normalizeKey(sp));
          continue;
        }
      }
      tokens.add(normPart);
    }
    const candidate: AlbumCandidate = {
      ...row,
      artistTokens: tokens,
      dirs: dirsByAlbum.get(row.id) ?? new Set<string>(),
    };
    let list = byTitle.get(key);
    if (!list) {
      list = [];
      byTitle.set(key, list);
    }
    list.push(candidate);
  }

  let mergedCount = 0;
  const nowIso = new Date().toISOString();
  const moveTracks = db.prepare('UPDATE tracks SET album_id = ?, updated_at = ? WHERE album_id = ?');
  const updateKeep = db.prepare(
    'UPDATE albums SET album_artist = ?, cover_hash = COALESCE(cover_hash, ?), year = COALESCE(year, ?), updated_at = ? WHERE id = ?'
  );
  const deleteDup = db.prepare('DELETE FROM albums WHERE id = ?');

  const tx = db.transaction(() => {
    for (const group of byTitle.values()) {
      if (group.length < 2) continue;

      const visited = new Set<number>();
      for (let i = 0; i < group.length; i++) {
        if (visited.has(i)) continue;
        const cluster: AlbumCandidate[] = [];
        const stack = [i];
        visited.add(i);

        while (stack.length > 0) {
          const curIdx = stack.pop()!;
          const cur = group[curIdx];
          if (!cur) continue;
          cluster.push(cur);
          for (let j = 0; j < group.length; j++) {
            if (visited.has(j)) continue;
            const other = group[j];
            if (other && shouldMergeAlbums(cur, other, albumTitlesByDir)) {
              visited.add(j);
              stack.push(j);
            }
          }
        }

        if (cluster.length < 2) continue;

        // Prefer single/fewest artist credits (e.g. "Ado" over "Ado, HATSUNE MIKU", "Sou" over "Eve/ Sou").
        cluster.sort((a, b) => {
          if (a.artistTokens.size !== b.artistTokens.size) return a.artistTokens.size - b.artistTokens.size;
          if (a.track_count !== b.track_count) return b.track_count - a.track_count;
          if (a.album_artist.length !== b.album_artist.length) return a.album_artist.length - b.album_artist.length;
          return a.id.localeCompare(b.id);
        });

        const keep = cluster[0]!;
        let coverFill = keep.cover_hash;
        let yearFill = keep.year;

        // If merged albums had no shared artist (e.g. OST with multiple composers), use "Various Artists".
        let commonArtists = new Set<string>(keep.artistTokens);
        for (let k = 1; k < cluster.length; k++) {
          const dup = cluster[k]!;
          const nextCommon = new Set<string>();
          for (const tok of commonArtists) {
            if (dup.artistTokens.has(tok)) nextCommon.add(tok);
          }
          commonArtists = nextCommon;

          moveTracks.run(keep.id, nowIso, dup.id);
          if (!coverFill && dup.cover_hash) coverFill = dup.cover_hash;
          if (!yearFill && dup.year) yearFill = dup.year;
          deleteDup.run(dup.id);
          mergedCount++;
        }

        const nextAlbumArtist = commonArtists.size === 0 ? 'Various Artists' : keep.album_artist;
        if (nextAlbumArtist !== keep.album_artist || coverFill !== keep.cover_hash || yearFill !== keep.year) {
          updateKeep.run(nextAlbumArtist, coverFill, yearFill, nowIso, keep.id);
        }
      }
    }
  });
  tx();

  return mergedCount;
}

/**
 * Removes artists and albums that are no longer referenced by any track row.
 */
export function pruneOrphanedEntities(db: SqliteDb): { artists: number; albums: number } {
  const tx = db.transaction(() => {
    const albumsInfo = db
      .prepare('DELETE FROM albums WHERE id NOT IN (SELECT DISTINCT album_id FROM tracks)')
      .run();
    const artistsInfo = db
      .prepare(`
        DELETE FROM artists
        WHERE id NOT IN (SELECT DISTINCT artist_id FROM tracks)
          AND id NOT IN (SELECT DISTINCT artist_id FROM track_artists)
      `)
      .run();
    return { artists: artistsInfo.changes, albums: albumsInfo.changes };
  });
  return tx();
}
