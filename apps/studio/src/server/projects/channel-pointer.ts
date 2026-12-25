import { appendAuditLog } from '../audit/audit-repository.ts';
import { can } from '../auth/policy.ts';
import type { StudioTx } from '../db/studio-db-types.ts';
import { planManualMove, planPolicyChange } from './channel-plan.ts';
import type { ServiceCtx } from './create-project.ts';
import {
  channelNameSchema,
  type ChannelPolicy,
  channelPolicySchema,
  expectedRevisionSchema,
  moveActionForReason,
  type MoveRouteReason,
  moveRouteReasonSchema,
  projectKeySchema,
  releaseIdSchema,
} from './project-validation.ts';
import { StudioHandlerError } from './service-error.ts';

const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

export type PolicyChangeInput = { policy: ChannelPolicy; expectedRevision: number };
export type MoveInput = { toReleaseId: string; reason: MoveRouteReason; expectedRevision: number };
/** `changed` is false for a no-op: nothing was written. `revision` is the row's revision after the call. */
export type PointerResult = { name: string; revision: number; changed: boolean };

function clock(ctx: ServiceCtx): Date {
  return ctx.now?.() ?? new Date();
}

/**
 * Changes a channel's policy (S3 P11). Owner-only (`channel.manage`), checked before any read or lock.
 * Under the release head lock, then the project lock (S5 P6): archived is 409, a stale revision is 409 (also when the policy is unchanged),
 * and only then does the planner decide. Every change writes the CAS update, the `channel.policy`
 * audit row and a `policy` history row, even when the pointer does not move. No change writes nothing.
 */
export async function changePolicy(
  ctx: ServiceCtx,
  key: string,
  name: string,
  input: PolicyChangeInput,
): Promise<PointerResult> {
  if (!can(ctx.actor, 'channel.manage', { scope: 'project' })) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
  const projectKey = projectKeySchema.parse(key);
  const channelName = channelNameSchema.parse(name);
  const policy = channelPolicySchema.parse(input.policy);
  const expectedRevision = expectedRevisionSchema.parse(input.expectedRevision);
  const at = clock(ctx);

  return ctx.db.$transaction(async (tx: StudioTx) => {
    // The release head lock is the first statement (S5 P6): a `latest` policy points at the newest release,
    // which a publish may be moving. No project lock is taken before the head.
    const newestReleaseId = await ctx.releases.lockNewest(tx);
    const locked = await tx.lockProject(projectKey);
    if (locked === null) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    const row = locked.channels.find((channel) => channel.name === channelName);
    if (row === undefined) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    if (locked.project.status === 'archived') {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
    }
    if (row.revision !== expectedRevision) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
    }

    const plan = planPolicyChange({
      projectKey: locked.project.key,
      // An archived project was refused above, so the planner's archived branch is never reached here.
      status: 'active',
      channel: {
        name: row.name,
        policy: row.policy as ChannelPolicy,
        releaseId: row.releaseId,
        revision: row.revision,
      },
      policy,
      newestReleaseId,
    });
    if (!plan.ok) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
    }
    const change = plan.change;
    if (change === null) {
      return { name: row.name, revision: row.revision, changed: false };
    }

    const updated = await tx.channel.updateMany({
      where: { id: row.id, projectId: locked.project.id, revision: expectedRevision },
      data: {
        policy: change.policy,
        releaseId: change.toRelease,
        revision: change.toRevision,
        updatedById: ctx.actor.memberId,
      },
    });
    if (updated.count !== 1) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
    }

    const audit = await appendAuditLog(tx, {
      action: 'channel.policy',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'channel',
      targetId: row.id,
      projectId: locked.project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta:
        change.toRelease === null
          ? { channel: row.name, policy: change.policy }
          : { channel: row.name, policy: change.policy, releaseId: change.toRelease },
      at,
    });

    await tx.channelMove.create({
      data: {
        projectKey: locked.project.key,
        channelName: row.name,
        fromRelease: change.fromRelease,
        toRelease: change.toRelease,
        reason: change.reason,
        actorId: ctx.actor.memberId,
        auditId: audit.id,
      },
    });
    // S6 P7: every revision change enqueues. A re-pin keeps the release but bumps the revision, and without a row a
    // pending row for the old revision would never be replaced (recorded in PROJECT_CONTEXT, S6 P7).
    await tx.enqueueOutbox({ event: 'channel.moved', projectId: locked.project.id, channelName: row.name });
    return { name: row.name, revision: change.toRevision, changed: true };
  }, TX_OPTIONS);
}

/**
 * Moves a channel to a release (S3 P11). The reason picks the action before anything else:
 * `can(moveActionForReason(reason))` runs before any read, lock or transaction, so a denied actor
 * reads nothing. Under the lock: archived is 409, a stale revision is 409 (also when the target is
 * the current release), the target must exist (422 `release_not_found`, read under the lock), then the
 * planner decides. The CAS update, the audit row (same action as the gate) and the history row
 * (from, to, reason) are written in the transaction. A same-target move writes nothing. No release
 * head lock: a move only points a channel at an existing, immutable release (S5 P6).
 */
export async function moveChannel(
  ctx: ServiceCtx,
  key: string,
  name: string,
  input: MoveInput,
): Promise<PointerResult> {
  const reason = moveRouteReasonSchema.parse(input.reason);
  const action = moveActionForReason(reason);
  if (!can(ctx.actor, action, { scope: 'project' })) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
  const projectKey = projectKeySchema.parse(key);
  const channelName = channelNameSchema.parse(name);
  const toReleaseId = releaseIdSchema.parse(input.toReleaseId);
  const expectedRevision = expectedRevisionSchema.parse(input.expectedRevision);
  const at = clock(ctx);

  return ctx.db.$transaction(async (tx: StudioTx) => {
    const locked = await tx.lockProject(projectKey);
    if (locked === null) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    const row = locked.channels.find((channel) => channel.name === channelName);
    if (row === undefined) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    if (locked.project.status === 'archived') {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
    }
    if (row.revision !== expectedRevision) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
    }
    if (!(await ctx.releases.exists(tx, toReleaseId))) {
      throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'release_not_found' });
    }

    const plan = planManualMove({
      projectKey: locked.project.key,
      status: 'active',
      channel: {
        name: row.name,
        policy: row.policy as ChannelPolicy,
        releaseId: row.releaseId,
        revision: row.revision,
      },
      toReleaseId,
      reason,
    });
    if (!plan.ok) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
    }
    const change = plan.change;
    if (change === null) {
      return { name: row.name, revision: row.revision, changed: false };
    }

    const updated = await tx.channel.updateMany({
      where: { id: row.id, projectId: locked.project.id, revision: expectedRevision },
      data: { releaseId: change.toRelease, revision: change.toRevision, updatedById: ctx.actor.memberId },
    });
    if (updated.count !== 1) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
    }

    const audit = await appendAuditLog(tx, {
      action,
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'channel',
      targetId: row.id,
      projectId: locked.project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: { channel: row.name, releaseId: toReleaseId, reason },
      at,
    });

    await tx.channelMove.create({
      data: {
        projectKey: locked.project.key,
        channelName: row.name,
        fromRelease: change.fromRelease,
        toRelease: change.toRelease,
        reason: change.reason,
        actorId: ctx.actor.memberId,
        auditId: audit.id,
      },
    });
    await tx.enqueueOutbox({ event: 'channel.moved', projectId: locked.project.id, channelName: row.name });
    return { name: row.name, revision: change.toRevision, changed: true };
  }, TX_OPTIONS);
}
