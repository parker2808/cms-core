import type { StudioDb } from '../db/index.ts';
import { appendAuditLog } from './audit-repository.ts';

const DENIED_ACTION = 'auth.login.denied';
const HOUR_MS = 60 * 60 * 1000;

/**
 * Append-only denied login audit, at most one row per GitHub id per hour (P2-R13, section 3).
 */
export async function maybeAppendLoginDenied(
  db: StudioDb,
  githubId: string,
  now: Date = new Date(),
  clientIp: string | null = null,
): Promise<void> {
  const windowStart = new Date(now.getTime() - HOUR_MS);
  const recent = await db.auditLog.findMany({
    where: {
      action: DENIED_ACTION,
      targetId: githubId,
      at: { gte: windowStart },
    },
    select: { id: true },
    take: 1,
  });
  if (recent.length > 0) return;

  await appendAuditLog(db, {
    action: DENIED_ACTION,
    targetType: 'githubId',
    targetId: githubId,
    outcome: 'denied',
    meta: { reason: 'sign_in_denied' },
    at: now,
    clientIp,
  });
}