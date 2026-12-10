import type { AuthDb } from './auth-db.ts';

export type LockedOwnerRow = {
  id: string;
  role: string;
  status: string;
  userId: string | null;
};

export type OwnerLockReadOptions = {
  /** Integration mutation checks only: plain findMany roster (must fail TiDB race). */
  usePlainRosterForTests?: boolean;
};

/**
 * Pessimistic read of active owners (CURRENT rows after lock wait). Use this result for
 * last-owner checks and owner reset demotions, not a separate snapshot findMany.
 */
export async function readLockedActiveOwnersForUpdate(
  tx: AuthDb,
  options: OwnerLockReadOptions = {},
): Promise<LockedOwnerRow[]> {
  if (options.usePlainRosterForTests) {
    const roster = await tx.member.findMany({
      select: { id: true, role: true, status: true, userId: true },
    });
    return roster.filter((row) => row.role === 'owner' && row.status === 'active');
  }
  await tx.$executeRaw`SET SESSION tidb_txn_mode = 'pessimistic'`;
  return tx.$queryRaw<LockedOwnerRow[]>`
    SELECT id, role, status, userId
    FROM Member
    WHERE role = ${'owner'} AND status = ${'active'}
    ORDER BY id
    FOR UPDATE`;
}

/** Used before STUDIO_OWNER_RESET demotions (same lock as owner disable). */
export async function lockActiveOwnerRowsForUpdate(
  tx: AuthDb,
  options?: OwnerLockReadOptions,
): Promise<LockedOwnerRow[]> {
  return readLockedActiveOwnersForUpdate(tx, options);
}