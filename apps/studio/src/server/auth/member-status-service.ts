import type { AuthDb } from './auth-db.ts';
import {
  type OwnerCountInput,
  wouldRemoveLastActiveOwner,
} from './invariants.ts';
import {
  awaitOwnerDisableRaceBarrierForTests,
  readLockedActiveOwnersForUpdate,
} from './owner-active-lock.ts';
import { deleteSessionsForMember } from './session-service.ts';

export type MemberStatus = 'active' | 'disabled';

/**
 * Sets allowlist status and revokes sessions in one transaction (P2-R24).
 * Enforces the last-active-owner invariant when disabling.
 */
export async function setMemberStatus(
  db: AuthDb,
  memberId: string,
  status: MemberStatus,
  actorMemberId: string | null,
  now: Date = new Date(),
): Promise<void> {
  await db.$transaction(async (tx: AuthDb) => {
    const member = await tx.member.findUnique({ where: { id: memberId } });
    if (!member) {
      throw new Error('member not found');
    }

    if (status === 'disabled' && member.role === 'owner') {
      await awaitOwnerDisableRaceBarrierForTests();
      const lockedOwners = await readLockedActiveOwnersForUpdate(tx);
      const inputs: OwnerCountInput[] = lockedOwners.map((row) => ({
        memberId: row.id,
        role: row.role === 'owner' ? 'owner' : 'member',
        status: row.status === 'active' ? 'active' : 'disabled',
      }));
      if (wouldRemoveLastActiveOwner(inputs, memberId)) {
        throw new Error('cannot disable the last active owner');
      }
    }

    await tx.member.update({
      where: { id: memberId },
      data: {
        status,
        disabledAt: status === 'disabled' ? now : null,
      },
    });
    await deleteSessionsForMember(db, memberId, tx);

    await tx.auditLog.create({
      data: {
        actorId: actorMemberId,
        action: status === 'disabled' ? 'member.disabled' : 'member.reactivated',
        targetType: 'member',
        targetId: memberId,
        outcome: 'ok',
      },
    });
  });
}

/**
 * Disables a member and revokes sessions.
 * Caller must run can() before invoking once S2f wires the admin API (not enforced here).
 */
export async function disableMember(
  db: AuthDb,
  memberId: string,
  actorMemberId: string | null,
  now: Date = new Date(),
): Promise<void> {
  await setMemberStatus(db, memberId, 'disabled', actorMemberId, now);
}