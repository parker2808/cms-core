import { appendAuditLog } from '../audit/audit-repository.ts';
import type { StudioDb, StudioTx } from '../db/index.ts';
import {
  type OwnerCountInput,
  wouldRemoveLastActiveOwner,
} from './invariants.ts';
import { readLockedOwnerRoleRowsForUpdate } from './owner-active-lock.ts';
import type { OwnerConcurrencyTestHooks } from './owner-concurrency.ts';

export class RemoveMemberError extends Error {
  readonly code: 'not_found' | 'forbidden' | 'last_owner' | 'self_last_owner';

  constructor(code: RemoveMemberError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Removes a member and linked auth rows in one transaction (P2-R16, P2-R24).
 * Only StudioTx.removeMemberRows may delete member rows.
 */
export async function removeMember(
  db: StudioDb,
  targetMemberId: string,
  actorMemberId: string,
  now: Date = new Date(),
  testHooks: OwnerConcurrencyTestHooks = {},
): Promise<void> {
  await db.$transaction(async (tx: StudioTx) => {
    const targetBefore = await tx.member.findUnique({ where: { id: targetMemberId } });
    if (!targetBefore) {
      throw new RemoveMemberError('not_found', 'member not found');
    }

    await testHooks.awaitRaceBarrier?.();
    await testHooks.memberStatusBeforeOwnerLock?.();
    const lockedOwners = await readLockedOwnerRoleRowsForUpdate(tx, {
      usePlainRosterForTests: testHooks.usePlainRosterForTests,
    });
    // The owner lock covers every owner row, so a concurrently disabled or removed actor is not active here.
    const actorIsActiveOwner = lockedOwners.some(
      (row) => row.id === actorMemberId && row.role === 'owner' && row.status === 'active',
    );
    if (!actorIsActiveOwner) {
      throw new RemoveMemberError('forbidden', 'actor must be an active owner');
    }
    const fresh = await tx.member.findUnique({ where: { id: targetMemberId } });
    if (!fresh) {
      throw new RemoveMemberError('not_found', 'member not found');
    }

    const targetLocked = lockedOwners.find((row) => row.id === targetMemberId);
    const targetRole = targetLocked?.role ?? fresh.role;
    const targetStatus = targetLocked?.status ?? fresh.status;

    if (targetRole === 'owner' && targetStatus === 'active') {
      const inputs: OwnerCountInput[] = lockedOwners
        .filter((row) => row.status === 'active')
        .map((row) => ({
          memberId: row.id,
          role: row.role === 'owner' ? 'owner' : 'member',
          status: row.status === 'active' ? 'active' : 'disabled',
        }));
      if (wouldRemoveLastActiveOwner(inputs, targetMemberId)) {
        if (actorMemberId === targetMemberId) {
          throw new RemoveMemberError(
            'self_last_owner',
            'cannot remove yourself as the last active owner',
          );
        }
        throw new RemoveMemberError('last_owner', 'cannot remove the last active owner');
      }
    }

    await tx.removeMemberRows(targetMemberId);

    await appendAuditLog(
      db,
      {
        actorId: actorMemberId,
        action: 'member.remove',
        targetType: 'member',
        targetId: targetMemberId,
        outcome: 'ok',
        at: now,
      },
      tx,
    );

    await testHooks.memberStatusFailAfterAuditAppend?.();
  });
}