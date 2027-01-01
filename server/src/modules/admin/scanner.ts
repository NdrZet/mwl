import fs from 'fs';
import path from 'path';
import type { IAudioMetadata } from 'music-metadata';
import sharp from 'sharp';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import {
  collapseParentheticalArtistAliases,
  mergeDuplicateAlbums,
  pruneOrphanedEntities,
  splitArtistCredits,
  splitKnownCollaborations,
} from '../../utils/artists';
import { generateId, normalizeKey, sha256Hex } from '../../utils/crypto';
import { ALLOWED_AUDIO_EXTS, AUDIO_MIME_BY_EXT, SAFE_IMAGE_MIMES } from '../../utils/paths';
import { deriveAudioFeatures } from '../recommendations/audioAnalyzer';

const GENRE_SPLIT_RE = /[;/,|•\uff1b\uff0f\uff0c]+/;
const NATIVE_KEY_IDS = new Set([
  'tkey',
  'tke',
  'initialkey',
  'initial_key',
  'initial key',
  'key',
  '----:com.apple.itunes:initialkey',
  '----:com.apple.itunes:key',
  'txxx:initialkey',
  'txxx:key',
]);
const NATIVE_MOOD_IDS = new Set([
  'tmoo',
  'mood',
  '----:com.apple.itunes:mood',
  'txxx:mood',
]);
const NATIVE_BPM_IDS = new Set([
  'tbpm',
  'bpm',
  'fbpm',
  'tmpo',
  '----:com.apple.itunes:bpm',
]);

export interface ExtractedTrackMetadata {
  genres: string[];
  genresJson: string | null;
  primaryGenre: string | null;
  bpm: number | null;
  musicalKey: string | null;
  mood: string | null;
  language: string | null;
  recordLabel: string | null;
  originalYear: number | null;
  isrc: string | null;
  mbRecordingId: string | null;
  mbArtistId: string | null;
  replaygainDb: number | null;
}

export function parseGenresList(
  rawGenres?: readonly string[] | null,
  fallbackGenre?: string | null
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const inputs: string[] = [];
  if (rawGenres && rawGenres.length > 0) {
    for (const g of rawGenres) {
      if (typeof g === 'string' && g.trim()) inputs.push(g);
    }
  }
  if (inputs.length === 0 && typeof fallbackGenre === 'string' && fallbackGenre.trim()) {
    inputs.push(fallbackGenre);
  }
  for (const raw of inputs) {
    for (const part of raw.split(GENRE_SPLIT_RE)) {
      const cleaned = part.trim().replace(/\s+/g, ' ');
      if (!cleaned || cleaned.length > 64) continue;
      const norm = normalizeKey(cleaned);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      result.push(cleaned);
      if (result.length >= 16) return result;
    }
  }
  return result;
}

function parseClampedBpm(raw: unknown): number | null {
  let num: number | null = null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    num = raw;
  } else if (typeof raw === 'string') {
    const parsed = Number.parseFloat(raw.trim());
    if (Number.isFinite(parsed)) num = parsed;
  }
  if (num === null || num <= 0) return null;
  const clamped = Math.max(20, Math.min(300, num));
  return Math.round(clamped * 10) / 10;
}

function coerceTagText(value: unknown): string | null {
  if (typeof value === 'string') {
    const clean = value.trim().replace(/\s+/g, ' ');
    return clean.length > 0 ? clean : null;
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => coerceTagText(item))
      .filter((v): v is string => Boolean(v));
    return parts.length > 0 ? parts.join(', ') : null;
  }
  if (value && typeof value === 'object' && 'text' in value) {
    return coerceTagText((value as { text?: unknown }).text);
  }
  return null;
}

function findNativeTagText(
  native: IAudioMetadata['native'] | undefined,
  acceptedIds: ReadonlySet<string>
): string | null {
  if (!native) return null;
  for (const tagList of Object.values(native)) {
    if (!Array.isArray(tagList)) continue;
    for (const tag of tagList) {
      if (!tag || typeof tag.id !== 'string') continue;
      const idNorm = tag.id.trim().toLowerCase();
      if (!acceptedIds.has(idNorm)) continue;
      const text = coerceTagText(tag.value);
      if (text) return text;
    }
  }
  return null;
}

function parseOriginalYear(originalYear?: number, originalDate?: string): number | null {
  if (typeof originalYear === 'number' && Number.isFinite(originalYear)) {
    const y = Math.trunc(originalYear);
    if (y >= 1900 && y <= 2100) return y;
  }
  if (typeof originalDate === 'string' && originalDate.trim()) {
    const m = /\b(\d{4})\b/.exec(originalDate);
    if (m?.[1]) {
      const y = Number.parseInt(m[1], 10);
      if (Number.isFinite(y) && y >= 1900 && y <= 2100) return y;
    }
  }
  return null;
}

function parseReplayGainDb(raw: unknown, formatTrackGain?: number): number | null {
  let dbVal: number | null = null;
  if (raw && typeof raw === 'object' && 'dB' in raw) {
    const candidate = (raw as { dB?: unknown }).dB;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      dbVal = candidate;
    }
  } else if (typeof raw === 'number' && Number.isFinite(raw)) {
    dbVal = raw;
  } else if (typeof raw === 'string') {
    const m = /(-?\d+(?:\.\d+)?)/.exec(raw);
    if (m?.[1]) {
      const parsed = Number.parseFloat(m[1]);
      if (Number.isFinite(parsed)) dbVal = parsed;
    }
  }
  if (dbVal === null && typeof formatTrackGain === 'number' && Number.isFinite(formatTrackGain)) {
    dbVal = formatTrackGain;
  }
  if (dbVal === null || !Number.isFinite(dbVal)) return null;
  const clamped = Math.max(-40, Math.min(40, dbVal));
  return Math.round(clamped * 100) / 100;
}

function normalizeShortText(raw: unknown, maxLen: number): string | null {
  const text = coerceTagText(raw);
  if (!text) return null;
  return text.slice(0, maxLen).trim() || null;
}

function extractExtendedTags(meta: IAudioMetadata): ExtractedTrackMetadata {
  const common = meta.common;
  const genres = parseGenresList(common.genre);
  const nativeBpm = parseClampedBpm(findNativeTagText(meta.native, NATIVE_BPM_IDS));
  const commonBpm = parseClampedBpm(common.bpm);
  const bpm =
    nativeBpm !== null && (commonBpm === null || Math.trunc(nativeBpm) === Math.trunc(commonBpm))
      ? nativeBpm
      : commonBpm;
  const rawKey = normalizeShortText(common.key, 32) ?? normalizeShortText(findNativeTagText(meta.native, NATIVE_KEY_IDS), 32);
  const rawMood = normalizeShortText(common.mood, 200) ?? normalizeShortText(findNativeTagText(meta.native, NATIVE_MOOD_IDS), 200);
  const language = normalizeShortText(common.language, 32);
  const recordLabel = normalizeShortText(common.label?.[0], 120);
  const originalYear = parseOriginalYear(common.originalyear, common.originaldate);
  const isrcRaw = normalizeShortText(common.isrc?.[0], 32);
  const isrc = isrcRaw ? isrcRaw.toUpperCase() : null;
  const mbRecordingId = normalizeShortText(common.musicbrainz_recordingid || common.musicbrainz_trackid, 64);
  const mbArtistId = normalizeShortText(common.musicbrainz_artistid?.[0], 64);
  const replaygainDb = parseReplayGainDb(common.replaygain_track_gain, meta.format.trackGain);

  return {
    genres,
    genresJson: genres.length > 0 ? JSON.stringify(genres) : null,
    primaryGenre: genres[0] ?? null,
    bpm,
    musicalKey: rawKey,
    mood: rawMood,
    language,
    recordLabel,
    originalYear,
    isrc,
    mbRecordingId,
    mbArtistId,
    replaygainDb,
  };
}

function collectId3TrackTags(genres: readonly string[], mood: string | null): Array<{ tag: string; weight: number }> {
  const weights = new Map<string, number>();
  for (const g of genres) {
    const norm = normalizeKey(g);
    if (norm && norm.length <= 64) {
      weights.set(norm, Math.max(weights.get(norm) ?? 0, 1.0));
    }
  }
  if (mood) {
    for (const part of mood.split(GENRE_SPLIT_RE)) {
      const norm = normalizeKey(part);
      if (norm && norm.length <= 64) {
        weights.set(norm, Math.max(weights.get(norm) ?? 0, 0.9));
      }
    }
  }
  return [...weights.entries()].map(([tag, weight]) => ({ tag, weight }));
}

const FOLDER_COVER_NAMES = new Set([
  'cover.jpg',
  'cover.jpeg',
  'cover.png',
  'cover.webp',
  'folder.jpg',
  'folder.jpeg',
  'folder.png',
  'front.jpg',
  'front.png',
]);

export interface ScanJobRow {
  id: string;
  root_id: string | null;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  total_files: number;
  processed: number;
  added: number;
  updated: number;
  missing: number;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

export function formatScanJob(r: ScanJobRow) {
  return {
    id: r.id,
    rootId: r.root_id,
    status: r.status,
    totalFiles: r.total_files,
    processed: r.processed,
    added: r.added,
    updated: r.updated,
    missing: r.missing,
    error: r.error,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    createdAt: r.created_at,
  };
}

async function walkAudioFiles(rootRealPath: string): Promise<string[]> {
  const results: string[] = [];
  const visitedDirs = new Set<string>();

  async function walk(dir: string): Promise<void> {
    let realDir: string;
    try {
      realDir = await fs.promises.realpath(dir);
    } catch {
      return;
    }
    if (visitedDirs.has(realDir)) return;
    if (realDir !== rootRealPath && !realDir.startsWith(rootRealPath + path.sep)) return;
    visitedDirs.add(realDir);

    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(realDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(realDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ALLOWED_AUDIO_EXTS.has(ext)) {
          results.push(fullPath);
        }
      }
    }
  }

  await walk(rootRealPath);
  return results;
}

async function persistDerivedCover(cacheDir: string, imageBuffer: Buffer): Promise<string> {
  const coverHash = sha256Hex(imageBuffer);
  const thumbDir = path.join(cacheDir, 'covers', 'thumb');
  const fullDir = path.join(cacheDir, 'covers', 'full');
  const thumbPath = path.join(thumbDir, `${coverHash}.webp`);
  const fullPath = path.join(fullDir, `${coverHash}.webp`);

  try {
    await Promise.all([fs.promises.access(thumbPath), fs.promises.access(fullPath)]);
    return coverHash;
  } catch {
    // Generate missing derived images below.
  }

  await Promise.all([
    fs.promises.mkdir(thumbDir, { recursive: true }),
    fs.promises.mkdir(fullDir, { recursive: true }),
  ]);

  await Promise.all([
    sharp(imageBuffer)
      .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toFile(thumbPath),
    sharp(imageBuffer)
      .resize(800, 800, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 86 })
      .toFile(fullPath),
  ]);

  return coverHash;
}

async function findFolderCover(dir: string): Promise<Buffer | null> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  const candidates = entries
    .filter((e) => e.isFile() && FOLDER_COVER_NAMES.has(e.name.toLowerCase()))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

  for (const entry of candidates) {
    const candidate = path.join(dir, entry.name);
    try {
      const stat = await fs.promises.stat(candidate);
      if (stat.isFile() && stat.size > 0 && stat.size <= 15 * 1024 * 1024) {
        return await fs.promises.readFile(candidate);
      }
    } catch {
      continue;
    }
  }
  return null;
}

interface ParsedDirEntry {
  fullPath: string;
  relPath: string;
  stat: fs.Stats;
  mtimeMs: number;
  prev: { id: string; file_size: number; mtime_ms: number; is_available: number } | undefined;
  title: string;
  artistName: string;
  tagArtists: readonly string[] | null;
  rawAlbumArtist: string | null;
  rawAlbumTitle: string | null;
  compilation: boolean;
  year: number | null;
  genre: string | null;
  genres: string[];
  genresJson: string | null;
  bpm: number | null;
  musicalKey: string | null;
  mood: string | null;
  language: string | null;
  recordLabel: string | null;
  originalYear: number | null;
  isrc: string | null;
  mbRecordingId: string | null;
  mbArtistId: string | null;
  replaygainDb: number | null;
  durationSec: number;
  bitrateKbps: number | null;
  sampleRate: number | null;
  trackNo: number | null;
  discNo: number | null;
  mimeType: string;
  contentEtag: string;
  coverHash: string | null;
}

export class LibraryScanner {
  private isRunning = false;
  private activeJobId: string | null = null;
  private readonly cancelledJobs = new Set<string>();
  private activePromise: Promise<void> | null = null;

  constructor(private readonly config: AppConfig, private readonly db: SqliteDb) {
    // Recover stale jobs left in running/queued state after an unclean shutdown.
    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE scan_jobs
        SET status = 'failed', error = 'Interrupted by server restart', finished_at = ?
        WHERE status IN ('queued', 'running')
      `)
      .run(nowIso);
  }

  get active(): boolean {
    return this.isRunning;
  }

  get currentJobId(): string | null {
    return this.activeJobId;
  }

  async waitForIdle(timeoutMs = 30_000): Promise<boolean> {
    if (!this.activePromise) return true;
    const result = await Promise.race([
      this.activePromise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
    return result;
  }

  cancel(jobId: string): ScanJobRow | null {
    const job = this.db.prepare('SELECT * FROM scan_jobs WHERE id = ?').get(jobId) as ScanJobRow | undefined;
    if (!job) return null;
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return job;
    }

    this.cancelledJobs.add(jobId);
    if (this.activeJobId !== jobId && job.status === 'queued') {
      this.db
        .prepare("UPDATE scan_jobs SET status = 'cancelled', finished_at = ? WHERE id = ?")
        .run(new Date().toISOString(), jobId);
    }
    return this.db.prepare('SELECT * FROM scan_jobs WHERE id = ?').get(jobId) as ScanJobRow;
  }

  enqueue(rootId: string | null, forceRescan: boolean): ScanJobRow {
    if (this.isRunning) {
      throw new Error('SCAN_ALREADY_RUNNING');
    }

    const jobId = generateId();
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO scan_jobs (id, root_id, status, created_at) VALUES (?, ?, ?, ?)')
      .run(jobId, rootId, 'queued', now);

    this.isRunning = true;
    this.activeJobId = jobId;
    this.activePromise = this.runJob(jobId, rootId, forceRescan).finally(() => {
      this.isRunning = false;
      this.activeJobId = null;
      this.cancelledJobs.delete(jobId);
      this.activePromise = null;
    });

    return this.db.prepare('SELECT * FROM scan_jobs WHERE id = ?').get(jobId) as ScanJobRow;
  }

  /**
   * Indexes or updates a single audio file inside a registered library root immediately,
   * avoiding a full library walk on auto-persisted streams or resolved external tracks.
   */
  async indexSingleFile(
    rootId: string,
    absFilePath: string,
    metadataOverride?: {
      title?: string;
      artist?: string;
      album?: string;
      genre?: string | null;
      genres?: readonly string[] | null;
      year?: number | null;
      bpm?: number | null;
      replaygainDb?: number | null;
      isrc?: string | null;
    }
  ): Promise<string | null> {
    const root = this.db
      .prepare('SELECT id, path FROM library_roots WHERE id = ? AND is_enabled = 1')
      .get(rootId) as { id: string; path: string } | undefined;
    if (!root) return null;

    const rootReal = await fs.promises.realpath(root.path);
    const fileReal = await fs.promises.realpath(absFilePath);
    if (!fileReal.startsWith(rootReal + path.sep)) {
      throw new Error('File path escaped library root');
    }

    const stat = await fs.promises.stat(fileReal);
    if (!stat.isFile() || stat.size <= 0) return null;

    const relPath = path.relative(rootReal, fileReal).split(path.sep).join('/');
    const mtimeMs = Math.floor(stat.mtimeMs);
    const ext = path.extname(fileReal).toLowerCase();
    if (!ALLOWED_AUDIO_EXTS.has(ext)) return null;

    const mm = await import('music-metadata');
    let title = metadataOverride?.title?.trim() || path.basename(fileReal, path.extname(fileReal));
    let artistName = metadataOverride?.artist?.trim() || 'Unknown Artist';
    let tagArtists: readonly string[] | null = null;
    let rawAlbumArtist: string | null = null;
    let rawAlbumTitle: string | null = metadataOverride?.album?.trim() || null;
    let year: number | null =
      typeof metadataOverride?.year === 'number' && Number.isFinite(metadataOverride.year)
        ? Math.trunc(metadataOverride.year)
        : null;
    let genres: string[] = parseGenresList(metadataOverride?.genres, metadataOverride?.genre);
    let genre: string | null = genres[0] ?? null;
    let genresJson: string | null = genres.length > 0 ? JSON.stringify(genres) : null;
    let bpm: number | null = parseClampedBpm(metadataOverride?.bpm);
    let musicalKey: string | null = null;
    let mood: string | null = null;
    let language: string | null = null;
    let recordLabel: string | null = null;
    let originalYear: number | null = null;
    let isrc: string | null = normalizeShortText(metadataOverride?.isrc, 32)?.toUpperCase() ?? null;
    let mbRecordingId: string | null = null;
    let mbArtistId: string | null = null;
    let replaygainDb: number | null = parseReplayGainDb(metadataOverride?.replaygainDb);
    let durationSec = 0;
    let bitrateKbps: number | null = null;
    let sampleRate: number | null = null;
    let trackNo: number | null = null;
    let discNo: number | null = null;
    let coverHash: string | null = null;

    try {
      const meta = await mm.parseFile(fileReal, { skipCovers: false });
      const common = meta.common;
      const extTags = extractExtendedTags(meta);
      title = common.title?.trim() || title;
      artistName = common.artist?.trim() || common.artists?.[0]?.trim() || artistName;
      tagArtists = common.artists ?? null;
      rawAlbumArtist = common.albumartist?.trim() || null;
      rawAlbumTitle = common.album?.trim() || rawAlbumTitle;
      year = common.year ?? year;
      if (extTags.genres.length > 0) {
        genres = extTags.genres;
        genre = extTags.primaryGenre;
        genresJson = extTags.genresJson;
      }
      bpm = extTags.bpm ?? bpm;
      musicalKey = extTags.musicalKey;
      mood = extTags.mood;
      language = extTags.language;
      recordLabel = extTags.recordLabel;
      originalYear = extTags.originalYear;
      isrc = extTags.isrc ?? isrc;
      mbRecordingId = extTags.mbRecordingId;
      mbArtistId = extTags.mbArtistId;
      replaygainDb = extTags.replaygainDb ?? replaygainDb;
      durationSec = meta.format.duration ?? 0;
      bitrateKbps = meta.format.bitrate ? Math.round(meta.format.bitrate / 1000) : null;
      sampleRate = meta.format.sampleRate ?? null;
      trackNo = common.track?.no ?? null;
      discNo = common.disk?.no ?? null;

      const pic = common.picture?.[0];
      if (pic && SAFE_IMAGE_MIMES.has(pic.format)) {
        try {
          coverHash = await persistDerivedCover(this.config.cacheDir, Buffer.from(pic.data));
        } catch {
          coverHash = null;
        }
      }
    } catch {
      // Fall back to provided metadata override/filename when a synthetic/untagged file cannot be parsed.
    }

    if (!coverHash) {
      const folderBuf = await findFolderCover(path.dirname(fileReal));
      if (folderBuf) {
        try {
          coverHash = await persistDerivedCover(this.config.cacheDir, folderBuf);
        } catch {
          coverHash = null;
        }
      }
    }

    const mimeType = AUDIO_MIME_BY_EXT[ext] ?? 'application/octet-stream';
    const contentEtag = sha256Hex(`${relPath}:${stat.size}:${mtimeMs}`).slice(0, 24);
    const prev = this.db
      .prepare('SELECT id FROM tracks WHERE root_id = ? AND rel_path = ?')
      .get(root.id, relPath) as { id: string } | undefined;
    const trackId = prev?.id ?? generateId();
    const nowIso = new Date().toISOString();

    const findArtistStmt = this.db.prepare('SELECT id FROM artists WHERE norm_name = ?');
    const insertArtistStmt = this.db.prepare(
      'INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)'
    );
    const updateArtistMbidStmt = this.db.prepare(
      'UPDATE artists SET mb_artist_id = COALESCE(mb_artist_id, ?) WHERE id = ?'
    );
    const findAlbumStmt = this.db.prepare('SELECT id, cover_hash, year FROM albums WHERE norm_key = ?');
    const updateAlbumStmt = this.db.prepare(
      'UPDATE albums SET cover_hash = ?, year = ?, updated_at = ? WHERE id = ?'
    );
    const insertAlbumStmt = this.db.prepare(
      'INSERT INTO albums (id, title, norm_key, album_artist, year, cover_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const deleteId3TagsStmt = this.db.prepare(
      "DELETE FROM track_tags WHERE track_id = ? AND source = 'id3_tag'"
    );
    const upsertId3TagStmt = this.db.prepare(`
      INSERT OR REPLACE INTO track_tags (track_id, tag, weight, source, updated_at)
      VALUES (?, ?, ?, 'id3_tag', ?)
    `);
    const upsertTagFeaturesStmt = this.db.prepare(`
      INSERT INTO track_audio_features (
        track_id, lufs, lra, true_peak_db, bpm, musical_key,
        energy, chill, tempo_bucket, mood_tags_json,
        source, analyzed_at, file_mtime_ms
      ) VALUES (?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, 'tags', ?, ?)
      ON CONFLICT(track_id) DO UPDATE SET
        bpm = excluded.bpm,
        musical_key = excluded.musical_key,
        energy = excluded.energy,
        chill = excluded.chill,
        tempo_bucket = excluded.tempo_bucket,
        mood_tags_json = excluded.mood_tags_json,
        source = 'tags',
        analyzed_at = excluded.analyzed_at,
        file_mtime_ms = excluded.file_mtime_ms
      WHERE track_audio_features.source != 'ffmpeg_ebur128'
    `);

    const tx = this.db.transaction(() => {
      const artistCredits = splitArtistCredits(artistName, tagArtists);
      const artistIds: string[] = [];
      for (const name of artistCredits) {
        const norm = normalizeKey(name || 'Unknown Artist');
        const existing = findArtistStmt.get(norm) as { id: string } | undefined;
        if (existing) {
          artistIds.push(existing.id);
        } else {
          const id = generateId();
          insertArtistStmt.run(id, name.trim() || 'Unknown Artist', norm, nowIso);
          artistIds.push(id);
        }
      }
      const primaryArtistId = artistIds[0]!;
      if (mbArtistId) {
        updateArtistMbidStmt.run(mbArtistId, primaryArtistId);
      }
      const albumTitle = rawAlbumTitle || 'Unknown Album';
      const albumArtist = rawAlbumArtist || artistName;
      const normKey = `${normalizeKey(albumTitle)}::${normalizeKey(albumArtist)}`;
      let albumId: string;
      const existingAlbum = findAlbumStmt.get(normKey) as
        | { id: string; cover_hash: string | null; year: number | null }
        | undefined;
      if (existingAlbum) {
        albumId = existingAlbum.id;
        const nextCover = existingAlbum.cover_hash ?? coverHash;
        const nextYear = existingAlbum.year ?? year;
        if (nextCover !== existingAlbum.cover_hash || nextYear !== existingAlbum.year) {
          updateAlbumStmt.run(nextCover, nextYear, nowIso, albumId);
        }
      } else {
        albumId = generateId();
        insertAlbumStmt.run(albumId, albumTitle, normKey, albumArtist, year, coverHash, nowIso);
      }

      this.db
        .prepare(`
          INSERT INTO tracks (
            id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
            track_number, disc_number, year, genre, genres_json, bpm, musical_key, mood,
            language, record_label, original_year, isrc, mb_recording_id, mb_artist_id, replaygain_db,
            duration_sec, bitrate_kbps, sample_rate,
            mime_type, file_size, mtime_ms, content_etag, cover_hash, is_available,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
          ON CONFLICT(root_id, rel_path) DO UPDATE SET
            title = excluded.title,
            artist_id = excluded.artist_id,
            artist_name = excluded.artist_name,
            album_id = excluded.album_id,
            album_title = excluded.album_title,
            track_number = excluded.track_number,
            disc_number = excluded.disc_number,
            year = excluded.year,
            genre = excluded.genre,
            genres_json = excluded.genres_json,
            bpm = excluded.bpm,
            musical_key = excluded.musical_key,
            mood = excluded.mood,
            language = excluded.language,
            record_label = excluded.record_label,
            original_year = excluded.original_year,
            isrc = excluded.isrc,
            mb_recording_id = excluded.mb_recording_id,
            mb_artist_id = excluded.mb_artist_id,
            replaygain_db = excluded.replaygain_db,
            duration_sec = excluded.duration_sec,
            bitrate_kbps = excluded.bitrate_kbps,
            sample_rate = excluded.sample_rate,
            mime_type = excluded.mime_type,
            file_size = excluded.file_size,
            mtime_ms = excluded.mtime_ms,
            content_etag = excluded.content_etag,
            cover_hash = COALESCE(excluded.cover_hash, tracks.cover_hash),
            is_available = 1,
            updated_at = excluded.updated_at
        `)
        .run(
          trackId,
          root.id,
          relPath,
          title,
          primaryArtistId,
          artistName,
          albumId,
          albumTitle,
          trackNo,
          discNo,
          year,
          genre,
          genresJson,
          bpm,
          musicalKey,
          mood,
          language,
          recordLabel,
          originalYear,
          isrc,
          mbRecordingId,
          mbArtistId,
          replaygainDb,
          durationSec,
          bitrateKbps,
          sampleRate,
          mimeType,
          stat.size,
          mtimeMs,
          contentEtag,
          coverHash,
          nowIso,
          nowIso
        );

      this.db.prepare('DELETE FROM track_artists WHERE track_id = ?').run(trackId);
      const insLink = this.db.prepare(
        'INSERT OR IGNORE INTO track_artists (track_id, artist_id, position) VALUES (?, ?, ?)'
      );
      for (let i = 0; i < artistIds.length; i++) {
        insLink.run(trackId, artistIds[i], i);
      }

      deleteId3TagsStmt.run(trackId);
      for (const entry of collectId3TrackTags(genres, mood)) {
        upsertId3TagStmt.run(trackId, entry.tag, entry.weight, nowIso);
      }

      if (bpm !== null || replaygainDb !== null || Boolean(mood) || genres.length > 0) {
        const derived = deriveAudioFeatures({
          bpm,
          replayGainDb: replaygainDb,
          mood,
          genres,
          musicalKey,
        });
        upsertTagFeaturesStmt.run(
          trackId,
          bpm,
          musicalKey,
          derived.energy,
          derived.chill,
          derived.tempoBucket,
          JSON.stringify(derived.moodTags),
          nowIso,
          mtimeMs
        );
      }
    });
    tx();

    return trackId;
  }

  private async runJob(jobId: string, rootId: string | null, forceRescan: boolean): Promise<void> {
    if (this.cancelledJobs.has(jobId)) {
      this.db
        .prepare("UPDATE scan_jobs SET status = 'cancelled', finished_at = ? WHERE id = ?")
        .run(new Date().toISOString(), jobId);
      return;
    }

    const nowStart = new Date().toISOString();
    this.db
      .prepare("UPDATE scan_jobs SET status = 'running', started_at = ? WHERE id = ?")
      .run(nowStart, jobId);

    const findArtistStmt = this.db.prepare('SELECT id FROM artists WHERE norm_name = ?');
    const insertArtistStmt = this.db.prepare(
      'INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)'
    );
    const updateArtistMbidStmt = this.db.prepare(
      'UPDATE artists SET mb_artist_id = COALESCE(mb_artist_id, ?) WHERE id = ?'
    );
    const findAlbumStmt = this.db.prepare('SELECT id, cover_hash, year FROM albums WHERE norm_key = ?');
    const updateAlbumStmt = this.db.prepare(
      'UPDATE albums SET cover_hash = ?, year = ?, updated_at = ? WHERE id = ?'
    );
    const insertAlbumStmt = this.db.prepare(
      'INSERT INTO albums (id, title, norm_key, album_artist, year, cover_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const upsertTrackStmt = this.db.prepare(`
      INSERT INTO tracks (
        id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
        track_number, disc_number, year, genre, genres_json, bpm, musical_key, mood,
        language, record_label, original_year, isrc, mb_recording_id, mb_artist_id, replaygain_db,
        duration_sec, bitrate_kbps, sample_rate,
        mime_type, file_size, mtime_ms, content_etag, cover_hash, is_available,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(root_id, rel_path) DO UPDATE SET
        title = excluded.title,
        artist_id = excluded.artist_id,
        artist_name = excluded.artist_name,
        album_id = excluded.album_id,
        album_title = excluded.album_title,
        track_number = excluded.track_number,
        disc_number = excluded.disc_number,
        year = excluded.year,
        genre = excluded.genre,
        genres_json = excluded.genres_json,
        bpm = excluded.bpm,
        musical_key = excluded.musical_key,
        mood = excluded.mood,
        language = excluded.language,
        record_label = excluded.record_label,
        original_year = excluded.original_year,
        isrc = excluded.isrc,
        mb_recording_id = excluded.mb_recording_id,
        mb_artist_id = excluded.mb_artist_id,
        replaygain_db = excluded.replaygain_db,
        duration_sec = excluded.duration_sec,
        bitrate_kbps = excluded.bitrate_kbps,
        sample_rate = excluded.sample_rate,
        mime_type = excluded.mime_type,
        file_size = excluded.file_size,
        mtime_ms = excluded.mtime_ms,
        content_etag = excluded.content_etag,
        cover_hash = COALESCE(excluded.cover_hash, tracks.cover_hash),
        is_available = 1,
        updated_at = excluded.updated_at
    `);
    const deleteTrackArtistsStmt = this.db.prepare('DELETE FROM track_artists WHERE track_id = ?');
    const insertTrackArtistStmt = this.db.prepare(
      'INSERT OR IGNORE INTO track_artists (track_id, artist_id, position) VALUES (?, ?, ?)'
    );
    const deleteId3TagsStmt = this.db.prepare(
      "DELETE FROM track_tags WHERE track_id = ? AND source = 'id3_tag'"
    );
    const upsertId3TagStmt = this.db.prepare(`
      INSERT OR REPLACE INTO track_tags (track_id, tag, weight, source, updated_at)
      VALUES (?, ?, ?, 'id3_tag', ?)
    `);
    const upsertTagFeaturesStmt = this.db.prepare(`
      INSERT INTO track_audio_features (
        track_id, lufs, lra, true_peak_db, bpm, musical_key,
        energy, chill, tempo_bucket, mood_tags_json,
        source, analyzed_at, file_mtime_ms
      ) VALUES (?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, 'tags', ?, ?)
      ON CONFLICT(track_id) DO UPDATE SET
        bpm = excluded.bpm,
        musical_key = excluded.musical_key,
        energy = excluded.energy,
        chill = excluded.chill,
        tempo_bucket = excluded.tempo_bucket,
        mood_tags_json = excluded.mood_tags_json,
        source = 'tags',
        analyzed_at = excluded.analyzed_at,
        file_mtime_ms = excluded.file_mtime_ms
      WHERE track_audio_features.source != 'ffmpeg_ebur128'
    `);
    const markAvailableStmt = this.db.prepare(
      'UPDATE tracks SET is_available = 1, updated_at = ? WHERE id = ?'
    );
    const markMissingStmt = this.db.prepare(
      'UPDATE tracks SET is_available = 0, updated_at = ? WHERE id = ? AND is_available = 1'
    );
    const updateProgressStmt = this.db.prepare(
      'UPDATE scan_jobs SET total_files = ?, processed = ?, added = ?, updated = ?, missing = ? WHERE id = ?'
    );

    const getOrCreateArtist = (name: string, nowIso: string): string => {
      const norm = normalizeKey(name || 'Unknown Artist');
      const existing = findArtistStmt.get(norm) as { id: string } | undefined;
      if (existing) return existing.id;
      const id = generateId();
      insertArtistStmt.run(id, name.trim() || 'Unknown Artist', norm, nowIso);
      return id;
    };

    const getOrCreateAlbum = (
      title: string,
      albumArtist: string,
      year: number | null,
      coverHash: string | null,
      nowIso: string,
      allowOverwrite: boolean
    ): string => {
      const normKey = `${normalizeKey(title || 'Unknown Album')}::${normalizeKey(albumArtist || 'Unknown Artist')}`;
      const existing = findAlbumStmt.get(normKey) as
        | { id: string; cover_hash: string | null; year: number | null }
        | undefined;
      if (existing) {
        const nextCoverHash = allowOverwrite
          ? (coverHash ?? existing.cover_hash)
          : (existing.cover_hash ?? coverHash);
        const nextYear = allowOverwrite ? (year ?? existing.year) : (existing.year ?? year);
        if (nextCoverHash !== existing.cover_hash || nextYear !== existing.year) {
          updateAlbumStmt.run(nextCoverHash, nextYear, nowIso, existing.id);
        }
        return existing.id;
      }
      const id = generateId();
      insertAlbumStmt.run(
        id,
        title.trim() || 'Unknown Album',
        normKey,
        albumArtist.trim() || 'Unknown Artist',
        year,
        coverHash,
        nowIso
      );
      return id;
    };

    try {
      const roots = rootId
        ? (this.db
            .prepare('SELECT id, path FROM library_roots WHERE id = ? AND is_enabled = 1')
            .all(rootId) as Array<{ id: string; path: string }>)
        : (this.db
            .prepare('SELECT id, path FROM library_roots WHERE is_enabled = 1')
            .all() as Array<{ id: string; path: string }>);

      const mm = await import('music-metadata');
      let totalFiles = 0;
      let processed = 0;
      let added = 0;
      let updated = 0;
      let missing = 0;
      let warningNote: string | null = null;
      const folderCoverCache = new Map<string, string | null>();

      for (const root of roots) {
        if (this.cancelledJobs.has(jobId)) break;

        let rootReal: string;
        try {
          rootReal = await fs.promises.realpath(root.path);
        } catch {
          warningNote = `Root directory inaccessible: ${root.id}`;
          continue;
        }

        const files = await walkAudioFiles(rootReal);
        totalFiles += files.length;
        updateProgressStmt.run(totalFiles, processed, added, updated, missing, jobId);

        const existingMap = new Map<
          string,
          { id: string; file_size: number; mtime_ms: number; is_available: number; album_title: string; artist_name: string }
        >();
        const existingRows = this.db
          .prepare('SELECT id, rel_path, file_size, mtime_ms, is_available, album_title, artist_name FROM tracks WHERE root_id = ?')
          .all(root.id) as Array<{
          id: string;
          rel_path: string;
          file_size: number;
          mtime_ms: number;
          is_available: number;
          album_title: string;
          artist_name: string;
        }>;
        for (const row of existingRows) {
          existingMap.set(row.rel_path, row);
        }

        // Guard against wiping an entire root when a network share or external drive is unmounted/empty.
        if (existingRows.length > 0 && files.length === 0 && !forceRescan) {
          warningNote = `Skipped marking ${existingRows.length} tracks missing because root returned 0 files (check drive mount)`;
          console.warn(`[Scanner] ${warningNote}`);
          continue;
        }

        const seenRelPaths = new Set<string>();
        const filesByDir = new Map<string, string[]>();
        for (const fullPath of files) {
          const dir = path.dirname(fullPath);
          const list = filesByDir.get(dir);
          if (list) list.push(fullPath);
          else filesByDir.set(dir, [fullPath]);
        }

        for (const [dir, dirFiles] of filesByDir) {
          if (this.cancelledJobs.has(jobId)) break;

          const filesToParse: Array<{
            fullPath: string;
            relPath: string;
            stat: fs.Stats;
            mtimeMs: number;
            prev: { id: string; file_size: number; mtime_ms: number; is_available: number } | undefined;
          }> = [];
          const unchangedInDir: Array<{ id: string; album_title: string; artist_name: string; is_available: number }> = [];

          for (const fullPath of dirFiles) {
            const relPath = path.relative(rootReal, fullPath).split(path.sep).join('/');
            seenRelPaths.add(relPath);

            try {
              const stat = await fs.promises.stat(fullPath);
              const mtimeMs = Math.floor(stat.mtimeMs);
              const prev = existingMap.get(relPath);
              if (!forceRescan && prev && prev.file_size === stat.size && prev.mtime_ms === mtimeMs) {
                processed++;
                unchangedInDir.push(prev);
                if (processed % 10 === 0) {
                  updateProgressStmt.run(totalFiles, processed, added, updated, missing, jobId);
                }
                continue;
              }
              filesToParse.push({ fullPath, relPath, stat, mtimeMs, prev });
            } catch (err) {
              processed++;
              console.error(`Scan stat failed for ${relPath}:`, (err as Error).message);
            }
          }

          if (unchangedInDir.some((u) => u.is_available === 0)) {
            const nowIso = new Date().toISOString();
            const restoreTx = this.db.transaction(() => {
              for (const u of unchangedInDir) {
                if (u.is_available === 0) {
                  markAvailableStmt.run(nowIso, u.id);
                  updated++;
                }
              }
            });
            restoreTx();
          }

          if (filesToParse.length === 0) continue;

          // Resolve folder cover lazily once per directory (case-insensitive).
          const getFolderCover = async (): Promise<string | null> => {
            if (folderCoverCache.has(dir)) {
              return folderCoverCache.get(dir) ?? null;
            }
            const buf = await findFolderCover(dir);
            let hash: string | null = null;
            if (buf) {
              try {
                hash = await persistDerivedCover(this.config.cacheDir, buf);
              } catch {
                hash = null;
              }
            }
            folderCoverCache.set(dir, hash);
            return hash;
          };

          // Single parseFile pass per modified/new file in the directory.
          const parsedEntries: ParsedDirEntry[] = [];
          const albumArtistsByTitle = new Map<string, Set<string>>();

          for (const u of unchangedInDir) {
            const normAlbum = normalizeKey(u.album_title || '');
            if (!normAlbum || normAlbum === 'unknown album') continue;
            let set = albumArtistsByTitle.get(normAlbum);
            if (!set) {
              set = new Set<string>();
              albumArtistsByTitle.set(normAlbum, set);
            }
            set.add(normalizeKey(u.artist_name || 'Unknown Artist'));
          }

          for (const entry of filesToParse) {
            if (this.cancelledJobs.has(jobId)) break;
            const { fullPath, relPath, stat, mtimeMs, prev } = entry;
            processed++;

            try {
              const meta = await mm.parseFile(fullPath, { skipCovers: false });
              const common = meta.common;
              const title = common.title?.trim() || path.basename(fullPath, path.extname(fullPath));
              const artistName =
                common.artist?.trim() || common.artists?.[0]?.trim() || 'Unknown Artist';
              const rawAlbumArtist = common.albumartist?.trim() || null;
              const rawAlbumTitle = common.album?.trim() || null;
              const ext = path.extname(fullPath).toLowerCase();

              let coverHash: string | null = null;
              const pic = common.picture?.[0];
              if (pic && SAFE_IMAGE_MIMES.has(pic.format)) {
                try {
                  coverHash = await persistDerivedCover(this.config.cacheDir, Buffer.from(pic.data));
                } catch (err) {
                  console.error(`Cover resize failed for ${relPath}:`, (err as Error).message);
                }
              }
              if (!coverHash) {
                coverHash = await getFolderCover();
              }

              if (rawAlbumTitle) {
                const normAlbum = normalizeKey(rawAlbumTitle);
                let set = albumArtistsByTitle.get(normAlbum);
                if (!set) {
                  set = new Set<string>();
                  albumArtistsByTitle.set(normAlbum, set);
                }
                set.add(normalizeKey(artistName));
              }

              const extTags = extractExtendedTags(meta);
              parsedEntries.push({
                fullPath,
                relPath,
                stat,
                mtimeMs,
                prev,
                title,
                artistName,
                tagArtists: common.artists ?? null,
                rawAlbumArtist,
                rawAlbumTitle,
                compilation: common.compilation === true,
                year: common.year ?? null,
                genre: extTags.primaryGenre,
                genres: extTags.genres,
                genresJson: extTags.genresJson,
                bpm: extTags.bpm,
                musicalKey: extTags.musicalKey,
                mood: extTags.mood,
                language: extTags.language,
                recordLabel: extTags.recordLabel,
                originalYear: extTags.originalYear,
                isrc: extTags.isrc,
                mbRecordingId: extTags.mbRecordingId,
                mbArtistId: extTags.mbArtistId,
                replaygainDb: extTags.replaygainDb,
                durationSec: meta.format.duration ?? 0,
                bitrateKbps: meta.format.bitrate ? Math.round(meta.format.bitrate / 1000) : null,
                sampleRate: meta.format.sampleRate ?? null,
                trackNo: common.track?.no ?? null,
                discNo: common.disk?.no ?? null,
                mimeType: AUDIO_MIME_BY_EXT[ext] ?? 'application/octet-stream',
                contentEtag: sha256Hex(`${relPath}:${stat.size}:${mtimeMs}`).slice(0, 24),
                coverHash,
              });
            } catch (err) {
              console.error(`Scan failed for ${relPath}:`, (err as Error).message);
            }

            if (processed % 10 === 0) {
              updateProgressStmt.run(totalFiles, processed, added, updated, missing, jobId);
            }
          }

          if (parsedEntries.length > 0 && !this.cancelledJobs.has(jobId)) {
            const nowIso = new Date().toISOString();
            const commitDirTx = this.db.transaction(() => {
              for (const item of parsedEntries) {
                const isCompilation =
                  !item.rawAlbumArtist &&
                  Boolean(item.rawAlbumTitle) &&
                  (item.compilation ||
                    (albumArtistsByTitle.get(normalizeKey(item.rawAlbumTitle!))?.size ?? 0) > 1);
                const albumArtist =
                  item.rawAlbumArtist || (isCompilation ? 'Various Artists' : item.artistName);
                const albumTitle = item.rawAlbumTitle || 'Unknown Album';
                const artistCredits = splitArtistCredits(item.artistName, item.tagArtists);
                const artistIds = artistCredits.map((name) => getOrCreateArtist(name, nowIso));
                const artistId = artistIds[0]!;
                if (item.mbArtistId) {
                  updateArtistMbidStmt.run(item.mbArtistId, artistId);
                }
                const albumId = getOrCreateAlbum(
                  albumTitle,
                  albumArtist,
                  item.year,
                  item.coverHash,
                  nowIso,
                  forceRescan || Boolean(item.prev)
                );
                const trackId = item.prev?.id ?? generateId();

                upsertTrackStmt.run(
                  trackId,
                  root.id,
                  item.relPath,
                  item.title,
                  artistId,
                  item.artistName,
                  albumId,
                  albumTitle,
                  item.trackNo,
                  item.discNo,
                  item.year,
                  item.genre,
                  item.genresJson,
                  item.bpm,
                  item.musicalKey,
                  item.mood,
                  item.language,
                  item.recordLabel,
                  item.originalYear,
                  item.isrc,
                  item.mbRecordingId,
                  item.mbArtistId,
                  item.replaygainDb,
                  item.durationSec,
                  item.bitrateKbps,
                  item.sampleRate,
                  item.mimeType,
                  item.stat.size,
                  item.mtimeMs,
                  item.contentEtag,
                  item.coverHash,
                  nowIso,
                  nowIso
                );

                deleteTrackArtistsStmt.run(trackId);
                for (let i = 0; i < artistIds.length; i++) {
                  insertTrackArtistStmt.run(trackId, artistIds[i], i);
                }

                deleteId3TagsStmt.run(trackId);
                for (const entry of collectId3TrackTags(item.genres, item.mood)) {
                  upsertId3TagStmt.run(trackId, entry.tag, entry.weight, nowIso);
                }

                if (
                  item.bpm !== null ||
                  item.replaygainDb !== null ||
                  Boolean(item.mood) ||
                  item.genres.length > 0
                ) {
                  const derived = deriveAudioFeatures({
                    bpm: item.bpm,
                    replayGainDb: item.replaygainDb,
                    mood: item.mood,
                    genres: item.genres,
                    musicalKey: item.musicalKey,
                  });
                  upsertTagFeaturesStmt.run(
                    trackId,
                    item.bpm,
                    item.musicalKey,
                    derived.energy,
                    derived.chill,
                    derived.tempoBucket,
                    JSON.stringify(derived.moodTags),
                    nowIso,
                    item.mtimeMs
                  );
                }

                if (item.prev) updated++;
                else added++;
              }
            });
            commitDirTx();
            updateProgressStmt.run(totalFiles, processed, added, updated, missing, jobId);
          }
        }

        if (this.cancelledJobs.has(jobId)) break;

        const missingRows = [...existingMap.entries()].filter(
          ([relPath, row]) => !seenRelPaths.has(relPath) && row.is_available === 1
        );
        if (missingRows.length > 0) {
          const nowIso = new Date().toISOString();
          const missingTx = this.db.transaction(() => {
            for (const [, row] of missingRows) {
              const info = markMissingStmt.run(nowIso, row.id);
              if (info.changes > 0) missing++;
            }
          });
          missingTx();
        }
      }

      if (this.cancelledJobs.has(jobId)) {
        this.db
          .prepare(`
            UPDATE scan_jobs
            SET status = 'cancelled', total_files = ?, processed = ?, added = ?, updated = ?, missing = ?, finished_at = ?
            WHERE id = ?
          `)
          .run(totalFiles, processed, added, updated, missing, new Date().toISOString(), jobId);
        return;
      }

      if (added > 0 || updated > 0 || missing > 0 || forceRescan) {
        collapseParentheticalArtistAliases(this.db);
        splitKnownCollaborations(this.db);
        mergeDuplicateAlbums(this.db);
        pruneOrphanedEntities(this.db);
      }

      this.db
        .prepare(`
          UPDATE scan_jobs
          SET status = 'completed', total_files = ?, processed = ?, added = ?, updated = ?, missing = ?, error = ?, finished_at = ?
          WHERE id = ?
        `)
        .run(
          totalFiles,
          processed,
          added,
          updated,
          missing,
          warningNote,
          new Date().toISOString(),
          jobId
        );
    } catch (err) {
      this.db
        .prepare("UPDATE scan_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?")
        .run((err as Error).message, new Date().toISOString(), jobId);
    }
  }
}
