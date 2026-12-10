import type { LockedOwnerRow, OwnerLockReadOptions, StudioTx } from '../db/index.ts';

export type { LockedOwnerRow, OwnerLockReadOptions };

/**
 * Pessimistic lock on every Member row with role owner (any status). Use returned rows for
 * demotion only when status is active; the lock blocks concurrent enable of disabled owners.
 */
export async function readLockedOwnerRoleRowsForUpdate(
  tx: StudioTx,
  options: OwnerLockReadOptions = {},
): Promise<LockedOwnerRow[]> {
  return tx.lockOwnerRows(options);
}