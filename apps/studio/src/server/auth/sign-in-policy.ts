import { appendAuditLog } from '../audit/audit-repository.ts';
import type { StudioDb, StudioTx } from '../db/index.ts';
import { readLockedOwnerRoleRowsForUpdate } from './owner-active-lock.ts';
import type { OwnerConcurrencyTestHooks } from './owner-concurrency.ts';

export type AuthEnvSignIn = {
  ownerGithubId: string | null;
  ownerReset: boolean;
  /** Normalized client IP from getClientIp, set by the caller; absent or null writes no AuditIp (P2-R51). */
  clientIp?: string | null;
};

export type SignInDecision =
  | { allowed: true }
  | { allowed: false; reason: 'disabled' | 'unknown' | 'deny' };

function normalizeGithubId(value: string | undefined | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return null;
  return trimmed;
}

export function parseOwnerGithubId(raw: string | undefined): string | null {
  return normalizeGithubId(raw);
}

/**
 * Exact match only (no trim): Production sets STUDIO_OWNER_RESET=1 for one sign-in, then removes it.
 */
export function parseOwnerReset(raw: string | undefined): boolean {
  return raw === '1';
}

/**
 * Owner recovery and allowlist gate for the Auth.js signIn callback (P2-R8, P2-R9, P2-R12).
 * Mutations run before returning allowed; on DB error callers must deny (fail closed).
 */
export async function runOwnerRecoveryAndAllowlist(
  db: StudioDb,
  env: AuthEnvSignIn,
  githubId: string,
  login: string,
  now: Date = new Date(),
  testHooks: OwnerConcurrencyTestHooks = {},
): Promise<SignInDecision> {
  const ownerId = env.ownerGithubId;

  if (ownerId && githubId === ownerId) {
    await db.$transaction(async (tx: StudioTx) => {
      const existing = await tx.member.findUnique({ where: { githubId } });

      if (env.ownerReset) {
        await testHooks.awaitRaceBarrier?.();
        await testHooks.ownerResetBarrierSideEffect?.();
        const lockedOwners = await readLockedOwnerRoleRowsForUpdate(tx, {
          usePlainRosterForTests: testHooks.usePlainRosterForTests,
        });
        await testHooks.ownerResetAfterOwnerLock?.();
        const otherOwners = lockedOwners.filter((row) => row.id !== existing?.id);
        const ownerUserIds = otherOwners
          .map((row) => row.userId)
          .filter((id): id is string => id != null);

        if (ownerUserIds.length > 0) {
          await tx.session.deleteMany({ where: { userId: { in: ownerUserIds } } });
        }
        if (otherOwners.length > 0) {
          await tx.member.updateMany({
            where: { id: { in: otherOwners.map((row) => row.id) } },
            data: { role: 'member', status: 'disabled', disabledAt: now },
          });
        }

        await appendAuditLog(
          db,
          {
            action: 'member.owner.reset',
            targetType: 'githubId',
            targetId: githubId,
            outcome: 'ok',
            meta: { disabledOwners: otherOwners.length },
            at: now,
            clientIp: env.clientIp ?? null,
          },
          tx,
        );

        await testHooks.ownerResetFailAfterAuditAppend?.();
      }

      if (existing) {
        await tx.member.update({
          where: { id: existing.id },
          data: {
            role: 'owner',
            status: 'active',
            login,
            disabledAt: null,
            lastLoginAt: now,
          },
        });
      } else {
        await tx.member.create({
          data: {
            githubId,
            login,
            role: 'owner',
            status: 'active',
            lastLoginAt: now,
          },
        });
      }
    });
    return { allowed: true };
  }

  const member = await db.member.findUnique({ where: { githubId } });
  if (!member || member.status !== 'active') {
    return {
      allowed: false,
      reason: member?.status === 'disabled' ? 'disabled' : 'unknown',
    };
  }

  await db.member.update({
    where: { id: member.id },
    data: { login, lastLoginAt: now },
  });
  return { allowed: true };
}

/** Links Member.userId after Auth.js created or loaded the User row. */
export async function linkMemberToUser(
  db: StudioDb,
  githubId: string,
  userId: string,
): Promise<void> {
  await db.member.updateMany({
    where: { githubId, userId: null },
    data: { userId },
  });
}