import type { StudioDb, StudioTx } from '../db/index.ts';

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

/** Delete at most `limit` expired session rows (P2-R25). */
export async function cleanupExpiredSessions(
  db: StudioDb,
  now: Date = new Date(),
  limit = 100,
): Promise<number> {
  const rows = await db.session.findMany({
    where: { expires: { lt: now } },
    select: { id: true },
    take: limit,
    orderBy: { expires: 'asc' },
  });
  if (rows.length === 0) return 0;
  const result = await db.session.deleteMany({
    where: { id: { in: rows.map((row: { id: string }) => row.id) } },
  });
  return result.count;
}