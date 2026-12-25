import { canonicalStringify, type TokenSetDoc } from '@parker2808/cms-core/release';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { can } from '../auth/policy.ts';
import type { StudioTx } from '../db/studio-db-types.ts';
import type { ServiceCtx } from '../projects/create-project.ts';
import { resolveProjectResource, UNKNOWN_PROJECT_RESOURCE_ID } from '../projects/project-resource.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { SHARED_SCOPE, TOKEN_DRAFT_KEY, TOKEN_DRAFT_KIND } from '../tokens/read-tokens.ts';
import type { TokenSaveTarget } from '../tokens/save-tokens.ts';
import { isReleaseIntegrityError, recordReleaseIntegrityFailure } from './integrity.ts';
import { hashCanonical, ReleaseDataError } from './release-doc.ts';

// Revert service for the review screen (S5 P11; design 2.5, with Revision 1 item 4 and R1.1).
// It copies the latest release's document for one token scope back into the draft. It never deletes a
// row (the revision would restart at 0 and accept stale clients), and it writes nothing when the copy
// equals the stored document.
//
// Order (design 3): permission first (before any read but the project id), then one transaction:
// the release head lock (through ctx.releases, the first statement), the project for the project scope
// (unknown = NOT_FOUND, archived = 409), the draft row (current read), the revision compare, then the
// release's items under lock. A head with no release is refused (422 no_release): there is nothing to
// revert to. The write is the same compare-and-swap as save-tokens.ts, and `draft.revert` is appended in
// the same transaction, so an audit failure rolls the write back.
//
// Authorization and the lock helpers are mirrored from save-tokens.ts and import-tokens.ts, as in those files.

const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

export type TokenRevertInput = { expectedRevision: number };

/** `changed` is false when the copy equals the stored document: nothing was written and nothing audited. */
export type TokenRevertResult = { scope: string; revision: number; changed: boolean };

type StoredRow = { id: string; doc: unknown; revision: number };

function emptyDoc(): TokenSetDoc {
  return { schemaVersion: 1, values: {} };
}

function notFound(): StudioHandlerError {
  return new StudioHandlerError({ code: 'NOT_FOUND' });
}

function forbidden(): StudioHandlerError {
  return new StudioHandlerError({ code: 'FORBIDDEN' });
}

function archived(): StudioHandlerError {
  return new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
}

function stale(): StudioHandlerError {
  return new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
}

function noRelease(): StudioHandlerError {
  return new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'no_release' });
}

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && (error as { code: unknown }).code === 'P2002'
  );
}

/** Permission per scope, before any token row, lock or release read (same answers as save-tokens.ts). */
async function authorize(ctx: ServiceCtx, target: TokenSaveTarget): Promise<void> {
  if (target.scope === 'shared') {
    if (!can(ctx.actor, 'project.read', { scope: 'shared' })) throw notFound();
    if (!can(ctx.actor, 'draft.edit.shared', { scope: 'shared' })) throw forbidden();
    return;
  }
  const resource = await resolveProjectResource(ctx.db, target.key);
  // An owner passes every can() check, so an unknown key is refused here, before the head is read (the same 404 as the save).
  if (resource.projectId === UNKNOWN_PROJECT_RESOURCE_ID) throw notFound();
  if (!can(ctx.actor, 'project.read', resource)) throw notFound();
  if (!can(ctx.actor, 'draft.edit', resource)) throw forbidden();
}

/**
 * The document the release holds for one token scope: the stored document of its item, or an empty document
 * when the release has no item for that scope. The items are read under lock and the one blob this copies is
 * verified against its checksum. A mismatch is an integrity failure (BLOB_CHECKSUM): the transaction rolls back, the
 * failure is recorded outside it, and the route answers 500. `observed.seq` is the release seq this attempt read.
 */
async function releasedDoc(
  tx: StudioTx,
  releaseId: string,
  scope: string,
  observed: { seq: number },
): Promise<TokenSetDoc> {
  const release = await tx.lockReleaseById(releaseId);
  if (release === null) throw new Error('release head names a release that does not exist');
  observed.seq = release.seq;
  const items = await tx.lockReleaseItems(releaseId, release.itemCount);
  const item = items.find(
    (row) => row.kind === TOKEN_DRAFT_KIND && row.scope === scope && row.key === TOKEN_DRAFT_KEY,
  );
  if (item === undefined) return emptyDoc();
  if (hashCanonical(item.doc) !== item.blobChecksum) throw new ReleaseDataError('BLOB_CHECKSUM');
  return item.doc as TokenSetDoc;
}

/** Writes the copied document: a create when no row exists, else a compare-and-swap on {id, revision}. */
async function writeDraft(
  ctx: ServiceCtx,
  tx: StudioTx,
  row: StoredRow | null,
  scope: string,
  doc: TokenSetDoc,
): Promise<{ draftId: string; revision: number }> {
  const checksum = hashCanonical(doc);
  if (row === null) {
    try {
      const created = await tx.draft.create({
        data: {
          kind: TOKEN_DRAFT_KIND,
          scope,
          key: TOKEN_DRAFT_KEY,
          doc,
          checksum,
          revision: 1,
          updatedById: ctx.actor.memberId,
        },
        select: { id: true },
      });
      return { draftId: created.id, revision: 1 };
    } catch (error) {
      if (isUniqueConflict(error)) throw stale();
      throw error;
    }
  }
  // The guard is the draft row lock held since lockDraft. The revision filter is a snapshot SELECT inside
  // Prisma's updateMany, not a guard on its own: the count check is the backstop (R1.1, design section 2.5).
  const updated = await tx.draft.updateMany({
    where: { id: row.id, revision: row.revision },
    data: { doc, checksum, revision: row.revision + 1, updatedById: ctx.actor.memberId },
  });
  if (updated.count !== 1) throw stale();
  return { draftId: row.id, revision: row.revision + 1 };
}

/**
 * Reverts the shared layer or one project to the latest release (S5 P11). One transaction:
 * - the head is locked first and must name a release (no release = 422 no_release);
 * - project scope: lock the project (unknown = NOT_FOUND, archived = 409) and use the stored key as the scope;
 * - lock the draft row (current read); a read revision different from expectedRevision is 409 stale;
 * - an unchanged copy writes nothing and audits nothing; otherwise write and append `draft.revert`.
 * An integrity failure (a stored blob that does not match its checksum) is recorded after the transaction has rolled
 * back, as restore does, and the original error is rethrown so the route answers 500.
 */
export async function revertTokens(
  ctx: ServiceCtx,
  target: TokenSaveTarget,
  input: TokenRevertInput,
): Promise<TokenRevertResult> {
  await authorize(ctx, target);
  const observed = { seq: 0 };
  try {
    return await revertAttempt(ctx, target, input, observed);
  } catch (error) {
    if (isReleaseIntegrityError(error)) {
      await recordReleaseIntegrityFailure(
        {
          db: ctx.db,
          actorId: ctx.actor.memberId,
          requestId: ctx.requestId,
          clientIp: ctx.clientIp,
          at: ctx.now?.() ?? new Date(),
        },
        observed.seq,
      );
    }
    throw error;
  }
}

/** One attempt: the whole write transaction. Throws to roll back; nothing is kept unless every check passes. */
async function revertAttempt(
  ctx: ServiceCtx,
  target: TokenSaveTarget,
  input: TokenRevertInput,
  observed: { seq: number },
): Promise<TokenRevertResult> {
  return ctx.db.$transaction(async (tx: StudioTx): Promise<TokenRevertResult> => {
    const releaseId = await ctx.releases.lockNewest(tx);
    if (releaseId === null) throw noRelease();

    let scope = SHARED_SCOPE;
    let projectId: string | null = null;
    if (target.scope === 'project') {
      const locked = await tx.lockProject(target.key);
      if (locked === null) throw notFound();
      if (locked.project.status === 'archived') throw archived();
      // The stored key is the scope. The lookup may match a different casing of the caller's key.
      scope = locked.project.key;
      projectId = locked.project.id;
    }

    // A current read, not a snapshot read: a save that committed after BEGIN must be seen here (see save-tokens.ts).
    const row: StoredRow | null = await tx.lockDraft({ kind: TOKEN_DRAFT_KIND, scope, key: TOKEN_DRAFT_KEY });
    const readRevision = row?.revision ?? 0;
    if (readRevision !== input.expectedRevision) throw stale();

    const doc = await releasedDoc(tx, releaseId, scope, observed);
    if (canonicalStringify(row?.doc ?? emptyDoc()) === canonicalStringify(doc)) {
      return { scope, revision: readRevision, changed: false };
    }

    const written = await writeDraft(ctx, tx, row, scope, doc);

    // In the same transaction as the write: if this throws, the write above is rolled back too.
    await appendAuditLog(tx, {
      action: 'draft.revert',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'draft',
      targetId: written.draftId,
      projectId,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: { kind: TOKEN_DRAFT_KIND, scope, key: TOKEN_DRAFT_KEY },
      at: ctx.now?.(),
    });

    return { scope, revision: written.revision, changed: true };
  }, TX_OPTIONS);
}
