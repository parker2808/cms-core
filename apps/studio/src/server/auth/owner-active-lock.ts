import type { AuthDb } from './auth-db.ts';

/**
 * Locks every active owner row so concurrent owner-disable transactions conflict.
 * Used before last-owner checks and before STUDIO_OWNER_RESET demotions.
 */
export async function lockActiveOwnerRowsForUpdate(tx: AuthDb): Promise<void> {
  await tx.$queryRaw`SELECT id FROM Member WHERE role = ${'owner'} AND status = ${'active'} FOR UPDATE`;
}