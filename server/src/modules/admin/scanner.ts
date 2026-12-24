import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { generateId, normalizeKey, sha256Hex } from '../../utils/crypto';
import { splitArtistCredits, collapseParentheticalArtistAliases, splitKnownCollaborations, mergeDuplicateAlbums } from '../../utils/artists';
import { ALLOWED_AUDIO_EXTS, AUDIO_MIME_BY_EXT, SAFE_IMAGE_MIMES } from '../../utils/paths';

const FOLDER_COVER_NAMES = ['cover.jpg', 'cover.png', 'cover.webp', 'folder.jpg', 'folder.png', 'front.jpg'];

export interface ScanJobRow {
  id: string;
  root_id: string | null;
  status: 'queued' | 'running' | 'completed' | 'failed';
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

  if (fs.existsSync(thumbPath) && fs.existsSync(fullPath)) {
    return coverHash;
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
  for (const name of FOLDER_COVER_NAMES) {
    const candidate = path.join(dir, name);
    try {
      const stat = await fs.promises.stat(candidate);
      if (stat.isFile() && stat.size <= 15 * 1024 * 1024) {
        return await fs.promises.readFile(candidate);
      }
    } catch {
      continue;
    }
  }
  return null;
}

export class LibraryScanner {
  private isRunning = false;

  constructor(private readonly config: AppConfig, private readonly db: SqliteDb) {}

  get active(): boolean {
    return this.isRunning;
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
    void this.runJob(jobId, rootId, forceRescan).finally(() => {
      this.isRunning = false;
    });

    return this.db.prepare('SELECT * FROM scan_jobs WHERE id = ?').get(jobId) as ScanJobRow;
  }

  private async runJob(jobId: string, rootId: string | null, forceRescan: boolean): Promise<void> {
    const nowStart = new Date().toISOString();
    this.db
      .prepare("UPDATE scan_jobs SET status = 'running', started_at = ? WHERE id = ?")
      .run(nowStart, jobId);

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

      const folderCoverCache = new Map<string, string | null>();

      const getOrCreateArtist = (name: string, nowIso: string): string => {
        const norm = normalizeKey(name || 'Unknown Artist');
        const existing = this.db
          .prepare('SELECT id FROM artists WHERE norm_name = ?')
          .get(norm) as { id: string } | undefined;
        if (existing) return existing.id;
        const id = generateId();
        this.db
          .prepare('INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)')
          .run(id, name.trim() || 'Unknown Artist', norm, nowIso);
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
        const existing = this.db
          .prepare('SELECT id, cover_hash, year FROM albums WHERE norm_key = ?')
          .get(normKey) as { id: string; cover_hash: string | null; year: number | null } | undefined;
        if (existing) {
          const nextCoverHash = allowOverwrite ? (coverHash ?? existing.cover_hash) : (existing.cover_hash ?? coverHash);
          const nextYear = allowOverwrite ? (year ?? existing.year) : (existing.year ?? year);
          if (nextCoverHash !== existing.cover_hash || nextYear !== existing.year) {
            this.db
              .prepare('UPDATE albums SET cover_hash = ?, year = ?, updated_at = ? WHERE id = ?')
              .run(nextCoverHash, nextYear, nowIso, existing.id);
          }
          return existing.id;
        }
        const id = generateId();
        this.db
          .prepare('INSERT INTO albums (id, title, norm_key, album_artist, year, cover_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(id, title.trim() || 'Unknown Album', normKey, albumArtist.trim() || 'Unknown Artist', year, coverHash, nowIso);
        return id;
      };

      const upsertTrack = this.db.prepare(`
        INSERT INTO tracks (
          id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
          track_number, disc_number, year, genre, duration_sec, bitrate_kbps, sample_rate,
          mime_type, file_size, mtime_ms, content_etag, cover_hash, is_available,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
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

      for (const root of roots) {
        let rootReal: string;
        try {
          rootReal = await fs.promises.realpath(root.path);
        } catch {
          continue;
        }

        const files = await walkAudioFiles(rootReal);
        totalFiles += files.length;
        this.db.prepare('UPDATE scan_jobs SET total_files = ? WHERE id = ?').run(totalFiles, jobId);

        const existingMap = new Map<
          string,
          { id: string; file_size: number; mtime_ms: number; is_available: number }
        >();
        const existingRows = this.db
          .prepare('SELECT id, rel_path, file_size, mtime_ms, is_available FROM tracks WHERE root_id = ?')
          .all(root.id) as Array<{
          id: string;
          rel_path: string;
          file_size: number;
          mtime_ms: number;
          is_available: number;
        }>;
        for (const row of existingRows) {
          existingMap.set(row.rel_path, row);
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
          const filesToParse: Array<{
            fullPath: string;
            relPath: string;
            stat: fs.Stats;
            mtimeMs: number;
            prev: { id: string; file_size: number; mtime_ms: number; is_available: number } | undefined;
          }> = [];

          for (const fullPath of dirFiles) {
            const relPath = path.relative(rootReal, fullPath).split(path.sep).join('/');
            seenRelPaths.add(relPath);
            processed++;

            try {
              const stat = await fs.promises.stat(fullPath);
              const mtimeMs = Math.floor(stat.mtimeMs);
              const prev = existingMap.get(relPath);
              if (!forceRescan && prev && prev.file_size === stat.size && prev.mtime_ms === mtimeMs) {
                if (prev.is_available === 0) {
                  this.db
                    .prepare('UPDATE tracks SET is_available = 1, updated_at = ? WHERE id = ?')
                    .run(new Date().toISOString(), prev.id);
                  updated++;
                }
                if (processed % 25 === 0) {
                  this.db
                    .prepare('UPDATE scan_jobs SET processed = ?, added = ?, updated = ? WHERE id = ?')
                    .run(processed, added, updated, jobId);
                }
                continue;
              }
              filesToParse.push({ fullPath, relPath, stat, mtimeMs, prev });
            } catch (err) {
              console.error(`Scan failed for ${relPath}:`, (err as Error).message);
              if (processed % 25 === 0) {
                this.db
                  .prepare('UPDATE scan_jobs SET processed = ?, added = ?, updated = ? WHERE id = ?')
                  .run(processed, added, updated, jobId);
              }
            }
          }

          if (filesToParse.length === 0) continue;

          // Pre-pass per directory without covers so compilation/soundtrack folders
          // lacking albumartist tags group into a single 'Various Artists' album.
          const albumArtistsByTitle = new Map<string, Set<string>>();
          if (dirFiles.length > 1) {
            for (const fullPath of dirFiles) {
              try {
                const preMeta = await mm.parseFile(fullPath, { skipCovers: true });
                const rawAlbum = preMeta.common.album?.trim();
                if (!rawAlbum) continue;
                const rawArtist =
                  preMeta.common.artist?.trim() || preMeta.common.artists?.[0]?.trim() || 'Unknown Artist';
                const normAlbum = normalizeKey(rawAlbum);
                const normArtist = normalizeKey(rawArtist);
                let artistSet = albumArtistsByTitle.get(normAlbum);
                if (!artistSet) {
                  artistSet = new Set<string>();
                  albumArtistsByTitle.set(normAlbum, artistSet);
                }
                artistSet.add(normArtist);
              } catch {
                // Individual parse errors are logged in the main pass below.
              }
            }
          }

          for (const entry of filesToParse) {
            const { fullPath, relPath, stat, mtimeMs, prev } = entry;
            try {
              const meta = await mm.parseFile(fullPath, { skipCovers: false });
              const common = meta.common;
              const title = common.title?.trim() || path.basename(fullPath, path.extname(fullPath));
              const artistName =
                common.artist?.trim() || common.artists?.[0]?.trim() || 'Unknown Artist';
              const rawAlbumArtist = common.albumartist?.trim();
              const rawAlbumTitle = common.album?.trim();
              const isCompilation =
                !rawAlbumArtist &&
                Boolean(rawAlbumTitle) &&
                (common.compilation === true ||
                  (albumArtistsByTitle.get(normalizeKey(rawAlbumTitle!))?.size ?? 0) > 1);
              const albumArtist = rawAlbumArtist || (isCompilation ? 'Various Artists' : artistName);
              const albumTitle = rawAlbumTitle || 'Unknown Album';
              const year = common.year ?? null;
              const genre = common.genre?.[0]?.trim() ?? null;
              const durationSec = meta.format.duration ?? 0;
              const bitrateKbps = meta.format.bitrate ? Math.round(meta.format.bitrate / 1000) : null;
              const sampleRate = meta.format.sampleRate ?? null;
              const ext = path.extname(fullPath).toLowerCase();
              const mimeType = AUDIO_MIME_BY_EXT[ext] ?? 'application/octet-stream';
              const contentEtag = sha256Hex(`${relPath}:${stat.size}:${mtimeMs}`).slice(0, 24);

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
                if (folderCoverCache.has(dir)) {
                  coverHash = folderCoverCache.get(dir) ?? null;
                } else {
                  const buf = await findFolderCover(dir);
                  if (buf) {
                    try {
                      coverHash = await persistDerivedCover(this.config.cacheDir, buf);
                    } catch {
                      coverHash = null;
                    }
                  }
                  folderCoverCache.set(dir, coverHash);
                }
              }

              const nowIso = new Date().toISOString();
              const artistCredits = splitArtistCredits(artistName, common.artists);
              const artistIds = artistCredits.map((name) => getOrCreateArtist(name, nowIso));
              const artistId = artistIds[0];
              const albumId = getOrCreateAlbum(
                albumTitle,
                albumArtist,
                year,
                coverHash,
                nowIso,
                forceRescan || Boolean(prev)
              );
              const trackId = prev?.id ?? generateId();

              upsertTrack.run(
                trackId,
                root.id,
                relPath,
                title,
                artistId,
                artistName,
                albumId,
                albumTitle,
                common.track?.no ?? null,
                common.disk?.no ?? null,
                year,
                genre,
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
              const linkArtist = this.db.prepare(
                'INSERT OR IGNORE INTO track_artists (track_id, artist_id, position) VALUES (?, ?, ?)'
              );
              for (let i = 0; i < artistIds.length; i++) {
                linkArtist.run(trackId, artistIds[i], i);
              }

              if (prev) updated++;
              else added++;
            } catch (err) {
              console.error(`Scan failed for ${relPath}:`, (err as Error).message);
            }
          }

          if (processed % 25 === 0) {
            this.db
              .prepare('UPDATE scan_jobs SET processed = ?, added = ?, updated = ? WHERE id = ?')
              .run(processed, added, updated, jobId);
          }
        }

        const nowIso = new Date().toISOString();
        const markMissing = this.db.prepare(
          'UPDATE tracks SET is_available = 0, updated_at = ? WHERE id = ? AND is_available = 1'
        );
        for (const [relPath, row] of existingMap) {
          if (!seenRelPaths.has(relPath)) {
            const info = markMissing.run(nowIso, row.id);
            if (info.changes > 0) missing++;
          }
        }
      }

      collapseParentheticalArtistAliases(this.db);
      splitKnownCollaborations(this.db);
      mergeDuplicateAlbums(this.db);

      this.db
        .prepare(`
          UPDATE scan_jobs
          SET status = 'completed', total_files = ?, processed = ?, added = ?, updated = ?, missing = ?, finished_at = ?
          WHERE id = ?
        `)
        .run(totalFiles, processed, added, updated, missing, new Date().toISOString(), jobId);
    } catch (err) {
      this.db
        .prepare("UPDATE scan_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?")
        .run((err as Error).message, new Date().toISOString(), jobId);
    }
  }
}
