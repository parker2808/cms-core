import { getSessionMaintenanceDb, type StudioDb, type StudioTx } from '../db/index.ts';

type SessionMemberTx = Pick<StudioTx, 'member' | 'session'>;

/** Disabling or removing a member deletes sessions in the same transaction (P2-R24). */
export async function deleteSessionsForMember(
  db: StudioDb,
  memberId: string,
  tx?: SessionMemberTx,
): Promise<number> {
  const client = tx ?? db;
  const member = await client.member.findUnique({
    where: { id: memberId },
    select: { userId: true },
  });
  if (!member?.userId) return 0;
  const result = await client.session.deleteMany({ where: { userId: member.userId } });
  return result.count;
}

/** Owner "sign out other devices" (P2-R24). Keeps the current session row. */
export async function signOutOtherDevices(
  db: StudioDb,
  userId: string,
  currentSessionTokenHash: string,
): Promise<number> {
  const result = await db.session.deleteMany({
    where: {
      userId,
      NOT: { tokenHash: currentSessionTokenHash },
    },
  });
  return result.count;
}

/** Delete at most `limit` expired session rows (P2-R25). Same `now` for find and delete. */
export async function cleanupExpiredSessions(
  db: StudioDb,
  now: Date = new Date(),
  limit = 100,
): Promise<number> {
  const sessions = getSessionMaintenanceDb(db).session;
  const ids = await sessions.findExpired(now, limit);
  if (ids.length === 0) return 0;
  return sessions.deleteExpired(ids, now);
}