import { appendAuditLog } from '../audit/audit-repository.ts';
import { type AuthenticatedActor, can } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/studio-db-types.ts';
import { planProjectCreate } from './channel-plan.ts';
import type { ReleasePort } from './project-resource.ts';
import { StudioHandlerError } from './service-error.ts';

/** Shared service context (S3 Revision 1). The actor comes from the session, never from the body. */
export type ServiceCtx = {
  db: StudioDb;
  actor: AuthenticatedActor;
  requestId: string;
  clientIp: string | null;
  releases: ReleasePort;
  now?: () => Date;
};

/** Create body after route validation. The service copies these fields one by one; it never spreads the body. */
export type CreateProjectBody = {
  key: string;
  name: string;
  note?: string;
  packageVersion?: string;
};

const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

// Prisma unique violation on Project.key (also how a concurrent duplicate key shows up).
function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 'P2002'
  );
}

/**
 * Creates a project with its first channel (S3 P7). Owner-only: `can()` runs before any read,
 * lock or transaction. One transaction takes the release head lock first (S5 P6), then holds the key
 * check, the rows, the audit row and the history row; any throw rolls all of it back.
 */
export async function createProject(ctx: ServiceCtx, body: CreateProjectBody): Promise<{ key: string }> {
  if (!can(ctx.actor, 'project.manage', { scope: 'project' })) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
  const { key } = body;
  try {
    await ctx.db.$transaction(async (tx: StudioTx) => {
      // The release head lock is the first statement (S5 P6): a publish that holds the head cannot
      // be overtaken by a project it does not see, and no project lock is taken before the head.
      const newestReleaseId = await ctx.releases.lockNewest(tx);
      const existing = await tx.project.findUnique({ where: { key }, select: { id: true } });
      if (existing !== null) {
        throw new StudioHandlerError({ code: 'CONFLICT', reason: 'key_taken' });
      }

      const plan = planProjectCreate(key, newestReleaseId);

      const project = await tx.project.create({
        data: {
          key,
          name: body.name,
          note: body.note,
          packageVersion: body.packageVersion,
          imageHosts: [],
          createdById: ctx.actor.memberId,
        },
        select: { id: true },
      });

      await tx.channel.create({
        data: {
          projectId: project.id,
          name: plan.channel.name,
          policy: plan.channel.policy,
          releaseId: plan.channel.releaseId,
          revision: plan.channel.revision,
          updatedById: ctx.actor.memberId,
        },
      });

      const audit = await appendAuditLog(tx, {
        action: 'project.create',
        outcome: 'ok',
        actorId: ctx.actor.memberId,
        targetType: 'project',
        targetId: project.id,
        projectId: project.id,
        requestId: ctx.requestId,
        clientIp: ctx.clientIp,
        meta: { channel: plan.channel.name },
        at: ctx.now?.(),
      });

      if (plan.history !== null) {
        await tx.channelMove.create({
          data: {
            projectKey: plan.history.projectKey,
            channelName: plan.history.channelName,
            fromRelease: plan.history.fromRelease,
            toRelease: plan.history.toRelease,
            reason: plan.history.reason,
            actorId: ctx.actor.memberId,
            auditId: audit.id,
          },
        });
      }
    }, TX_OPTIONS);
  } catch (error) {
    if (isUniqueConflict(error)) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'key_taken' });
    }
    throw error;
  }
  return { key };
}
