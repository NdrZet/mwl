import { Request, Response, NextFunction } from 'express';
import { jwtVerify } from 'jose';
import { AppConfig } from '../config';
import { Errors } from '../errors';
import { SqliteDb } from '../db/client';
import { ACCESS_COOKIE_NAME, parseCookieHeader } from '../utils/cookies';
import { isSameOriginStrict } from '../utils/http';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'member';
  sessionId: string;
  authMethod: 'bearer' | 'cookie';
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function createAuthMiddleware(config: AppConfig, db: SqliteDb) {
  const findActiveUser = db.prepare(`
    SELECT u.id, u.username, u.role, u.is_active, s.revoked_at, s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.user_id = ?
  `);

  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      let token: string | null = null;
      let usedCookie = false;

      const header = req.headers.authorization;
      if (header && header.startsWith('Bearer ')) {
        token = header.slice('Bearer '.length).trim() || null;
      } else {
        const cookies = parseCookieHeader(req.headers.cookie);
        token = cookies[ACCESS_COOKIE_NAME] ?? null;
        usedCookie = token !== null;
      }

      if (!token) throw Errors.unauthorized();

      if (
        usedCookie &&
        !SAFE_METHODS.has(req.method) &&
        !isSameOriginStrict(req, config.allowedOrigins, { allowCustomHeader: true })
      ) {
        throw Errors.forbidden('Cross-origin cookie request blocked');
      }

      const { payload } = await jwtVerify(token, config.jwtSecretBytes, {
        algorithms: ['HS256'],
      });

      const userId = typeof payload.sub === 'string' ? payload.sub : null;
      const sessionId = typeof payload.sid === 'string' ? payload.sid : null;
      if (!userId || !sessionId) throw Errors.unauthorized();

      const row = findActiveUser.get(sessionId, userId) as
        | {
            id: string;
            username: string;
            role: 'admin' | 'member';
            is_active: number;
            revoked_at: string | null;
            expires_at: string;
          }
        | undefined;

      if (!row || row.is_active !== 1 || row.revoked_at !== null) {
        throw Errors.unauthorized('Session is no longer active');
      }
      if (Date.parse(row.expires_at) <= Date.now()) {
        throw Errors.unauthorized('Session expired');
      }

      req.user = {
        id: row.id,
        username: row.username,
        role: row.role,
        sessionId,
        authMethod: usedCookie ? 'cookie' : 'bearer',
      };
      next();
    } catch (err) {
      if (err && typeof err === 'object' && 'status' in err) {
        next(err);
      } else {
        next(Errors.unauthorized('Invalid or expired token'));
      }
    }
  };
}

export function requireRole(role: 'admin' | 'member') {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(Errors.unauthorized());
    if (role === 'admin' && req.user.role !== 'admin') {
      return next(Errors.forbidden('Admin privileges required'));
    }
    next();
  };
}

export function requireAdminCsrf(config: AppConfig) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (req.user?.authMethod === 'cookie') {
      if (
        !isSameOriginStrict(req, config.allowedOrigins, {
          allowCustomHeader: true,
          requireAdminHeader: true,
        })
      ) {
        return next(Errors.forbidden('Missing required CSRF header X-MWL-Admin: 1 or invalid origin'));
      }
    }
    next();
  };
}
