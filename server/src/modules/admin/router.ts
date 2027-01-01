import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { Request, Router } from 'express';
import { z } from 'zod';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { rebuildTracksFts } from '../../db/migrations';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { pruneOrphanedEntities, splitArtistCredits } from '../../utils/artists';
import { formatAuditLog, AuditLogRow, recordAuditLog } from '../../utils/audit';
import { escapeLikePattern, generateId, generateOpaqueToken, normalizeKey, sha256Hex } from '../../utils/crypto';
import { sanitizeAudioFileName } from '../../utils/paths';
import {
  getServerSettings,
  resolveImportRoot,
  serverSettingsPatchSchema,
  updateServerSettings,
} from '../../utils/settings';
import { formatUser, hashPassword } from '../auth/router';
import { formatTrack, TrackRow } from '../library/router';
import { RecommendationsService } from '../recommendations/service';
import type { RecInspectRequest, RecJobKind } from '../recommendations/types';
import { formatScanJob, LibraryScanner, ScanJobRow } from './scanner';

const createInviteSchema = z.object({
  emailHint: z.string().email().optional(),
  ttlHours: z.coerce.number().int().min(1).max(720).default(72),
});

const patchUserSchema = z.object({
  isActive: z.boolean().optional(),
  role: z.enum(['admin', 'member']).optional(),
  newPassword: z.string().min(8).max(128).optional(),
});

const createRootSchema = z.object({
  label: z.string().trim().min(1).max(80),
  path: z.string().trim().min(1),
});

const patchRootSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  isEnabled: z.boolean().optional(),
});

const enqueueScanSchema = z.object({
  rootId: z.string().min(1).optional(),
  forceRescan: z.boolean().default(false),
});

const adminTracksQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  unavailableOnly: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const patchTrackSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  artistName: z.string().trim().min(1).max(300).optional(),
  albumTitle: z.string().trim().min(1).max(300).optional(),
  year: z.coerce.number().int().min(1900).max(2100).nullable().optional(),
  genre: z.string().trim().max(120).nullable().optional(),
  trackNumber: z.coerce.number().int().min(1).max(999).nullable().optional(),
  discNumber: z.coerce.number().int().min(1).max(99).nullable().optional(),
});

const analyticsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  action: z.string().trim().max(80).optional(),
});

const recAnalyticsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

const optionalNullableTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined));

const recInspectBodySchema = z.object({
  userId: z.string().trim().min(1).max(128),
  mode: z.enum(['home', 'radio', 'similar_artists']).default('home'),
  seedTrackId: optionalNullableTrimmed(160),
  seedArtistId: optionalNullableTrimmed(160),
  mood: optionalNullableTrimmed(64),
  localHour: z.coerce.number().int().min(0).max(23).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  includeExternal: z.boolean().default(false),
  explorationWeight: z.coerce.number().finite().min(0).max(1).optional(),
});

const recJobsQuerySchema = z.object({
  kind: z
    .union([z.enum(['rebuild_index', 'enrich_metadata', 'audio_analysis']), z.literal('')])
    .optional()
    .transform((v) => (v ? v : undefined)),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const recRebuildBodySchema = z.object({
  force: z.boolean().default(false),
});

const recEnrichBodySchema = z.object({
  limit: z.coerce.number().int().min(1).max(5000).optional(),
  force: z.boolean().default(false),
  includeTracks: z.boolean().optional(),
  includeArtists: z.boolean().optional(),
});

const recAnalyzeAudioBodySchema = z.object({
  limit: z.coerce.number().int().min(1).max(5000).optional(),
  force: z.boolean().default(false),
});

const recClearCacheBodySchema = z.object({
  userId: optionalNullableTrimmed(128),
  includeExternalCache: z.boolean().default(false),
});

const REC_CACHE_INVALIDATING_SETTINGS = new Set<string>([
  'discoverEnabled',
  'flacOnlySearch',
  'externalMetadataEnabled',
  'listenBrainzEnabled',
  'lastfmEnabled',
  'audioAnalysisEnabled',
  'recPreset',
  'recExplorationWeight',
  'recDiversityStrength',
  'recCfWeight',
  'recContentWeight',
  'recGraphWeight',
  'recAudioWeight',
  'recCooldownHours',
  'recExternalSlotRatio',
  'recDailyMixCount',
]);

async function safeDirSizeBytes(dirPath: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += await safeDirSizeBytes(full);
      } else if (entry.isFile()) {
        try {
          const stat = await fs.promises.stat(full);
          total += stat.size;
        } catch {
          // Ignore disappeared temp files.
        }
      }
    }
  } catch {
    return 0;
  }
  return total;
}

async function safeFileSizeBytes(filePath: string): Promise<number> {
  if (filePath === ':memory:') return 0;
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

async function readStreamWithLimit(req: Request, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Errors.validation(`Upload exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB)`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

function parseSingleMultipartFile(
  body: Buffer,
  contentType: string
): { fileName: string; data: Buffer; rootId?: string } | null {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary) return null;

  const delimiter = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');
  let pos = body.indexOf(delimiter);
  let foundFile: { fileName: string; data: Buffer } | null = null;
  let rootId: string | undefined;

  while (pos !== -1) {
    pos += delimiter.length;
    // Closing boundary "--"
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) break;
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) pos += 2;

    const nextDelim = body.indexOf(delimiter, pos);
    if (nextDelim === -1) break;
    const part = body.subarray(pos, nextDelim);
    const sepIdx = part.indexOf(headerSep);
    if (sepIdx !== -1) {
      const headersRaw = part.subarray(0, sepIdx).toString('utf8');
      let partData = part.subarray(sepIdx + headerSep.length);
      // Trim trailing CRLF before boundary delimiter.
      if (partData.length >= 2 && partData[partData.length - 2] === 0x0d && partData[partData.length - 1] === 0x0a) {
        partData = partData.subarray(0, partData.length - 2);
      }

      const nameMatch = /name="([^"]+)"/i.exec(headersRaw);
      const fileMatch = /filename\*=UTF-8''([^;\r\n]+)|filename="([^"]+)"/i.exec(headersRaw);
      if (fileMatch) {
        let rawFileName = fileMatch[1] ?? fileMatch[2] ?? '';
        if (fileMatch[1]) {
          try {
            rawFileName = decodeURIComponent(rawFileName);
          } catch {
            // Keep raw string if invalid percent-encoding.
          }
        }
        foundFile = { fileName: rawFileName, data: partData };
      } else if (nameMatch?.[1] === 'rootId') {
        const val = partData.toString('utf8').trim();
        if (val) rootId = val;
      }
    }
    pos = nextDelim;
  }

  if (!foundFile) return null;
  return { ...foundFile, rootId };
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '-',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('');
}

async function clearDirectoryContents(targetDir: string): Promise<{ filesRemoved: number; bytesFreed: number }> {
  let filesRemoved = 0;
  let bytesFreed = 0;
  try {
    const entries = await fs.promises.readdir(targetDir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(targetDir, entry.name);
      if (entry.isDirectory()) {
        const sub = await clearDirectoryContents(full);
        filesRemoved += sub.filesRemoved;
        bytesFreed += sub.bytesFreed;
        await fs.promises.rmdir(full).catch(() => {});
      } else if (entry.isFile()) {
        try {
          const stat = await fs.promises.stat(full);
          bytesFreed += stat.size;
          await fs.promises.unlink(full);
          filesRemoved++;
        } catch {
          // Ignore raced removal.
        }
      }
    }
  } catch {
    return { filesRemoved: 0, bytesFreed: 0 };
  }
  return { filesRemoved, bytesFreed };
}

export function createAdminRouter(
  config: AppConfig,
  db: SqliteDb,
  scanner: LibraryScanner,
  recommendations?: RecommendationsService
) {
  const router = Router();
  const backupDir = path.join(config.cacheDir, 'backups');

  const requireRecommendations = (): RecommendationsService => {
    if (!recommendations) {
      throw Errors.serviceUnavailable(
        'RECOMMENDATIONS_UNAVAILABLE',
        'Recommendations service is unavailable'
      );
    }
    return recommendations;
  };

  // --- Overview & Analytics ---

  router.get(
    '/overview',
    asyncHandler(async (_req, res) => {
      const mem = process.memoryUsage();
      const [dbBytes, walBytes, cacheBytes, coverCacheBytes, discoverCoverBytes] = await Promise.all([
        safeFileSizeBytes(config.dbPath),
        safeFileSizeBytes(config.dbPath === ':memory:' ? ':memory:' : `${config.dbPath}-wal`),
        safeDirSizeBytes(config.cacheDir),
        safeDirSizeBytes(path.join(config.cacheDir, 'covers')),
        safeDirSizeBytes(path.join(config.cacheDir, 'discover-covers')),
      ]);

      const totalsRow = db
        .prepare(`
          SELECT
            (SELECT COUNT(*) FROM tracks) AS tracks,
            (SELECT COUNT(*) FROM tracks WHERE is_available = 1) AS available_tracks,
            (SELECT COUNT(*) FROM tracks WHERE is_available = 0) AS unavailable_tracks,
            (SELECT COALESCE(SUM(file_size), 0) FROM tracks WHERE is_available = 1) AS total_audio_bytes,
            (SELECT COUNT(*) FROM albums) AS albums,
            (SELECT COUNT(*) FROM artists) AS artists,
            (SELECT COUNT(*) FROM playlists) AS playlists,
            (SELECT COUNT(*) FROM users) AS users,
            (SELECT COUNT(*) FROM sessions WHERE revoked_at IS NULL AND expires_at > ?) AS active_sessions,
            (SELECT COUNT(*) FROM play_events) AS total_plays,
            (SELECT COUNT(*) FROM likes) AS likes
        `)
        .get(new Date().toISOString()) as {
        tracks: number;
        available_tracks: number;
        unavailable_tracks: number;
        total_audio_bytes: number;
        albums: number;
        artists: number;
        playlists: number;
        users: number;
        active_sessions: number;
        total_plays: number;
        likes: number;
      };

      const formats = db
        .prepare(`
          SELECT mime_type AS format, COUNT(*) AS count, COALESCE(SUM(file_size), 0) AS bytes
          FROM tracks
          WHERE is_available = 1
          GROUP BY mime_type
          ORDER BY bytes DESC, count DESC
        `)
        .all() as Array<{ format: string; count: number; bytes: number }>;

      const recentJobs = (
        db.prepare('SELECT * FROM scan_jobs ORDER BY created_at DESC LIMIT 10').all() as ScanJobRow[]
      ).map(formatScanJob);
      const activeJob =
        recentJobs.find((j) => j.status === 'running' || j.status === 'queued') ?? null;

      const recentAudit = (
        db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 15').all() as AuditLogRow[]
      ).map(formatAuditLog);

      res.json({
        uptimeSec: Math.round(process.uptime()),
        nodeVersion: process.version,
        memory: {
          rssBytes: mem.rss,
          heapUsedBytes: mem.heapUsed,
          heapTotalBytes: mem.heapTotal,
        },
        storage: {
          dbBytes,
          walBytes,
          cacheBytes,
          coverCacheBytes: coverCacheBytes + discoverCoverBytes,
          totalAudioBytes: totalsRow.total_audio_bytes,
        },
        totals: {
          tracks: totalsRow.tracks,
          availableTracks: totalsRow.available_tracks,
          unavailableTracks: totalsRow.unavailable_tracks,
          albums: totalsRow.albums,
          artists: totalsRow.artists,
          playlists: totalsRow.playlists,
          users: totalsRow.users,
          activeSessions: totalsRow.active_sessions,
          totalPlays: totalsRow.total_plays,
          likes: totalsRow.likes,
        },
        formats,
        scanner: {
          activeJob,
          recentJobs,
        },
        recentAudit,
      });
    })
  );

  router.get(
    '/analytics',
    asyncHandler(async (req, res) => {
      const q = analyticsQuerySchema.parse(req.query);
      const now = new Date();
      const startMs = now.getTime() - (q.days - 1) * 86_400_000;
      const startDate = new Date(Date.UTC(new Date(startMs).getUTCFullYear(), new Date(startMs).getUTCMonth(), new Date(startMs).getUTCDate()));
      const sinceIso = startDate.toISOString();

      const dailyRaw = db
        .prepare(`
          SELECT substr(played_at, 1, 10) AS date,
                 COUNT(*) AS plays,
                 COALESCE(SUM(listened_sec), 0) AS listened_sec
          FROM play_events
          WHERE played_at >= ?
          GROUP BY substr(played_at, 1, 10)
          ORDER BY date ASC
        `)
        .all(sinceIso) as Array<{ date: string; plays: number; listened_sec: number }>;

      const dailyMap = new Map(dailyRaw.map((d) => [d.date, d]));
      const dailyPlays: Array<{ date: string; plays: number; listenedSec: number }> = [];
      for (let i = 0; i < q.days; i++) {
        const d = new Date(startDate.getTime() + i * 86_400_000);
        const key = d.toISOString().slice(0, 10);
        const hit = dailyMap.get(key);
        dailyPlays.push({
          date: key,
          plays: hit?.plays ?? 0,
          listenedSec: Math.round(hit?.listened_sec ?? 0),
        });
      }

      const topTracks = (
        db
          .prepare(`
            SELECT t.id, t.title, t.artist_name, t.cover_hash,
                   COUNT(pe.id) AS plays, COALESCE(SUM(pe.listened_sec), 0) AS listened_sec
            FROM play_events pe
            JOIN tracks t ON t.id = pe.track_id
            WHERE pe.played_at >= ?
            GROUP BY t.id
            ORDER BY plays DESC, listened_sec DESC
            LIMIT 20
          `)
          .all(sinceIso) as Array<{
          id: string;
          title: string;
          artist_name: string;
          cover_hash: string | null;
          plays: number;
          listened_sec: number;
        }>
      ).map((r) => ({
        id: r.id,
        title: r.title,
        artistName: r.artist_name,
        plays: r.plays,
        listenedSec: Math.round(r.listened_sec),
        coverHash: r.cover_hash,
      }));

      const topArtists = (
        db
          .prepare(`
            SELECT ar.id, ar.name, ar.thumb_url,
                   COUNT(DISTINCT pe.id) AS plays, COALESCE(SUM(pe.listened_sec), 0) AS listened_sec
            FROM play_events pe
            JOIN track_artists ta ON ta.track_id = pe.track_id
            JOIN artists ar ON ar.id = ta.artist_id
            WHERE pe.played_at >= ?
            GROUP BY ar.id
            ORDER BY plays DESC, listened_sec DESC
            LIMIT 20
          `)
          .all(sinceIso) as Array<{
          id: string;
          name: string;
          thumb_url: string | null;
          plays: number;
          listened_sec: number;
        }>
      ).map((r) => ({
        id: r.id,
        name: r.name,
        plays: r.plays,
        listenedSec: Math.round(r.listened_sec),
        thumbUrl: r.thumb_url,
      }));

      const topUsers = (
        db
          .prepare(`
            SELECT u.id, u.username, u.role,
                   COUNT(pe.id) AS plays, COALESCE(SUM(pe.listened_sec), 0) AS listened_sec
            FROM users u
            LEFT JOIN play_events pe ON pe.user_id = u.id AND pe.played_at >= ?
            GROUP BY u.id
            ORDER BY plays DESC, listened_sec DESC
            LIMIT 20
          `)
          .all(sinceIso) as Array<{
          id: string;
          username: string;
          role: string;
          plays: number;
          listened_sec: number;
        }>
      ).map((r) => ({
        id: r.id,
        username: r.username,
        role: r.role,
        plays: r.plays,
        listenedSec: Math.round(r.listened_sec),
      }));

      const hourlyRaw = db
        .prepare(`
          SELECT CAST(substr(played_at, 12, 2) AS INTEGER) AS hour, COUNT(*) AS plays
          FROM play_events
          WHERE played_at >= ?
          GROUP BY hour
        `)
        .all(sinceIso) as Array<{ hour: number; plays: number }>;
      const hourlyMap = new Map(hourlyRaw.map((h) => [h.hour, h.plays]));
      const hourlyDistribution = Array.from({ length: 24 }, (_, hour) => ({
        hour,
        plays: hourlyMap.get(hour) ?? 0,
      }));

      const healthRow = db
        .prepare(`
          SELECT
            COUNT(*) AS total_plays,
            SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END) AS completed_plays,
            SUM(CASE WHEN skipped = 1 THEN 1 ELSE 0 END) AS skipped_plays,
            SUM(CASE WHEN COALESCE(is_fast_skip, 0) = 1 THEN 1 ELSE 0 END) AS fast_skip_plays
          FROM play_events
          WHERE played_at >= ?
        `)
        .get(sinceIso) as {
        total_plays: number;
        completed_plays: number | null;
        skipped_plays: number | null;
        fast_skip_plays: number | null;
      };
      const totalHealthPlays = healthRow.total_plays || 0;
      const completedPlays = healthRow.completed_plays ?? 0;
      const skippedPlays = healthRow.skipped_plays ?? 0;
      const fastSkipPlays = healthRow.fast_skip_plays ?? 0;
      const recommendationHealth = {
        totalPlays: totalHealthPlays,
        completedPlays,
        skippedPlays,
        fastSkipPlays,
        completionRate: totalHealthPlays > 0 ? Number((completedPlays / totalHealthPlays).toFixed(4)) : 0,
        skipRate: totalHealthPlays > 0 ? Number((skippedPlays / totalHealthPlays).toFixed(4)) : 0,
        fastSkipRate: totalHealthPlays > 0 ? Number((fastSkipPlays / totalHealthPlays).toFixed(4)) : 0,
      };

      res.json({
        days: q.days,
        dailyPlays,
        topTracks,
        topArtists,
        topUsers,
        hourlyDistribution,
        recommendationHealth,
      });
    })
  );

  // --- Invites ---

  router.get(
    '/invites',
    asyncHandler(async (_req, res) => {
      const rows = db
        .prepare(`
          SELECT i.id, i.email_hint, i.expires_at, i.used_at, i.created_at,
                 u.username AS used_by_username
          FROM invites i
          LEFT JOIN users u ON u.id = i.used_by
          ORDER BY i.created_at DESC
          LIMIT 100
        `)
        .all() as Array<{
        id: string;
        email_hint: string | null;
        expires_at: string;
        used_at: string | null;
        created_at: string;
        used_by_username: string | null;
      }>;

      res.json({
        items: rows.map((r) => ({
          id: r.id,
          emailHint: r.email_hint,
          expiresAt: r.expires_at,
          usedAt: r.used_at,
          usedByUsername: r.used_by_username,
          createdAt: r.created_at,
        })),
      });
    })
  );

  router.post(
    '/invites',
    asyncHandler(async (req, res) => {
      const body = createInviteSchema.parse(req.body ?? {});
      const inviteCode = generateOpaqueToken(24);
      const id = generateId();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + body.ttlHours * 3_600_000);

      db.prepare(`
        INSERT INTO invites (id, code_hash, created_by, email_hint, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, sha256Hex(inviteCode), req.user!.id, body.emailHint ?? null, expiresAt.toISOString(), now.toISOString());

      recordAuditLog(db, req.user!, 'invite.create', 'invite', id, {
        emailHint: body.emailHint ?? null,
        ttlHours: body.ttlHours,
      });

      res.status(201).json({
        id,
        inviteCode,
        emailHint: body.emailHint ?? null,
        expiresAt: expiresAt.toISOString(),
        createdAt: now.toISOString(),
      });
    })
  );

  router.delete(
    '/invites/:id',
    asyncHandler(async (req, res) => {
      const inviteId = String(req.params.id);
      const existing = db
        .prepare('SELECT id, used_at FROM invites WHERE id = ?')
        .get(inviteId) as { id: string; used_at: string | null } | undefined;
      if (!existing) throw Errors.notFound('Invite not found');
      if (existing.used_at !== null) {
        throw Errors.conflict('Cannot revoke an invite that has already been used');
      }
      db.prepare('DELETE FROM invites WHERE id = ?').run(inviteId);
      recordAuditLog(db, req.user!, 'invite.delete', 'invite', inviteId);
      res.status(204).end();
    })
  );

  // --- Users & Sessions ---

  router.get(
    '/users',
    asyncHandler(async (_req, res) => {
      const rows = db
        .prepare(`
          SELECT u.id, u.username, u.email, u.role, u.is_active, u.created_at,
                 (SELECT COUNT(*) FROM play_events pe WHERE pe.user_id = u.id) AS play_count
          FROM users u
          ORDER BY u.created_at ASC
        `)
        .all() as Array<{
        id: string;
        username: string;
        email: string | null;
        role: 'admin' | 'member';
        is_active: number;
        created_at: string;
        play_count: number;
      }>;
      res.json({
        items: rows.map((r) => ({
          ...formatUser(r),
          playCount: r.play_count,
        })),
      });
    })
  );

  router.patch(
    '/users/:id',
    asyncHandler(async (req, res) => {
      const body = patchUserSchema.parse(req.body ?? {});
      const targetId = String(req.params.id);
      const existing = db
        .prepare('SELECT id, username, email, role, is_active, created_at FROM users WHERE id = ?')
        .get(targetId) as
        | {
            id: string;
            username: string;
            email: string | null;
            role: 'admin' | 'member';
            is_active: number;
            created_at: string;
          }
        | undefined;
      if (!existing) throw Errors.notFound('User not found');

      if (targetId === req.user!.id && body.isActive === false) {
        throw Errors.validation('Cannot deactivate your own admin account');
      }
      if (targetId === req.user!.id && body.role === 'member') {
        throw Errors.validation('Cannot demote your own admin account');
      }

      const nextActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : existing.is_active;
      const nextRole = body.role ?? existing.role;
      const nowIso = new Date().toISOString();

      if (existing.role === 'admin' && (nextRole !== 'admin' || nextActive === 0)) {
        const activeAdmins = (
          db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1").get() as {
            cnt: number;
          }
        ).cnt;
        if (activeAdmins <= 1) {
          throw Errors.validation('Cannot deactivate or demote the last active admin');
        }
      }

      if (body.newPassword) {
        const nextHash = await hashPassword(body.newPassword);
        db.prepare('UPDATE users SET is_active = ?, role = ?, password_hash = ?, updated_at = ? WHERE id = ?')
          .run(nextActive, nextRole, nextHash, nowIso, targetId);
        // Revoke existing sessions on admin password reset.
        db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
          .run(nowIso, targetId);
      } else {
        db.prepare('UPDATE users SET is_active = ?, role = ?, updated_at = ? WHERE id = ?')
          .run(nextActive, nextRole, nowIso, targetId);
      }

      if (nextActive === 0) {
        db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
          .run(nowIso, targetId);
      }

      recordAuditLog(db, req.user!, 'user.update', 'user', targetId, {
        username: existing.username,
        isActive: nextActive === 1,
        role: nextRole,
        passwordReset: Boolean(body.newPassword),
      });

      const updated = db
        .prepare('SELECT id, username, email, role, is_active, created_at FROM users WHERE id = ?')
        .get(targetId) as typeof existing;
      res.json(formatUser(updated));
    })
  );

  router.delete(
    '/users/:id',
    asyncHandler(async (req, res) => {
      const targetId = String(req.params.id);
      if (targetId === req.user!.id) {
        throw Errors.validation('Cannot delete your own admin account');
      }
      const existing = db
        .prepare('SELECT id, username, role, is_active FROM users WHERE id = ?')
        .get(targetId) as { id: string; username: string; role: string; is_active: number } | undefined;
      if (!existing) throw Errors.notFound('User not found');

      if (existing.role === 'admin' && existing.is_active === 1) {
        const activeAdmins = (
          db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1").get() as {
            cnt: number;
          }
        ).cnt;
        if (activeAdmins <= 1) {
          throw Errors.validation('Cannot delete the last active admin');
        }
      }

      // Null out invites created_by / used_by references before deleting user (FK without ON DELETE CASCADE).
      const delTx = db.transaction(() => {
        db.prepare('UPDATE invites SET used_by = NULL WHERE used_by = ?').run(targetId);
        db.prepare('DELETE FROM invites WHERE created_by = ?').run(targetId);
        db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
      });
      delTx();

      recordAuditLog(db, req.user!, 'user.delete', 'user', targetId, {
        username: existing.username,
      });
      res.status(204).end();
    })
  );

  router.get(
    '/users/:id/sessions',
    asyncHandler(async (req, res) => {
      const targetId = String(req.params.id);
      const exists = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId);
      if (!exists) throw Errors.notFound('User not found');

      const rows = db
        .prepare(`
          SELECT id, device_name, platform, last_used_at, expires_at, revoked_at, created_at
          FROM sessions
          WHERE user_id = ?
          ORDER BY (revoked_at IS NOT NULL) ASC, last_used_at DESC
          LIMIT 100
        `)
        .all(targetId) as Array<{
        id: string;
        device_name: string;
        platform: string;
        last_used_at: string;
        expires_at: string;
        revoked_at: string | null;
        created_at: string;
      }>;

      res.json({
        items: rows.map((r) => ({
          id: r.id,
          deviceName: r.device_name,
          platform: r.platform,
          isCurrent: r.id === req.user!.sessionId,
          isActive: r.revoked_at === null && Date.parse(r.expires_at) > Date.now(),
          lastUsedAt: r.last_used_at,
          expiresAt: r.expires_at,
          revokedAt: r.revoked_at,
          createdAt: r.created_at,
        })),
      });
    })
  );

  router.delete(
    '/sessions/:id',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      const info = db
        .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
        .run(new Date().toISOString(), sessionId);
      if (info.changes === 0) throw Errors.notFound('Active session not found');
      recordAuditLog(db, req.user!, 'session.revoke', 'session', sessionId);
      res.status(204).end();
    })
  );

  // --- Library Roots (mounted at both /library/roots and /roots alias) ---

  const listRootsHandler = asyncHandler(async (_req, res) => {
    const rows = db
      .prepare(`
        SELECT r.id, r.label, r.path, r.is_enabled, r.created_at,
               (SELECT COUNT(*) FROM tracks t WHERE t.root_id = r.id) AS track_count
        FROM library_roots r
        ORDER BY r.created_at ASC
      `)
      .all() as Array<{
      id: string;
      label: string;
      path: string;
      is_enabled: number;
      created_at: string;
      track_count: number;
    }>;
    res.json({
      items: rows.map((r) => ({
        id: r.id,
        label: r.label,
        path: r.path,
        isEnabled: r.is_enabled === 1,
        trackCount: r.track_count,
        createdAt: r.created_at,
      })),
    });
  });

  const createRootHandler = asyncHandler(async (req, res) => {
    const body = createRootSchema.parse(req.body);
    let realPath: string;
    try {
      realPath = await fs.promises.realpath(body.path);
      const stat = await fs.promises.stat(realPath);
      if (!stat.isDirectory()) throw Errors.validation('Path is not a directory');
    } catch (err) {
      if (err && typeof err === 'object' && 'status' in err) throw err;
      throw Errors.validation('Directory does not exist or is not accessible');
    }

    const id = generateId();
    const now = new Date().toISOString();
    try {
      db.prepare('INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, ?, ?, 1, ?)')
        .run(id, body.label, realPath, now);
    } catch {
      throw Errors.conflict('Library root path is already registered');
    }

    recordAuditLog(db, req.user!, 'root.create', 'library_root', id, { label: body.label, path: realPath });

    res.status(201).json({
      id,
      label: body.label,
      path: realPath,
      isEnabled: true,
      trackCount: 0,
      createdAt: now,
    });
  });

  const patchRootHandler = asyncHandler(async (req, res) => {
    const rootId = String(req.params.id);
    const body = patchRootSchema.parse(req.body ?? {});
    const existing = db
      .prepare('SELECT id, label, path, is_enabled, created_at FROM library_roots WHERE id = ?')
      .get(rootId) as
      | { id: string; label: string; path: string; is_enabled: number; created_at: string }
      | undefined;
    if (!existing) throw Errors.notFound('Library root not found');

    const label = body.label ?? existing.label;
    const isEnabled = body.isEnabled !== undefined ? (body.isEnabled ? 1 : 0) : existing.is_enabled;
    db.prepare('UPDATE library_roots SET label = ?, is_enabled = ? WHERE id = ?').run(label, isEnabled, rootId);

    const trackCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM tracks WHERE root_id = ?').get(rootId) as { cnt: number }
    ).cnt;
    recordAuditLog(db, req.user!, 'root.update', 'library_root', rootId, {
      label,
      isEnabled: isEnabled === 1,
    });

    res.json({
      id: rootId,
      label,
      path: existing.path,
      isEnabled: isEnabled === 1,
      trackCount,
      createdAt: existing.created_at,
    });
  });

  const deleteRootHandler = asyncHandler(async (req, res) => {
    const rootId = String(req.params.id);
    const force = req.query.force === 'true';
    const existing = db
      .prepare('SELECT id, label, path FROM library_roots WHERE id = ?')
      .get(rootId) as { id: string; label: string; path: string } | undefined;
    if (!existing) throw Errors.notFound('Library root not found');

    const trackCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM tracks WHERE root_id = ?').get(rootId) as { cnt: number }
    ).cnt;
    if (trackCount > 0 && !force) {
      throw Errors.conflict(
        `Library root still has ${trackCount} indexed track(s). Pass ?force=true to remove root and indexed entries.`
      );
    }

    const delTx = db.transaction(() => {
      if (trackCount > 0) {
        db.prepare('DELETE FROM tracks WHERE root_id = ?').run(rootId);
      }
      db.prepare('DELETE FROM library_roots WHERE id = ?').run(rootId);
    });
    delTx();
    if (trackCount > 0) pruneOrphanedEntities(db);

    recordAuditLog(db, req.user!, 'root.delete', 'library_root', rootId, {
      label: existing.label,
      removedTracks: trackCount,
    });
    res.status(204).end();
  });

  router.get('/roots', listRootsHandler);
  router.post('/roots', createRootHandler);
  router.patch('/roots/:id', patchRootHandler);
  router.delete('/roots/:id', deleteRootHandler);

  router.get('/library/roots', listRootsHandler);
  router.post('/library/roots', createRootHandler);
  router.patch('/library/roots/:id', patchRootHandler);
  router.delete('/library/roots/:id', deleteRootHandler);

  // --- Tracks Catalog Management ---

  router.get(
    '/tracks',
    asyncHandler(async (req, res) => {
      const q = adminTracksQuerySchema.parse(req.query);
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (q.unavailableOnly === 'true') {
        conditions.push('t.is_available = 0');
      }
      if (q.q) {
        const like = `%${escapeLikePattern(q.q)}%`;
        conditions.push(
          "(t.title LIKE ? ESCAPE '\\' OR t.artist_name LIKE ? ESCAPE '\\' OR t.album_title LIKE ? ESCAPE '\\' OR t.rel_path LIKE ? ESCAPE '\\')"
        );
        params.push(like, like, like, like);
      }
      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const total = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM tracks t ${whereSql}`).get(...params) as { cnt: number }
      ).cnt;

      const rows = db
        .prepare(`
          SELECT t.id, t.title, t.artist_id, t.artist_name, t.album_id, t.album_title,
                 t.track_number, t.disc_number, t.year, t.genre, t.duration_sec,
                 t.bitrate_kbps, t.sample_rate, t.mime_type, t.file_size, t.content_etag,
                 t.cover_hash, t.is_available, t.created_at, t.updated_at,
                 0 AS is_liked
          FROM tracks t
          ${whereSql}
          ORDER BY t.updated_at DESC, t.title COLLATE NOCASE ASC
          LIMIT ? OFFSET ?
        `)
        .all(...params, q.limit, q.offset) as TrackRow[];

      res.json({
        tracks: rows.map(formatTrack),
        total,
        limit: q.limit,
        offset: q.offset,
      });
    })
  );

  router.patch(
    '/tracks/:id',
    asyncHandler(async (req, res) => {
      const trackId = String(req.params.id);
      const body = patchTrackSchema.parse(req.body ?? {});
      const existing = db
        .prepare('SELECT * FROM tracks WHERE id = ?')
        .get(trackId) as (TrackRow & { root_id: string; rel_path: string }) | undefined;
      if (!existing) throw Errors.notFound('Track not found');

      const nextTitle = body.title ?? existing.title;
      const nextArtistName = body.artistName ?? existing.artist_name;
      const nextAlbumTitle = body.albumTitle ?? existing.album_title;
      const nextYear = body.year !== undefined ? body.year : existing.year;
      const nextGenre = body.genre !== undefined ? body.genre : existing.genre;
      const nextTrackNo = body.trackNumber !== undefined ? body.trackNumber : existing.track_number;
      const nextDiscNo = body.discNumber !== undefined ? body.discNumber : existing.disc_number;
      const nowIso = new Date().toISOString();

      const updateTx = db.transaction(() => {
        let nextArtistId = existing.artist_id;
        let artistIds: string[] | null = null;
        if (body.artistName && body.artistName !== existing.artist_name) {
          const credits = splitArtistCredits(nextArtistName);
          artistIds = [];
          for (const credit of credits) {
            const norm = normalizeKey(credit);
            const ar = db.prepare('SELECT id FROM artists WHERE norm_name = ?').get(norm) as
              | { id: string }
              | undefined;
            if (ar) {
              artistIds.push(ar.id);
            } else {
              const id = generateId();
              db.prepare('INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)')
                .run(id, credit, norm, nowIso);
              artistIds.push(id);
            }
          }
          nextArtistId = artistIds[0]!;
        }

        let nextAlbumId = existing.album_id;
        if (body.albumTitle && body.albumTitle !== existing.album_title) {
          const normKey = `${normalizeKey(nextAlbumTitle)}::${normalizeKey(nextArtistName)}`;
          const al = db.prepare('SELECT id FROM albums WHERE norm_key = ?').get(normKey) as
            | { id: string }
            | undefined;
          if (al) {
            nextAlbumId = al.id;
          } else {
            const id = generateId();
            db.prepare('INSERT INTO albums (id, title, norm_key, album_artist, year, cover_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
              .run(id, nextAlbumTitle, normKey, nextArtistName, nextYear, existing.cover_hash, nowIso);
            nextAlbumId = id;
          }
        }

        db.prepare(`
          UPDATE tracks
          SET title = ?, artist_id = ?, artist_name = ?, album_id = ?, album_title = ?,
              year = ?, genre = ?, track_number = ?, disc_number = ?, updated_at = ?
          WHERE id = ?
        `).run(
          nextTitle,
          nextArtistId,
          nextArtistName,
          nextAlbumId,
          nextAlbumTitle,
          nextYear,
          nextGenre,
          nextTrackNo,
          nextDiscNo,
          nowIso,
          trackId
        );

        if (artistIds) {
          db.prepare('DELETE FROM track_artists WHERE track_id = ?').run(trackId);
          const ins = db.prepare('INSERT OR IGNORE INTO track_artists (track_id, artist_id, position) VALUES (?, ?, ?)');
          for (let i = 0; i < artistIds.length; i++) ins.run(trackId, artistIds[i], i);
        }
      });
      updateTx();
      pruneOrphanedEntities(db);

      recordAuditLog(db, req.user!, 'track.update', 'track', trackId, body as Record<string, unknown>);

      const updated = db
        .prepare(`
          SELECT t.*, 0 AS is_liked FROM tracks t WHERE t.id = ?
        `)
        .get(trackId) as TrackRow;
      res.json(formatTrack(updated));
    })
  );

  router.delete(
    '/tracks/unavailable',
    asyncHandler(async (req, res) => {
      const info = db.prepare('DELETE FROM tracks WHERE is_available = 0').run();
      if (info.changes > 0) pruneOrphanedEntities(db);
      recordAuditLog(db, req.user!, 'tracks.purge_unavailable', 'track', null, {
        deletedCount: info.changes,
      });
      res.json({ deletedCount: info.changes });
    })
  );

  // --- Audio File Upload ---

  router.post(
    '/upload-track',
    asyncHandler(async (req, res) => {
      const settings = getServerSettings(db, config);
      const maxBytes = settings.maxUploadMb * 1024 * 1024;
      const contentType = String(req.headers['content-type'] || '').toLowerCase();

      let rawFileName = '';
      let requestedRootId: string | undefined;
      let fileBuffer: Buffer;

      if (contentType.startsWith('multipart/form-data')) {
        const bodyBuf = await readStreamWithLimit(req, maxBytes + 1024 * 1024);
        const parsed = parseSingleMultipartFile(bodyBuf, String(req.headers['content-type'] || ''));
        if (!parsed) throw Errors.validation('Multipart request missing audio file field');
        rawFileName = parsed.fileName;
        requestedRootId =
          parsed.rootId ??
          (typeof req.headers['x-root-id'] === 'string' ? req.headers['x-root-id'].trim() : undefined);
        fileBuffer = parsed.data;
      } else {
        const headerFileName = req.headers['x-file-name'];
        if (typeof headerFileName !== 'string' || !headerFileName.trim()) {
          throw Errors.validation('Missing X-File-Name header');
        }
        try {
          rawFileName = decodeURIComponent(headerFileName.trim());
        } catch {
          rawFileName = headerFileName.trim();
        }
        requestedRootId =
          typeof req.headers['x-root-id'] === 'string' && req.headers['x-root-id'].trim()
            ? req.headers['x-root-id'].trim()
            : undefined;
        fileBuffer = await readStreamWithLimit(req, maxBytes);
      }

      if (fileBuffer.length === 0) {
        throw Errors.validation('Uploaded audio file is empty');
      }
      if (fileBuffer.length > maxBytes) {
        throw Errors.validation(`Upload exceeds maximum allowed size (${settings.maxUploadMb} MB)`);
      }

      const sanitized = sanitizeAudioFileName(rawFileName);
      if (!sanitized) {
        throw Errors.validation(
          'Unsupported audio file extension. Allowed: .mp3, .flac, .m4a, .ogg, .opus, .wav, .aac, .webm'
        );
      }

      let targetRoot: { id: string; label: string; path: string } | null = null;
      if (requestedRootId) {
        targetRoot =
          (db
            .prepare('SELECT id, label, path FROM library_roots WHERE id = ? AND is_enabled = 1')
            .get(requestedRootId) as { id: string; label: string; path: string } | undefined) ?? null;
        if (!targetRoot) throw Errors.notFound('Requested library root not found or disabled');
      } else {
        targetRoot = resolveImportRoot(db, config);
        if (!targetRoot) throw Errors.validation('No enabled library root configured');
      }

      const rootReal = await fs.promises.realpath(targetRoot.path);
      const uploadsDir = path.join(rootReal, 'Uploads');
      await fs.promises.mkdir(uploadsDir, { recursive: true });

      let finalFileName = sanitized.fileName;
      let destPath = path.join(uploadsDir, finalFileName);
      if (fs.existsSync(destPath)) {
        const stem = sanitized.fileName.slice(0, sanitized.fileName.length - sanitized.ext.length);
        finalFileName = `${stem}-${generateId().slice(0, 8)}${sanitized.ext}`;
        destPath = path.join(uploadsDir, finalFileName);
      }

      const resolvedDest = path.resolve(destPath);
      if (!resolvedDest.startsWith(rootReal + path.sep)) {
        throw Errors.forbidden('Upload path escaped library root boundary');
      }

      await fs.promises.writeFile(resolvedDest, fileBuffer);
      const relPath = path.relative(rootReal, resolvedDest).split(path.sep).join('/');

      let scanQueued = false;
      let scanJobId: string | null = null;
      if (!scanner.active) {
        try {
          const job = scanner.enqueue(targetRoot.id, false);
          scanQueued = true;
          scanJobId = job.id;
        } catch {
          scanQueued = false;
        }
      }

      recordAuditLog(db, req.user!, 'track.upload', 'library_root', targetRoot.id, {
        fileName: finalFileName,
        relPath,
        sizeBytes: fileBuffer.length,
        scanJobId,
      });

      res.status(201).json({
        ok: true,
        rootId: targetRoot.id,
        fileName: finalFileName,
        relPath,
        sizeBytes: fileBuffer.length,
        scanQueued,
        scanJobId,
      });
    })
  );

  // --- Scanner ---

  router.get(
    '/scan',
    asyncHandler(async (_req, res) => {
      const rows = db
        .prepare('SELECT * FROM scan_jobs ORDER BY created_at DESC LIMIT 20')
        .all() as ScanJobRow[];
      res.json({ items: rows.map(formatScanJob) });
    })
  );

  router.post(
    '/scan',
    asyncHandler(async (req, res) => {
      const body = enqueueScanSchema.parse(req.body ?? {});
      if (body.rootId) {
        const root = db
          .prepare('SELECT id FROM library_roots WHERE id = ? AND is_enabled = 1')
          .get(body.rootId);
        if (!root) throw Errors.notFound('Library root not found');
      }

      try {
        const job = scanner.enqueue(body.rootId ?? null, body.forceRescan);
        recordAuditLog(db, req.user!, 'scan.start', 'scan_job', job.id, {
          rootId: body.rootId ?? null,
          forceRescan: body.forceRescan,
        });
        res.status(202).json(formatScanJob(job));
      } catch (err) {
        if ((err as Error).message === 'SCAN_ALREADY_RUNNING') {
          throw Errors.conflict('A library scan is already in progress');
        }
        throw err;
      }
    })
  );

  router.post(
    '/scan/:jobId/cancel',
    asyncHandler(async (req, res) => {
      const jobId = String(req.params.jobId);
      const updated = scanner.cancel(jobId);
      if (!updated) throw Errors.notFound('Scan job not found');
      recordAuditLog(db, req.user!, 'scan.cancel', 'scan_job', jobId);
      res.json(formatScanJob(updated));
    })
  );

  router.get(
    '/scan/:jobId',
    asyncHandler(async (req, res) => {
      const job = db
        .prepare('SELECT * FROM scan_jobs WHERE id = ?')
        .get(req.params.jobId) as ScanJobRow | undefined;
      if (!job) throw Errors.notFound('Scan job not found');
      res.json(formatScanJob(job));
    })
  );

  // --- Settings ---

  router.get(
    '/settings',
    asyncHandler(async (_req, res) => {
      res.json({
        ...getServerSettings(db, config),
        slskdApiKeyConfigured: Boolean(config.slskdApiKey),
        lastfmConfigured: Boolean(config.lastfmApiKey),
      });
    })
  );

  router.patch(
    '/settings',
    asyncHandler(async (req, res) => {
      const patch = serverSettingsPatchSchema.parse(req.body ?? {});
      if (patch.importRootId) {
        const root = db
          .prepare('SELECT id FROM library_roots WHERE id = ?')
          .get(patch.importRootId);
        if (!root) throw Errors.validation('importRootId does not match an existing library root');
      }
      const updated = updateServerSettings(db, config, patch);
      const shouldClearRecCache = Object.keys(patch).some((k) =>
        REC_CACHE_INVALIDATING_SETTINGS.has(k)
      );
      if (shouldClearRecCache && recommendations) {
        try {
          await recommendations.clearCache({});
        } catch (err) {
          console.warn('[AdminSettings] Failed to invalidate rec home cache:', (err as Error).message);
        }
      }
      recordAuditLog(db, req.user!, 'settings.update', 'server_settings', null, patch as Record<string, unknown>);
      res.json({
        ...updated,
        slskdApiKeyConfigured: Boolean(config.slskdApiKey),
        lastfmConfigured: Boolean(config.lastfmApiKey),
      });
    })
  );

  // --- Recommendations Control Center ---

  router.get(
    '/recommendations/overview',
    asyncHandler(async (_req, res) => {
      const recs = requireRecommendations();
      const overview = await recs.getAdminOverview();
      res.json(overview);
    })
  );

  router.get(
    '/recommendations/analytics',
    asyncHandler(async (req, res) => {
      const recs = requireRecommendations();
      const q = recAnalyticsQuerySchema.parse(req.query);
      const analytics = await recs.getQualityAnalytics(q.days);
      res.json(analytics);
    })
  );

  router.post(
    '/recommendations/inspect',
    asyncHandler(async (req, res) => {
      const recs = requireRecommendations();
      const body = recInspectBodySchema.parse(req.body ?? {});
      const user = db.prepare('SELECT id FROM users WHERE id = ?').get(body.userId);
      if (!user) throw Errors.notFound('User not found');

      const inspectReq: RecInspectRequest & { explorationWeight?: number } = {
        userId: body.userId,
        mode: body.mode === 'similar_artists' ? 'radio' : body.mode,
        seedTrackId: body.seedTrackId,
        seedArtistId: body.seedArtistId,
        mood: body.mood,
        localHour: body.localHour,
        limit: body.limit,
        includeExternal: body.includeExternal,
        ...(body.explorationWeight !== undefined ? { explorationWeight: body.explorationWeight } : {}),
      };
      const result = await recs.inspectForAdmin(inspectReq);
      res.json(result);
    })
  );

  router.get(
    '/recommendations/jobs',
    asyncHandler(async (req, res) => {
      const recs = requireRecommendations();
      const q = recJobsQuerySchema.parse(req.query);
      const items = await recs.listJobs(q.kind as RecJobKind | undefined, q.limit);
      res.json({ items });
    })
  );

  router.get(
    '/recommendations/jobs/:jobId',
    asyncHandler(async (req, res) => {
      const recs = requireRecommendations();
      const jobId = String(req.params.jobId);
      const job = await recs.getJob(jobId);
      if (!job) throw Errors.notFound('Recommendation job not found');
      res.json(job);
    })
  );

  router.post(
    '/recommendations/jobs/:jobId/cancel',
    asyncHandler(async (req, res) => {
      const recs = requireRecommendations();
      const jobId = String(req.params.jobId);
      const job = await recs.cancelJob(jobId);
      if (!job) throw Errors.notFound('Recommendation job not found');
      recordAuditLog(db, req.user!, 'recommendations.job_cancel', 'rec_job', jobId, {
        kind: job.kind,
        status: job.status,
      });
      res.json(job);
    })
  );

  router.post(
    '/recommendations/rebuild-index',
    asyncHandler(async (req, res) => {
      const recs = requireRecommendations();
      const body = recRebuildBodySchema.parse(req.body ?? {});
      try {
        const job = await recs.startRebuildJob(body);
        recordAuditLog(db, req.user!, 'recommendations.rebuild_index', 'rec_job', job.id, body);
        res.status(202).json(job);
      } catch (err) {
        if ((err as Error).message === 'JOB_ALREADY_RUNNING') {
          throw Errors.conflict('A recommendation index rebuild job is already running');
        }
        throw err;
      }
    })
  );

  router.post(
    '/recommendations/enrich-metadata',
    asyncHandler(async (req, res) => {
      const recs = requireRecommendations();
      const body = recEnrichBodySchema.parse(req.body ?? {});
      try {
        const job = await recs.startEnrichJob(body);
        recordAuditLog(db, req.user!, 'recommendations.enrich_metadata', 'rec_job', job.id, body);
        res.status(202).json(job);
      } catch (err) {
        if ((err as Error).message === 'JOB_ALREADY_RUNNING') {
          throw Errors.conflict('A metadata enrichment job is already running');
        }
        throw err;
      }
    })
  );

  router.post(
    '/recommendations/analyze-audio',
    asyncHandler(async (req, res) => {
      const recs = requireRecommendations();
      const body = recAnalyzeAudioBodySchema.parse(req.body ?? {});
      try {
        const job = await recs.startAudioAnalysisJob(body);
        recordAuditLog(db, req.user!, 'recommendations.analyze_audio', 'rec_job', job.id, body);
        res.status(202).json(job);
      } catch (err) {
        if ((err as Error).message === 'JOB_ALREADY_RUNNING') {
          throw Errors.conflict('An audio analysis job is already running');
        }
        throw err;
      }
    })
  );

  router.post(
    '/recommendations/clear-cache',
    asyncHandler(async (req, res) => {
      const recs = requireRecommendations();
      const body = recClearCacheBodySchema.parse(req.body ?? {});
      const raw: unknown = await recs.clearCache(body);
      const payload =
        raw && typeof raw === 'object'
          ? { ok: true, ...(raw as Record<string, unknown>) }
          : { ok: true, deletedHomeCacheRows: 0, deletedExternalCacheRows: 0 };
      recordAuditLog(db, req.user!, 'recommendations.clear_cache', 'rec_cache', body.userId ?? null, {
        ...body,
        ...payload,
      });
      res.json(payload);
    })
  );

  // --- Maintenance ---

  router.post(
    '/maintenance/fts-rebuild',
    asyncHandler(async (req, res) => {
      const indexedCount = rebuildTracksFts(db);
      recordAuditLog(db, req.user!, 'maintenance.fts_rebuild', 'tracks_fts', null, { indexedCount });
      res.json({ ok: true, indexedCount });
    })
  );

  router.post(
    '/maintenance/vacuum',
    asyncHandler(async (req, res) => {
      const beforeBytes = await safeFileSizeBytes(config.dbPath);
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.exec('VACUUM');
      const afterBytes = await safeFileSizeBytes(config.dbPath);
      recordAuditLog(db, req.user!, 'maintenance.vacuum', 'database', null, {
        beforeBytes,
        afterBytes,
      });
      res.json({ ok: true, beforeBytes, afterBytes });
    })
  );

  router.post(
    '/maintenance/clear-cover-cache',
    asyncHandler(async (req, res) => {
      const [localRes, discRes] = await Promise.all([
        clearDirectoryContents(path.join(config.cacheDir, 'covers')),
        clearDirectoryContents(path.join(config.cacheDir, 'discover-covers')),
      ]);
      const filesRemoved = localRes.filesRemoved + discRes.filesRemoved;
      const bytesFreed = localRes.bytesFreed + discRes.bytesFreed;
      recordAuditLog(db, req.user!, 'maintenance.clear_cover_cache', 'cache', null, {
        filesRemoved,
        bytesFreed,
      });
      res.json({ ok: true, filesRemoved, bytesFreed });
    })
  );

  // --- Backups ---

  router.get(
    '/backups',
    asyncHandler(async (_req, res) => {
      try {
        const entries = await fs.promises.readdir(backupDir, { withFileTypes: true });
        const items: Array<{ fileName: string; sizeBytes: number; createdAt: string }> = [];
        for (const entry of entries) {
          if (!entry.isFile() || !/^mwl-\d{8}-\d{6}(?:-\d+)?\.sqlite$/.test(entry.name)) continue;
          const full = path.join(backupDir, entry.name);
          const stat = await fs.promises.stat(full);
          items.push({
            fileName: entry.name,
            sizeBytes: stat.size,
            createdAt: stat.mtime.toISOString(),
          });
        }
        items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        res.json({ items });
      } catch {
        res.json({ items: [] });
      }
    })
  );

  router.post(
    '/backups',
    asyncHandler(async (req, res) => {
      await fs.promises.mkdir(backupDir, { recursive: true });
      const baseStamp = `mwl-${formatBackupTimestamp(new Date())}`;
      let fileName = `${baseStamp}.sqlite`;
      if (fs.existsSync(path.join(backupDir, fileName))) {
        fileName = `${baseStamp}-${String(Date.now()).slice(-4)}.sqlite`;
      }
      const tmpPath = path.join(backupDir, `.${fileName}.tmp`);
      const finalPath = path.join(backupDir, fileName);

      try {
        await db.backup(tmpPath);
        const checkDb = new Database(tmpPath, { readonly: true, fileMustExist: true });
        try {
          const check = checkDb.pragma('quick_check', { simple: true });
          if (check !== 'ok') {
            throw new Error(`Backup quick_check failed: ${String(check)}`);
          }
        } finally {
          checkDb.close();
        }
        await fs.promises.rename(tmpPath, finalPath);
      } catch (err) {
        await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
        throw err;
      }

      const stat = await fs.promises.stat(finalPath);
      recordAuditLog(db, req.user!, 'backup.create', 'backup', fileName, {
        sizeBytes: stat.size,
      });
      res.status(201).json({
        fileName,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      });
    })
  );

  // --- Audit Logs ---

  router.get(
    '/audit-logs',
    asyncHandler(async (req, res) => {
      const q = auditQuerySchema.parse(req.query);
      const rows = q.action
        ? (db
            .prepare("SELECT * FROM audit_logs WHERE action LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?")
            .all(`%${escapeLikePattern(q.action)}%`, q.limit) as AuditLogRow[])
        : (db
            .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
            .all(q.limit) as AuditLogRow[]);
      res.json({ items: rows.map(formatAuditLog) });
    })
  );

  return router;
}
