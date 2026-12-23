import { appendAuditLog } from '../audit/audit-repository.ts';
import { can } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/studio-db-types.ts';
import type { ServiceCtx } from './create-project.ts';
import { StudioHandlerError } from './service-error.ts';

/** Locked project row, as returned by `tx.lockProject(key)` (S3 P2b). */
type LockedProject = NonNullable<Awaited<ReturnType<StudioTx['lockProject']>>>['project'];

/** PATCH body after route validation. Only the fields present are written (S3 P8, L1). */
export type ProjectUpdateBody = {
  name?: string;
  note?: string | null;
  packageVersion?: string | null;
  imageHosts?: string[];
};

type ProjectUpdateData = {
  name?: string;
  note?: string | null;
  packageVersion?: string | null;
  imageHosts?: string[];
};

const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

/**
 * Owner-only gate for every lifecycle write (S3 P8). Runs before any read, lock or transaction.
 * A member or editor gets 403 and nothing is read, locked or written.
 */
function requireOwnerWrite(ctx: ServiceCtx): void {
  if (!can(ctx.actor, 'project.manage', { scope: 'project' })) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
}

/** Clock for `archivedAt` and audit rows: the injected `now` in tests, else the real time. */
function clock(ctx: ServiceCtx): Date {
  return ctx.now?.() ?? new Date();
}

/**
 * Runs `write` in one transaction after `lockProject(key)`. An unknown key is 404 before any write.
 * The project row is locked first, then its channels (S3 P2a lock order). Any throw rolls back.
 */
async function inLockedProject(
  db: StudioDb,
  key: string,
  write: (tx: StudioTx, project: LockedProject) => Promise<void>,
): Promise<void> {
  await db.$transaction(async (tx: StudioTx) => {
    const locked = await tx.lockProject(key);
    if (locked === null) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    await write(tx, locked.project);
  }, TX_OPTIONS);
}

/**
 * PATCH a project's fields (S3 P8). Owner-only. Writes only the fields the body names, then one
 * `project.update` audit row whose meta lists the field names (never their values), in the same
 * transaction. An archived project can still be updated (DP). An empty body writes nothing.
 */
export async function updateProject(
  ctx: ServiceCtx,
  key: string,
  body: ProjectUpdateBody,
): Promise<{ key: string }> {
  requireOwnerWrite(ctx);

  const fields: string[] = [];
  const data: ProjectUpdateData = {};
  if (body.name !== undefined) {
    fields.push('name');
    data.name = body.name;
  }
  if (body.note !== undefined) {
    fields.push('note');
    data.note = body.note;
  }
  if (body.packageVersion !== undefined) {
    fields.push('packageVersion');
    data.packageVersion = body.packageVersion;
  }
  if (body.imageHosts !== undefined) {
    fields.push('imageHosts');
    data.imageHosts = [...body.imageHosts];
  }

  await inLockedProject(ctx.db, key, async (tx, project) => {
    if (fields.length === 0) return;
    await tx.project.update({ where: { id: project.id }, data, select: { id: true } });
    await appendAuditLog(tx, {
      action: 'project.update',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'project',
      targetId: project.id,
      projectId: project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: { fields: fields.join(',') },
      at: clock(ctx),
    });
  });
  return { key };
}

/**
 * Archives a project (S3 P8). Owner-only. The body must repeat the key (`confirm_mismatch` is 422).
 * Sets status and `archivedAt`; channel pointers and revisions are not touched. Already archived:
 * no write and no audit (DP).
 */
export async function archiveProject(
  ctx: ServiceCtx,
  key: string,
  confirmKey: string,
): Promise<{ key: string }> {
  requireOwnerWrite(ctx);
  if (confirmKey !== key) {
    throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'confirm_mismatch' });
  }

  await inLockedProject(ctx.db, key, async (tx, project) => {
    if (project.status === 'archived') return;
    const at = clock(ctx);
    await tx.project.update({
      where: { id: project.id },
      data: { status: 'archived', archivedAt: at },
      select: { id: true },
    });
    await appendAuditLog(tx, {
      action: 'project.archive',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'project',
      targetId: project.id,
      projectId: project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      at,
    });
  });
  return { key };
}

/**
 * Restores an archived project (S3 P8). Owner-only. Clears status and `archivedAt`; pointers are
 * untouched. Already active: no write and no audit (DP).
 */
export async function restoreProject(ctx: ServiceCtx, key: string): Promise<{ key: string }> {
  requireOwnerWrite(ctx);

  await inLockedProject(ctx.db, key, async (tx, project) => {
    if (project.status === 'active') return;
    const at = clock(ctx);
    await tx.project.update({
      where: { id: project.id },
      data: { status: 'active', archivedAt: null },
      select: { id: true },
    });
    await appendAuditLog(tx, {
      action: 'project.restore',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'project',
      targetId: project.id,
      projectId: project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      at,
    });
  });
  return { key };
}
