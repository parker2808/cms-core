import type { AuthDb } from '../auth/auth-db.ts';
import { appendAuditLog, type AuditDb } from './audit-repository.ts';

const DENIED_ACTION = 'auth.login.denied';
const HOUR_MS = 60 * 60 * 1000;

export type LoginDeniedDb = Pick<AuthDb, 'auditLog' | 'auditIp' | '$transaction' | 'member'> &
  AuditDb;

/**
 * Append-only denied login audit, at most one row per GitHub id per hour (P2-R13, section 3).
 */
export async function maybeAppendLoginDenied(
  db: LoginDeniedDb,
  githubId: string,
  now: Date = new Date(),
): Promise<void> {
  const windowStart = new Date(now.getTime() - HOUR_MS);
  const recent = await db.auditLog.findFirst({
    where: {
      action: DENIED_ACTION,
      targetId: githubId,
      at: { gte: windowStart },
    },
    select: { id: true },
  });
  if (recent) return;

  await appendAuditLog(db, {
    action: DENIED_ACTION,
    targetType: 'githubId',
    targetId: githubId,
    outcome: 'denied',
    meta: { reason: 'sign_in_denied' },
    at: now,
  });
}