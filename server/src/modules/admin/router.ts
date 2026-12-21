import fs from 'fs';
import { Router } from 'express';
import { z } from 'zod';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { generateId, generateOpaqueToken, sha256Hex } from '../../utils/crypto';
import { formatUser } from '../auth/router';
import { formatScanJob, LibraryScanner, ScanJobRow } from './scanner';

const createInviteSchema = z.object({
  emailHint: z.string().email().optional(),
  ttlHours: z.coerce.number().int().min(1).max(720).default(72),
});

const patchUserSchema = z.object({
  isActive: z.boolean(),
});

const createRootSchema = z.object({
  label: z.string().trim().min(1).max(80),
  path: z.string().trim().min(1),
});

const enqueueScanSchema = z.object({
  rootId: z.string().min(1).optional(),
  forceRescan: z.boolean().default(false),
});

export function createAdminRouter(db: SqliteDb, scanner: LibraryScanner) {
  const router = Router();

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
          LIMIT 50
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

      res.status(201).json({
        id,
        inviteCode,
        emailHint: body.emailHint ?? null,
        expiresAt: expiresAt.toISOString(),
        createdAt: now.toISOString(),
      });
    })
  );

  router.get(
    '/users',
    asyncHandler(async (_req, res) => {
      const rows = db
        .prepare('SELECT id, username, email, role, is_active, created_at FROM users ORDER BY created_at ASC')
        .all() as Array<{
        id: string;
        username: string;
        email: string | null;
        role: 'admin' | 'member';
        is_active: number;
        created_at: string;
      }>;
      res.json({ items: rows.map(formatUser) });
    })
  );

  router.patch(
    '/users/:id',
    asyncHandler(async (req, res) => {
      const body = patchUserSchema.parse(req.body);
      const targetId = req.params.id;
      if (targetId === req.user!.id && !body.isActive) {
        throw Errors.validation('Cannot deactivate your own admin account');
      }

      const info = db
        .prepare('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?')
        .run(body.isActive ? 1 : 0, new Date().toISOString(), targetId);
      if (info.changes === 0) throw Errors.notFound('User not found');

      if (!body.isActive) {
        db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
          .run(new Date().toISOString(), targetId);
      }

      const updated = db
        .prepare('SELECT id, username, email, role, is_active, created_at FROM users WHERE id = ?')
        .get(targetId) as {
        id: string;
        username: string;
        email: string | null;
        role: 'admin' | 'member';
        is_active: number;
        created_at: string;
      };
      res.json(formatUser(updated));
    })
  );

  router.get(
    '/roots',
    asyncHandler(async (_req, res) => {
      const rows = db
        .prepare('SELECT id, label, path, is_enabled, created_at FROM library_roots ORDER BY created_at ASC')
        .all() as Array<{
        id: string;
        label: string;
        path: string;
        is_enabled: number;
        created_at: string;
      }>;
      res.json({
        items: rows.map((r) => ({
          id: r.id,
          label: r.label,
          path: r.path,
          isEnabled: r.is_enabled === 1,
          createdAt: r.created_at,
        })),
      });
    })
  );

  router.post(
    '/roots',
    asyncHandler(async (req, res) => {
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

      res.status(201).json({
        id,
        label: body.label,
        path: realPath,
        isEnabled: true,
        createdAt: now,
      });
    })
  );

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
        res.status(202).json(formatScanJob(job));
      } catch (err) {
        if ((err as Error).message === 'SCAN_ALREADY_RUNNING') {
          throw Errors.conflict('A library scan is already in progress');
        }
        throw err;
      }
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

  return router;
}
