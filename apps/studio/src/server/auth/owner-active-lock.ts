import type { AuthDb } from './auth-db.ts';

export type LockedOwnerRow = {
  id: string;
  role: string;
  status: string;
  userId: string | null;
};

export type OwnerLockReadOptions = {
  /** Integration mutation checks only: plain active roster without FOR UPDATE (must fail TiDB proofs). */
  usePlainRosterForTests?: boolean;
};

/**
 * Pessimistic lock on every Member row with role owner (any status). Use returned rows for
 * demotion only when status is active; the lock blocks concurrent enable of disabled owners.
 */
export async function readLockedOwnerRoleRowsForUpdate(
  tx: AuthDb,
  options: OwnerLockReadOptions = {},
): Promise<LockedOwnerRow[]> {
  if (options.usePlainRosterForTests) {
    const roster = await tx.member.findMany({
      where: { role: 'owner' },
      select: { id: true, role: true, status: true, userId: true },
    });
    return roster.filter((row) => row.status === 'active');
  }
  await tx.$executeRaw`SET SESSION tidb_txn_mode = 'pessimistic'`;
  return tx.$queryRaw<LockedOwnerRow[]>`
    SELECT id, role, status, userId
    FROM Member
    WHERE role = ${'owner'}
    ORDER BY id
    FOR UPDATE`;
}

/** @deprecated alias for readLockedOwnerRoleRowsForUpdate */
export async function readLockedActiveOwnersForUpdate(
  tx: AuthDb,
  options: OwnerLockReadOptions = {},
): Promise<LockedOwnerRow[]> {
  return readLockedOwnerRoleRowsForUpdate(tx, options);
}

export async function lockActiveOwnerRowsForUpdate(
  tx: AuthDb,
  options?: OwnerLockReadOptions,
): Promise<LockedOwnerRow[]> {
  return readLockedOwnerRoleRowsForUpdate(tx, options);
}