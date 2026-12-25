import { appendAuditLog } from '../audit/audit-repository.ts';
import { can } from '../auth/policy.ts';
import type { StudioTx } from '../db/studio-db-types.ts';
import { checkChannelAdd } from './channel-plan.ts';
import type { ServiceCtx } from './create-project.ts';
import { channelNameSchema, type ChannelPolicy, channelPolicySchema } from './project-validation.ts';
import { StudioHandlerError } from './service-error.ts';

/** Never deletable (S3 P10, DP): every project keeps its production channel. */
const PRODUCTION_CHANNEL = 'production';

const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

export type ChannelAddInput = { name: string; policy: ChannelPolicy };

/**
 * Owner-only gate for channel writes (S3 P10). Runs before any read, lock or transaction.
 * A member or editor gets 403 and nothing is read, locked or written.
 */
function requireChannelManage(ctx: ServiceCtx): void {
  if (!can(ctx.actor, 'channel.manage', { scope: 'project' })) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
}

/** Clock for `at` on audit rows: the injected `now` in tests, else the real time. */
function clock(ctx: ServiceCtx): Date {
  return ctx.now?.() ?? new Date();
}

/**
 * Adds a channel (S3 P10). The release head is locked first (S5 P6), then the project row, then the
 * channel names are read from that lock, so the count and the duplicate check see every concurrent add. An archived project is
 * refused (DP). The new channel points at the newest release for both policies (DP). A history row with
 * reason `create` is always written (its toRelease is null when there is no release), and the revision is
 * seeded above every earlier revision of the name (S6 P7). An enqueue happens only with a non-null release.
 * One transaction; any throw rolls back every write, including the audit row.
 */
export async function addChannel(
  ctx: ServiceCtx,
  key: string,
  input: ChannelAddInput,
): Promise<{ name: string }> {
  requireChannelManage(ctx);
  const name = channelNameSchema.parse(input.name);
  const policy = channelPolicySchema.parse(input.policy);
  const at = clock(ctx);

  await ctx.db.$transaction(async (tx: StudioTx) => {
    // The release head lock is the first statement (S5 P6). Its release id is the one the new channel
    // points at: the head stays locked until this transaction ends.
    const releaseId = await ctx.releases.lockNewest(tx);
    const locked = await tx.lockProject(key);
    if (locked === null) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    if (locked.project.status === 'archived') {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
    }
    const verdict = checkChannelAdd(
      locked.channels.map((channel) => channel.name),
      name,
    );
    if (verdict !== 'ok') {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: verdict });
    }

    // S6 P7 (R1.2 item 7): every earlier revision of this name has one history row, so the new revision is
    // one above their count. A channel deleted and added again never reuses a revision a client may hold.
    const earlierSteps = await tx.countChannelHistoryForUpdate(locked.project.key, name);
    const channel = await tx.channel.create({
      data: {
        projectId: locked.project.id,
        name,
        policy,
        releaseId,
        revision: earlierSteps + 1,
        updatedById: ctx.actor.memberId,
      },
    });

    const audit = await appendAuditLog(tx, {
      action: 'channel.create',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'channel',
      targetId: channel.id,
      projectId: locked.project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: releaseId === null ? { channel: name, policy } : { channel: name, policy, releaseId },
      at,
    });

    // The `create` row is written even with no release (R1.2 item 7), so each revision of this name has one row.
    await tx.channelMove.create({
      data: {
        projectKey: locked.project.key,
        channelName: name,
        fromRelease: null,
        toRelease: releaseId,
        reason: 'create',
        actorId: ctx.actor.memberId,
        auditId: audit.id,
      },
    });
    // A channel with no release has nothing to deliver, so nothing is enqueued (S6 P7).
    if (releaseId !== null) {
      await tx.enqueueOutbox({ event: 'channel.moved', projectId: locked.project.id, channelName: name });
    }
  }, TX_OPTIONS);
  return { name };
}

/**
 * Deletes a channel (S3 P10). The body must repeat the channel name (`confirm_mismatch` is 422).
 * `production` is refused (409 `channel_protected`). History rows are kept: only the channel row
 * is removed. The delete is scoped to the locked project.
 */
export async function deleteChannel(
  ctx: ServiceCtx,
  key: string,
  name: string,
  confirmName: string,
): Promise<{ name: string }> {
  requireChannelManage(ctx);
  const channelName = channelNameSchema.parse(name);
  if (confirmName !== channelName) {
    throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'confirm_mismatch' });
  }
  const at = clock(ctx);

  await ctx.db.$transaction(async (tx: StudioTx) => {
    const locked = await tx.lockProject(key);
    if (locked === null) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    if (locked.project.status === 'archived') {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
    }
    if (channelName === PRODUCTION_CHANNEL) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'channel_protected' });
    }
    const channel = locked.channels.find((row) => row.name === channelName);
    if (channel === undefined) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }

    const removed = await tx.channel.deleteMany({
      where: { id: channel.id, projectId: locked.project.id },
    });
    if (removed.count !== 1) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }

    await appendAuditLog(tx, {
      action: 'channel.delete',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'channel',
      targetId: channel.id,
      projectId: locked.project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta:
        channel.releaseId === null
          ? { channel: channelName, policy: channel.policy }
          : { channel: channelName, policy: channel.policy, releaseId: channel.releaseId },
      at,
    });
  }, TX_OPTIONS);
  return { name: channelName };
}
