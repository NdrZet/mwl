import fs from 'fs';
import path from 'path';

export const AUDIO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
};

export const ALLOWED_AUDIO_EXTS = new Set(Object.keys(AUDIO_MIME_BY_EXT));

export const SAFE_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

export function resolveContainedFile(rootPath: string, relPath: string): string | null {
  if (!rootPath || !relPath || path.isAbsolute(relPath)) return null;
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(rootPath);
  } catch {
    return null;
  }

  const candidate = path.resolve(realRoot, relPath);
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
    return null;
  }

  try {
    const realCandidate = fs.realpathSync(candidate);
    if (!realCandidate.startsWith(realRoot + path.sep)) {
      return null;
    }
    const stat = fs.statSync(realCandidate);
    return stat.isFile() ? realCandidate : null;
  } catch {
    return null;
  }
}

export async function resolveContainedFileAsync(
  rootPath: string,
  relPath: string
): Promise<string | null> {
  if (!rootPath || !relPath || path.isAbsolute(relPath)) return null;
  let realRoot: string;
  try {
    realRoot = await fs.promises.realpath(rootPath);
  } catch {
    return null;
  }

  const candidate = path.resolve(realRoot, relPath);
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
    return null;
  }

  try {
    const realCandidate = await fs.promises.realpath(candidate);
    if (!realCandidate.startsWith(realRoot + path.sep)) {
      return null;
    }
    const stat = await fs.promises.stat(realCandidate);
    return stat.isFile() ? realCandidate : null;
  } catch {
    return null;
  }
}

export function resolveCoverFile(
  cacheDir: string,
  coverHash: string,
  size: 'thumb' | 'full'
): string | null {
  if (!/^[a-f0-9]{64}$/.test(coverHash)) return null;
  const subDir = path.join(cacheDir, 'covers', size);
  const fullPath = path.join(subDir, `${coverHash}.webp`);
  const resolved = path.resolve(fullPath);
  if (!resolved.startsWith(path.resolve(subDir) + path.sep)) return null;
  return fs.existsSync(resolved) ? resolved : null;
}

export async function resolveCoverFileAsync(
  cacheDir: string,
  coverHash: string,
  size: 'thumb' | 'full'
): Promise<string | null> {
  if (!/^[a-f0-9]{64}$/.test(coverHash)) return null;
  const subDir = path.join(cacheDir, 'covers', size);
  const fullPath = path.join(subDir, `${coverHash}.webp`);
  const resolved = path.resolve(fullPath);
  if (!resolved.startsWith(path.resolve(subDir) + path.sep)) return null;
  try {
    const stat = await fs.promises.stat(resolved);
    return stat.isFile() ? resolved : null;
  } catch {
    return null;
  }
}

export function isValidLangCode(code: string): boolean {
  // Accept standard BCP-47 language tags like en, ru, pt-br, pt-BR, zh-Hans, zh-Hant, es-419.
  return /^[a-z]{2,3}(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|\d{3}))?$/.test(code);
}

export function sanitizeExternalHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizePathSegment(input: string, fallback = 'item', maxLen = 100): string {
  const cleaned = input
    .replace(/[\x00-\x1F\x7F]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\.\.+/g, '.')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned) return fallback;
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
  const safe = reserved.test(cleaned) ? `_${cleaned}` : cleaned;
  return safe.slice(0, maxLen).replace(/[.\s]+$/g, '') || fallback;
}

export function sanitizeAudioFileName(rawName: string): { fileName: string; ext: string } | null {
  const base = path.basename(rawName.replace(/\\/g, '/'));
  const ext = path.extname(base).toLowerCase();
  if (!ALLOWED_AUDIO_EXTS.has(ext)) return null;
  const stem = base.slice(0, base.length - ext.length);
  const safeStem = sanitizePathSegment(stem, 'track', 120);
  return { fileName: `${safeStem}${ext}`, ext };
}
