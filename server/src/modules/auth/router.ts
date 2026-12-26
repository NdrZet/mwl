import { Router } from 'express';
import { SignJWT } from 'jose';
import { hash, verify } from '@node-rs/argon2';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { generateId, generateOpaqueToken, sha256Hex } from '../../utils/crypto';
import {
  clearAuthCookies,
  parseCookieHeader,
  REFRESH_COOKIE_NAME,
  setAuthCookies,
} from '../../utils/cookies';
import { isSameOriginStrict } from '../../utils/http';

const ARGON2_OPTIONS = {
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
};

const registerSchema = z.object({
  inviteCode: z.string().min(16).max(256),
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9._-]+$/),
  email: z.string().email().optional(),
  password: z.string().min(8).max(128),
  deviceName: z.string().min(1).max(64),
  platform: z.enum(['desktop', 'android', 'web']),
});

const loginSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(128),
  deviceName: z.string().min(1).max(64),
  platform: z.enum(['desktop', 'android', 'web']),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(16).max(256),
});

interface UserRow {
  id: string;
  username: string;
  email: string | null;
  password_hash: string;
  role: 'admin' | 'member';
  is_active: number;
  created_at: string;
}

export function formatUser(row: Omit<UserRow, 'password_hash'>) {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
  };
}

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export function createAuthRouter(
  config: AppConfig,
  db: SqliteDb,
  requireAuth: ReturnType<typeof import('../../middleware/auth').createAuthMiddleware>
) {
  const router = Router();

  const loginLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.nodeEnv === 'test' ? 1000 : 15,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many login attempts' } },
  });

  const registerLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.nodeEnv === 'test' ? 1000 : 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many registration attempts' } },
  });

  const refreshLimiter = rateLimit({
    windowMs: 60_000,
    limit: config.nodeEnv === 'test' ? 1000 : 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many token refresh attempts' } },
  });

  let dummyHashPromise: Promise<string> | null = null;
  const getDummyHash = () => {
    if (!dummyHashPromise) {
      dummyHashPromise = hashPassword('mwl-dummy-timing-guard-password-000');
    }
    return dummyHashPromise;
  };

  const signAccessToken = async (userId: string, role: string, sessionId: string) => {
    const nowSec = Math.floor(Date.now() / 1000);
    return new SignJWT({ role, sid: sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + config.jwtAccessTtlSec)
      .sign(config.jwtSecretBytes);
  };

  const issueSession = async (
    user: Omit<UserRow, 'password_hash'>,
    deviceName: string,
    platform: 'desktop' | 'android' | 'web'
  ) => {
    const sessionId = generateId();
    const refreshToken = generateOpaqueToken(32);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.refreshTokenTtlDays * 86_400_000);

    db.prepare(`
      INSERT INTO sessions (id, user_id, refresh_token_hash, device_name, platform, expires_at, last_used_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      user.id,
      sha256Hex(refreshToken),
      deviceName,
      platform,
      expiresAt.toISOString(),
      now.toISOString(),
      now.toISOString()
    );

    const accessToken = await signAccessToken(user.id, user.role, sessionId);
    return {
      user: formatUser(user),
      accessToken,
      refreshToken,
      expiresIn: config.jwtAccessTtlSec,
    };
  };

  router.post(
    '/register',
    registerLimiter,
    asyncHandler(async (req, res) => {
      const body = registerSchema.parse(req.body);
      const codeHash = sha256Hex(body.inviteCode);
      const nowIso = new Date().toISOString();

      // Validate invite and uniqueness BEFORE running expensive Argon2id hashing.
      const preInvite = db
        .prepare('SELECT id, email_hint, expires_at, used_at FROM invites WHERE code_hash = ?')
        .get(codeHash) as
        | { id: string; email_hint: string | null; expires_at: string; used_at: string | null }
        | undefined;
      if (!preInvite || preInvite.used_at !== null || Date.parse(preInvite.expires_at) <= Date.now()) {
        throw Errors.validation('Invalid or expired invite code');
      }
      if (preInvite.email_hint && body.email?.toLowerCase() !== preInvite.email_hint.toLowerCase()) {
        throw Errors.validation('Invite code does not match the provided email');
      }
      const preUser = db
        .prepare('SELECT id FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)')
        .get(body.username, body.email ?? null);
      if (preUser) {
        throw Errors.conflict('Username or email already exists');
      }

      const passwordHash = await hashPassword(body.password);
      const userId = generateId();

      const createTx = db.transaction(() => {
        const invite = db
          .prepare('SELECT id, email_hint, expires_at, used_at FROM invites WHERE code_hash = ?')
          .get(codeHash) as
          | { id: string; email_hint: string | null; expires_at: string; used_at: string | null }
          | undefined;

        if (!invite || invite.used_at !== null || Date.parse(invite.expires_at) <= Date.now()) {
          throw Errors.validation('Invalid or expired invite code');
        }
        if (invite.email_hint && body.email?.toLowerCase() !== invite.email_hint.toLowerCase()) {
          throw Errors.validation('Invite code does not match the provided email');
        }

        const existingUser = db
          .prepare('SELECT id FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)')
          .get(body.username, body.email ?? null);
        if (existingUser) {
          throw Errors.conflict('Username or email already exists');
        }

        db.prepare(`
          INSERT INTO users (id, username, email, password_hash, role, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'member', 1, ?, ?)
        `).run(userId, body.username, body.email ?? null, passwordHash, nowIso, nowIso);

        db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE id = ?')
          .run(userId, nowIso, invite.id);

        return {
          id: userId,
          username: body.username,
          email: body.email ?? null,
          role: 'member' as const,
          is_active: 1,
          created_at: nowIso,
        };
      });

      const user = createTx();
      const tokens = await issueSession(user, body.deviceName, body.platform);
      if (body.platform === 'web') {
        setAuthCookies(res, config, tokens.accessToken, tokens.refreshToken);
      }
      res.status(201).json(tokens);
    })
  );

  router.post(
    '/login',
    loginLimiter,
    asyncHandler(async (req, res) => {
      const body = loginSchema.parse(req.body);
      const user = db
        .prepare(
          'SELECT id, username, email, password_hash, role, is_active, created_at FROM users WHERE username = ?'
        )
        .get(body.username) as UserRow | undefined;

      if (!user || user.is_active !== 1) {
        // Equalize timing against unknown/inactive usernames.
        await verify(await getDummyHash(), body.password, ARGON2_OPTIONS).catch(() => false);
        throw Errors.unauthorized('Invalid username or password');
      }

      const valid = await verify(user.password_hash, body.password, ARGON2_OPTIONS);
      if (!valid) {
        throw Errors.unauthorized('Invalid username or password');
      }

      const tokens = await issueSession(user, body.deviceName, body.platform);
      if (body.platform === 'web') {
        setAuthCookies(res, config, tokens.accessToken, tokens.refreshToken);
      }
      res.json(tokens);
    })
  );

  router.post(
    '/refresh',
    refreshLimiter,
    asyncHandler(async (req, res) => {
      const cookies = parseCookieHeader(req.headers.cookie);
      const bodyToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
      const cookieToken = cookies[REFRESH_COOKIE_NAME];
      const usedCookie = !bodyToken && Boolean(cookieToken);

      if (usedCookie && !isSameOriginStrict(req, config.allowedOrigins, { allowCustomHeader: true })) {
        throw Errors.forbidden('Cross-origin cookie refresh blocked');
      }

      const { refreshToken } = refreshSchema.parse({ refreshToken: bodyToken ?? cookieToken });
      const tokenHash = sha256Hex(refreshToken);
      const now = new Date();
      const nowIso = now.toISOString();
      const newRefreshToken = generateOpaqueToken(32);
      const newExpiresAt = new Date(now.getTime() + config.refreshTokenTtlDays * 86_400_000);

      type SessionJoinRow = {
        id: string;
        user_id: string;
        expires_at: string;
        revoked_at: string | null;
        username: string;
        email: string | null;
        role: 'admin' | 'member';
        is_active: number;
        created_at: string;
      };

      type RotateResult =
        | { ok: true; session: SessionJoinRow }
        | { ok: false; reason: 'invalid' | 'reused' | 'revoked' | 'expired' };

      // Return failure variants instead of throwing inside the transaction so revocation updates commit.
      const rotateTx = db.transaction((): RotateResult => {
        const session = db
          .prepare(`
            SELECT s.id, s.user_id, s.expires_at, s.revoked_at,
                   u.username, u.email, u.role, u.is_active, u.created_at
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.refresh_token_hash = ?
          `)
          .get(tokenHash) as SessionJoinRow | undefined;

        if (!session) {
          const reused = db
            .prepare(`
              SELECT s.id, s.user_id, s.expires_at, s.revoked_at,
                     u.username, u.email, u.role, u.is_active, u.created_at
              FROM sessions s
              JOIN users u ON u.id = s.user_id
              WHERE s.previous_refresh_token_hash = ?
            `)
            .get(tokenHash) as SessionJoinRow | undefined;

          if (reused) {
            db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
              .run(nowIso, reused.user_id);
            return { ok: false, reason: 'reused' };
          }
          return { ok: false, reason: 'invalid' };
        }

        if (session.revoked_at !== null || session.is_active !== 1) {
          if (session.revoked_at === null) {
            db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(nowIso, session.id);
          }
          return { ok: false, reason: 'revoked' };
        }

        if (Date.parse(session.expires_at) <= now.getTime()) {
          // Only revoke this expired session; do not sign out other active devices.
          db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(nowIso, session.id);
          return { ok: false, reason: 'expired' };
        }

        db.prepare(`
          UPDATE sessions
          SET previous_refresh_token_hash = refresh_token_hash,
              refresh_token_hash = ?,
              expires_at = ?,
              last_used_at = ?
          WHERE id = ?
        `).run(sha256Hex(newRefreshToken), newExpiresAt.toISOString(), nowIso, session.id);

        return { ok: true, session };
      });

      const outcome = rotateTx();
      if (!outcome.ok) {
        if (usedCookie) clearAuthCookies(res, config);
        if (outcome.reason === 'reused') {
          throw Errors.unauthorized('Refresh token reuse detected; all sessions revoked');
        }
        if (outcome.reason === 'expired') {
          throw Errors.unauthorized('Session expired');
        }
        if (outcome.reason === 'revoked') {
          throw Errors.unauthorized('Session revoked');
        }
        throw Errors.unauthorized('Invalid refresh token');
      }

      const rotated = outcome.session;
      const accessToken = await signAccessToken(rotated.user_id, rotated.role, rotated.id);
      if (usedCookie) {
        setAuthCookies(res, config, accessToken, newRefreshToken);
      }
      res.json({
        user: formatUser({
          id: rotated.user_id,
          username: rotated.username,
          email: rotated.email,
          role: rotated.role,
          is_active: rotated.is_active,
          created_at: rotated.created_at,
        }),
        accessToken,
        refreshToken: newRefreshToken,
        expiresIn: config.jwtAccessTtlSec,
      });
    })
  );

  router.post(
    '/logout',
    requireAuth,
    asyncHandler(async (req, res) => {
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?')
        .run(new Date().toISOString(), req.user!.sessionId);
      clearAuthCookies(res, config);
      res.status(204).end();
    })
  );

  router.get(
    '/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = db
        .prepare('SELECT id, username, email, role, is_active, created_at FROM users WHERE id = ?')
        .get(req.user!.id) as Omit<UserRow, 'password_hash'> | undefined;
      if (!user) throw Errors.notFound('User not found');
      res.json(formatUser(user));
    })
  );

  router.get(
    '/sessions',
    requireAuth,
    asyncHandler(async (req, res) => {
      const rows = db
        .prepare(`
          SELECT id, device_name, platform, last_used_at, expires_at, created_at
          FROM sessions
          WHERE user_id = ? AND revoked_at IS NULL
          ORDER BY last_used_at DESC
        `)
        .all(req.user!.id) as Array<{
        id: string;
        device_name: string;
        platform: string;
        last_used_at: string;
        expires_at: string;
        created_at: string;
      }>;

      res.json({
        items: rows.map((r) => ({
          id: r.id,
          deviceName: r.device_name,
          platform: r.platform,
          isCurrent: r.id === req.user!.sessionId,
          lastUsedAt: r.last_used_at,
          expiresAt: r.expires_at,
          createdAt: r.created_at,
        })),
      });
    })
  );

  router.delete(
    '/sessions/:sessionId',
    requireAuth,
    asyncHandler(async (req, res) => {
      const info = db
        .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
        .run(new Date().toISOString(), req.params.sessionId, req.user!.id);
      if (info.changes === 0) throw Errors.notFound('Session not found');
      res.status(204).end();
    })
  );

  return router;
}
