import { appendAuditLog, type AuditDb } from '../audit/audit-repository.ts';
import type { AuthDb } from './auth-db.ts';
import {
  type OwnerCountInput,
  wouldRemoveLastActiveOwner,
} from './invariants.ts';
import { readLockedActiveOwnersForUpdate } from './owner-active-lock.ts';
import type { OwnerConcurrencyTestHooks } from './owner-concurrency.ts';
import { deleteSessionsForMember } from './session-service.ts';

export type MemberStatus = 'active' | 'disabled';

type MemberDb = AuthDb & AuditDb;

/**
 * Sets allowlist status and revokes sessions in one transaction (P2-R24).
 * Enforces the last-active-owner invariant when disabling.
 */
export async function setMemberStatus(
  db: MemberDb,
  memberId: string,
  status: MemberStatus,
  actorMemberId: string | null,
  now: Date = new Date(),
  testHooks: OwnerConcurrencyTestHooks = {},
): Promise<void> {
  await db.$transaction(async (tx: MemberDb) => {
    const member = await tx.member.findUnique({ where: { id: memberId } });
    if (!member) {
      throw new Error('member not found');
    }

    if (status === 'disabled' || status === 'active') {
      await testHooks.awaitRaceBarrier?.();
      await testHooks.memberStatusBeforeOwnerLock?.();
      const lockedOwners = await readLockedActiveOwnersForUpdate(tx, {
        usePlainRosterForTests: testHooks.usePlainRosterForTests,
      });
      const fresh = await tx.member.findUnique({ where: { id: memberId } });
      if (!fresh) {
        throw new Error('member not found');
      }
      if (status === 'disabled' && fresh.role === 'owner') {
        const inputs: OwnerCountInput[] = lockedOwners
          .filter((row) => row.status === 'active')
          .map((row) => ({
            memberId: row.id,
            role: row.role === 'owner' ? 'owner' : 'member',
            status: row.status === 'active' ? 'active' : 'disabled',
          }));
        if (wouldRemoveLastActiveOwner(inputs, memberId)) {
          throw new Error('cannot disable the last active owner');
        }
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

    await appendAuditLog(
      db,
      {
        actorId: actorMemberId,
        action: status === 'disabled' ? 'member.disable' : 'member.enable',
        targetType: 'member',
        targetId: memberId,
        outcome: 'ok',
        at: now,
      },
      tx,
    );

    await testHooks.memberStatusFailAfterAuditAppend?.();
  });
}

/**
 * Disables a member and revokes sessions.
 * Caller must run can() before invoking once S2f wires the admin API (not enforced here).
 */
export async function disableMember(
  db: MemberDb,
  memberId: string,
  actorMemberId: string | null,
  now: Date = new Date(),
  testHooks: OwnerConcurrencyTestHooks = {},
): Promise<void> {
  await setMemberStatus(db, memberId, 'disabled', actorMemberId, now, testHooks);
}