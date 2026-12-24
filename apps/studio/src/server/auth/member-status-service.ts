import { appendAuditLog } from '../audit/audit-repository.ts';
import type { StudioDb, StudioTx } from '../db/index.ts';
import {
  type OwnerCountInput,
  wouldRemoveLastActiveOwner,
} from './invariants.ts';
import { readLockedOwnerRoleRowsForUpdate } from './owner-active-lock.ts';
import type { OwnerConcurrencyTestHooks } from './owner-concurrency.ts';
import { deleteSessionsForMember } from './session-service.ts';

export type MemberStatus = 'active' | 'disabled';

export type MemberStatusErrorCode = 'not_found' | 'forbidden' | 'last_owner';

/** Typed failure for member status changes; callers catch it by `code` (S2g PR9). */
export class MemberStatusError extends Error {
  readonly code: MemberStatusErrorCode;

  constructor(code: MemberStatusErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Request context written onto the audit row (S2g PR10). clientIp is normalized and HMAC-hashed by appendAuditLog. */
export type MemberStatusAuditContext = {
  requestId?: string | null;
  clientIp?: string | null;
};

/**
 * Sets allowlist status and revokes sessions in one transaction (P2-R24).
 * Enforces the last-active-owner invariant when disabling.
 * A non-null actor must still be an active owner under the owner lock (S2g PR9), as removeMember does.
 * The member actions (S2g PR10) always pass the session actor id. A null actor is the system path,
 * used only by tests; no production caller passes null.
 */
export async function setMemberStatus(
  db: StudioDb,
  memberId: string,
  status: MemberStatus,
  actorMemberId: string | null,
  now: Date = new Date(),
  testHooks: OwnerConcurrencyTestHooks = {},
  audit: MemberStatusAuditContext = {},
): Promise<void> {
  await db.$transaction(async (tx: StudioTx) => {
    const member = await tx.member.findUnique({ where: { id: memberId } });
    if (!member) {
      throw new MemberStatusError('not_found', 'member not found');
    }

    await testHooks.awaitRaceBarrier?.();
    await testHooks.memberStatusBeforeOwnerLock?.();
    const lockedOwners = await readLockedOwnerRoleRowsForUpdate(tx, {
      usePlainRosterForTests: testHooks.usePlainRosterForTests,
    });
    // The owner lock covers every owner row, so an actor disabled or demoted since the caller's check is not active here.
    if (actorMemberId !== null) {
      const actorIsActiveOwner = lockedOwners.some(
        (row) => row.id === actorMemberId && row.role === 'owner' && row.status === 'active',
      );
      if (!actorIsActiveOwner) {
        throw new MemberStatusError('forbidden', 'actor must be an active owner');
      }
    }
    const fresh = await tx.member.findUnique({ where: { id: memberId } });
    if (!fresh) {
      throw new MemberStatusError('not_found', 'member not found');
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
        throw new MemberStatusError('last_owner', 'cannot disable the last active owner');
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
        requestId: audit.requestId ?? null,
        clientIp: audit.clientIp ?? null,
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
  db: StudioDb,
  memberId: string,
  actorMemberId: string | null,
  now: Date = new Date(),
  testHooks: OwnerConcurrencyTestHooks = {},
  audit: MemberStatusAuditContext = {},
): Promise<void> {
  await setMemberStatus(db, memberId, 'disabled', actorMemberId, now, testHooks, audit);
}