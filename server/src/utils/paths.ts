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

export function resolveCoverFile(cacheDir: string, coverHash: string, size: 'thumb' | 'full'): string | null {
  if (!/^[a-f0-9]{64}$/.test(coverHash)) return null;
  const subDir = path.join(cacheDir, 'covers', size);
  const fullPath = path.join(subDir, `${coverHash}.webp`);
  const resolved = path.resolve(fullPath);
  if (!resolved.startsWith(path.resolve(subDir) + path.sep)) return null;
  return fs.existsSync(resolved) ? resolved : null;
}

export function isValidLangCode(code: string): boolean {
  return /^[a-z]{2}(-[A-Z]{2})?$/.test(code);
}
