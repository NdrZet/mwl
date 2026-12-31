import { splitArtistCredits } from './artists';

const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

const CYRILLIC_RE = /[\u0400-\u04FF]/;
const PUNCT_CLEAN_RE = /[^\p{L}\p{N}\s]+/gu;
const MULTI_SPACE_RE = /\s+/g;

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(PUNCT_CLEAN_RE, ' ')
    .replace(MULTI_SPACE_RE, ' ')
    .trim();
}

export function transliterateCyrillicToLatin(value: string): string {
  const normalized = normalizeSearchText(value);
  if (!CYRILLIC_RE.test(normalized)) return normalized;
  let out = '';
  for (const ch of normalized) {
    out += CYRILLIC_TO_LATIN[ch] ?? ch;
  }
  return out.replace(MULTI_SPACE_RE, ' ').trim();
}

export function normalizePrimaryArtist(artistName: string): string {
  const primary = splitArtistCredits(artistName)[0] ?? artistName;
  return normalizeSearchText(primary);
}

export function buildTrackDedupeKey(title: string, artistName: string): string {
  const normTitle = normalizeSearchText(title);
  const normArtist = normalizePrimaryArtist(artistName);
  return `${normTitle}::${normArtist}`;
}

export function buildAlbumDedupeKey(title: string, artistName: string): string {
  const normTitle = normalizeSearchText(title);
  const normArtist = normalizePrimaryArtist(artistName);
  return `${normTitle}::${normArtist}`;
}

export function buildArtistDedupeKey(name: string): string {
  return normalizeSearchText(name);
}

export function isFlacMimeOrPath(
  mimeType: string | null | undefined,
  relPath?: string | null | undefined
): boolean {
  const mime = (mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'audio/flac' || mime === 'audio/x-flac') return true;
  if (relPath && relPath.trim().toLowerCase().endsWith('.flac')) return true;
  return false;
}

/**
 * Bounded Damerau-Levenshtein distance with early exit when exceeding maxDist.
 */
export function boundedLevenshtein(a: string, b: string, maxDist: number): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb <= maxDist ? lb : maxDist + 1;
  if (lb === 0) return la <= maxDist ? la : maxDist + 1;

  let prev2 = new Array<number>(lb + 1);
  let prev = new Array<number>(lb + 1);
  let curr = new Array<number>(lb + 1);

  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = Math.min(
        (prev[j] ?? maxDist + 1) + 1,
        (curr[j - 1] ?? maxDist + 1) + 1,
        (prev[j - 1] ?? maxDist + 1) + cost
      );
      if (
        i > 1 &&
        j > 1 &&
        ca === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === cb
      ) {
        val = Math.min(val, (prev2[j - 2] ?? maxDist + 1) + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const swap = prev2;
    prev2 = prev;
    prev = curr;
    curr = swap;
  }

  return (prev[lb] ?? maxDist + 1) <= maxDist ? (prev[lb] ?? maxDist + 1) : maxDist + 1;
}

function maxTypoDistance(tokenLength: number): number {
  if (tokenLength <= 2) return 0;
  if (tokenLength <= 5) return 1;
  return 2;
}

function scoreFieldPair(
  qNorm: string,
  qTranslit: string,
  qTokens: string[],
  fieldRaw: string,
  fieldWeight: number
): number {
  if (!fieldRaw) return 0;
  const fNorm = normalizeSearchText(fieldRaw);
  if (!fNorm) return 0;

  if (fNorm === qNorm) return 100 * fieldWeight;
  if (fNorm.startsWith(qNorm)) return 85 * fieldWeight;
  if (fNorm.includes(qNorm)) return 70 * fieldWeight;

  const fTranslit = transliterateCyrillicToLatin(fNorm);
  if (qTranslit && fTranslit && (qTranslit !== qNorm || fTranslit !== fNorm)) {
    if (fTranslit === qTranslit) return 80 * fieldWeight;
    if (fTranslit.startsWith(qTranslit)) return 68 * fieldWeight;
    if (fTranslit.includes(qTranslit)) return 56 * fieldWeight;
  }

  const fTokens = fNorm.split(' ').filter(Boolean);
  const fTranslitTokens = fTranslit.split(' ').filter(Boolean);

  if (qTokens.length > 0) {
    let exactOrPrefixCount = 0;
    let fuzzySum = 0;
    let matchedCount = 0;

    for (let i = 0; i < qTokens.length; i++) {
      const qt = qTokens[i]!;
      const qtLatin = transliterateCyrillicToLatin(qt);
      if (fNorm.includes(qt) || (qtLatin.length >= 2 && fTranslit.includes(qtLatin))) {
        matchedCount++;
        if (fTokens.some((ft) => ft.startsWith(qt)) || fTranslitTokens.some((ft) => ft.startsWith(qtLatin))) {
          exactOrPrefixCount++;
        }
        continue;
      }

      const maxDist = maxTypoDistance(qt.length);
      if (maxDist > 0) {
        let bestDist = maxDist + 1;
        for (const ft of fTokens) {
          const d = boundedLevenshtein(qt, ft, maxDist);
          if (d < bestDist) bestDist = d;
          if (bestDist === 1) break;
        }
        if (bestDist > maxDist && qtLatin.length >= 3) {
          for (const ft of fTranslitTokens) {
            const d = boundedLevenshtein(qtLatin, ft, maxDist);
            if (d < bestDist) bestDist = d;
            if (bestDist === 1) break;
          }
        }
        if (bestDist <= maxDist) {
          matchedCount++;
          fuzzySum += bestDist === 1 ? 0.72 : 0.5;
        }
      }
    }

    if (matchedCount === qTokens.length) {
      const exactRatio = exactOrPrefixCount / qTokens.length;
      const base = exactOrPrefixCount > 0 ? 45 + exactRatio * 20 : 30 + (fuzzySum / qTokens.length) * 18;
      return base * fieldWeight;
    }
  }

  return 0;
}

/**
 * Computes a positive relevance score (> 0) for a query across weighted text fields
 * (supporting Cyrillic/Latin case-insensitivity, ё/е folding, transliteration, substring,
 * multi-token cross-field match, and bounded Damerau-Levenshtein fuzzy tolerance).
 * Returns 0 when the item does not match.
 */
export function scoreSearchMatch(
  query: string,
  weightedFields: ReadonlyArray<{ text: string; weight?: number }>
): number {
  const qNorm = normalizeSearchText(query);
  if (!qNorm) return 0;
  const qTranslit = transliterateCyrillicToLatin(qNorm);
  const qTokens = qNorm.split(' ').filter(Boolean);

  let bestScore = 0;
  for (const field of weightedFields) {
    const s = scoreFieldPair(qNorm, qTranslit, qTokens, field.text, field.weight ?? 1);
    if (s > bestScore) bestScore = s;
  }

  if (bestScore > 0) return bestScore;

  // Allow multi-token queries spanning fields (e.g. "artist title").
  if (qTokens.length >= 2) {
    const combined = weightedFields.map((f) => f.text).filter(Boolean).join(' ');
    return scoreFieldPair(qNorm, qTranslit, qTokens, combined, 0.85);
  }

  return 0;
}
