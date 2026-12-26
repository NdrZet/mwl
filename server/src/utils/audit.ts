import { SqliteDb } from '../db/client';
import { generateId } from './crypto';

export interface AuditActor {
  id: string;
  username: string;
}

export interface AuditLogRow {
  id: string;
  actor_user_id: string | null;
  actor_username: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  details_json: string | null;
  created_at: string;
}

const REDACTED_KEYS = /password|secret|token|cookie|authorization|invitecode/i;

function sanitizeDetails(details: Record<string, unknown> | undefined): string | null {
  if (!details) return null;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    clean[k] = REDACTED_KEYS.test(k) ? '[REDACTED]' : v;
  }
  return JSON.stringify(clean);
}

export function recordAuditLog(
  db: SqliteDb,
  actor: AuditActor,
  action: string,
  targetType?: string | null,
  targetId?: string | null,
  details?: Record<string, unknown>
): void {
  try {
    db.prepare(`
      INSERT INTO audit_logs (id, actor_user_id, actor_username, action, target_type, target_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      generateId(),
      actor.id,
      actor.username,
      action,
      targetType ?? null,
      targetId ?? null,
      sanitizeDetails(details),
      new Date().toISOString()
    );
  } catch (err) {
    console.error('Failed to write audit log:', (err as Error).message);
  }
}

export function formatAuditLog(row: AuditLogRow) {
  let details: Record<string, unknown> | null = null;
  if (row.details_json) {
    try {
      details = JSON.parse(row.details_json) as Record<string, unknown>;
    } catch {
      details = null;
    }
  }
  return {
    id: row.id,
    actorUserId: row.actor_user_id,
    actorUsername: row.actor_username,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    details,
    createdAt: row.created_at,
  };
}
