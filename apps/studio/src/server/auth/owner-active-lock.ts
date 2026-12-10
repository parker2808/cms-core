import type { AuthDb } from './auth-db.ts';

export type LockedOwnerRow = {
  id: string;
  role: string;
  status: string;
};

let ownerDisableRaceBarrier: (() => Promise<void>) | null = null;
let ownerDisableUsePlainRosterForTests = false;

/** Mutation tests only: revert to snapshot findMany roster (must fail TiDB race). */
export function setOwnerDisableUsePlainRosterForTests(enabled: boolean): void {
  ownerDisableUsePlainRosterForTests = enabled;
}

/** Integration tests only: synchronize concurrent owner-disable transactions before the lock read. */
export function setOwnerDisableRaceBarrierForTests(barrier: (() => Promise<void>) | null): void {
  ownerDisableRaceBarrier = barrier;
}

export async function awaitOwnerDisableRaceBarrierForTests(): Promise<void> {
  if (ownerDisableRaceBarrier) {
    await ownerDisableRaceBarrier();
  }
}

/**
 * Pessimistic read of active owners (CURRENT rows after lock wait). Use this result for
 * last-owner checks, not a separate snapshot findMany.
 */
export async function readLockedActiveOwnersForUpdate(tx: AuthDb): Promise<LockedOwnerRow[]> {
  if (ownerDisableUsePlainRosterForTests) {
    const roster = await tx.member.findMany({
      select: { id: true, role: true, status: true },
    });
    return roster.filter((row) => row.role === 'owner' && row.status === 'active');
  }
  await tx.$executeRaw`SET SESSION tidb_txn_mode = 'pessimistic'`;
  return tx.$queryRaw<LockedOwnerRow[]>`
    SELECT id, role, status
    FROM Member
    WHERE role = ${'owner'} AND status = ${'active'}
    ORDER BY id
    FOR UPDATE`;
}

/** Used before STUDIO_OWNER_RESET demotions (same lock as owner disable). */
export async function lockActiveOwnerRowsForUpdate(tx: AuthDb): Promise<void> {
  await readLockedActiveOwnersForUpdate(tx);
}