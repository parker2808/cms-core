import { canonicalStringify, type TokenSetDoc } from '@parker2808/cms-core/release';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { can } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/index.ts';
import type { ServiceCtx } from '../projects/create-project.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { SHARED_SCOPE, TOKEN_DRAFT_KEY, TOKEN_DRAFT_KIND } from '../tokens/read-tokens.ts';
import { sanitizeStoredDoc } from '../tokens/token-doc.ts';
import { isReleaseIntegrityError, recordReleaseIntegrityFailure } from './integrity.ts';
import {
  compareText,
  type DraftRow,
  hashCanonical,
  releaseChecksum,
  ReleaseDataError,
} from './release-doc.ts';
import {
  computeReleaseSnapshot,
  lockingReleaseReader,
  readReleaseInputs,
  ReleaseReviewIntegrityError,
} from './release-snapshot.ts';

// S5 P12 (design 2.5, R1.4, R1.5 R12 and R13): restore every token draft to the content of one release. Owner
// only (release.rollback and draft.edit.shared). One write transaction with the same lock order as publish:
// head, all projects, latest channels, all drafts, then the target release and its items. The draft-set checksum
// the client read on /review must still match the current state, or the answer is 409 stale. Every token scope
// that is not archived becomes the target release's document (sanitized), or an empty document when the release
// holds no item for it. Archived scopes are skipped and reported. An unchanged scope is not written. The writes
// are compare-and-swaps on {id, revision}, so a row that moved since the locks is a 409, never an overwrite.

const RESTORE_TIMEOUT_FLOOR_MS = 10000;
const RESTORE_TIMEOUT_PER_ROW_MS = 10;
const RESTORE_TIMEOUT_CAP_MS = 18000;
const RESTORE_MAX_WAIT_MS = 5000;
const SIZING_TX_OPTIONS = { maxWait: RESTORE_MAX_WAIT_MS, timeout: 10000 } as const;

export type RestoreInput = { releaseId: string; expectedDraftSetChecksum: string };

/** Names the restore dropped from one scope's document: unknown names (orphans) and names whose values were invalid. */
export type RestoreDropped = { scope: string; orphans: string[]; invalid: string[] };

/**
 * `changed` counts the drafts written (0 when every scope already held the release's content: nothing written, nothing
 * audited). `skippedArchived` lists the archived project keys, which are never restored.
 */
export type RestoreResult = {
  seq: number;
  changed: number;
  dropped: RestoreDropped[];
  skippedArchived: string[];
};

type ScopeDoc = { doc: TokenSetDoc; orphans: string[]; invalid: string[] };

type Attempt = { input: RestoreInput; timeout: number; observed: { seq: number } };

function emptyDoc(): TokenSetDoc {
  return { schemaVersion: 1, values: {} };
}

function stale(): StudioHandlerError {
  return new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
}

function isUniqueConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

function docBytes(doc: unknown): number {
  return Buffer.byteLength(canonicalStringify(doc), 'utf8');
}

function hasValues(doc: TokenSetDoc): boolean {
  return Object.keys(doc.values).length > 0;
}

/** Owner only. Both answers come before any read: the release action, then the shared draft action. */
function authorize(ctx: ServiceCtx): void {
  if (!can(ctx.actor, 'release.rollback')) throw new StudioHandlerError({ code: 'FORBIDDEN' });
  if (!can(ctx.actor, 'draft.edit.shared', { scope: SHARED_SCOPE })) throw new StudioHandlerError({ code: 'FORBIDDEN' });
}

/**
 * Counts what the restore may touch, in a read-only transaction before the write transaction, so its timeout is
 * sized to the work (publish's rule). The counts are upper bounds; they only size the timeout.
 */
async function restoreWorkSize(db: StudioDb, releaseId: string): Promise<number> {
  return db.$transaction(async (tx: StudioTx) => {
    const target = await tx.readReleaseById(releaseId);
    const projects = await tx.project.findMany({ select: { id: true } });
    const drafts = await tx.draft.findMany({ select: { id: true } });
    const channels = await tx.channel.findMany({
      where: { policy: 'latest', project: { status: 'active' } },
      select: { id: true },
    });
    return (target?.itemCount ?? 0) + projects.length + drafts.length + channels.length;
  }, SIZING_TX_OPTIONS);
}

/**
 * Verifies the target release as it was read under lock: every blob against its checksum, then the manifest
 * checksum and the total size against the release row. A mismatch is an integrity failure (recorded after rollback).
 */
function verifyTargetItems(
  target: { checksum: string; sizeBytes: number },
  items: Awaited<ReturnType<StudioTx['lockReleaseItems']>>,
): void {
  let bytes = 0;
  for (const item of items) {
    if (hashCanonical(item.doc) !== item.blobChecksum) throw new ReleaseDataError('BLOB_CHECKSUM');
    bytes += docBytes(item.doc);
  }
  const manifest = releaseChecksum(
    items.map((item) => ({ kind: item.kind, scope: item.scope, key: item.key, checksum: item.blobChecksum })),
  );
  if (manifest !== target.checksum || bytes !== target.sizeBytes) {
    throw new ReleaseReviewIntegrityError('RELEASE_MANIFEST_MISMATCH');
  }
}

/** The target release's sanitized document for each token scope it names. A non-token item is a data error. */
function sanitizedTargetDocs(
  items: Awaited<ReturnType<StudioTx['lockReleaseItems']>>,
  knownScopes: ReadonlySet<string>,
): Map<string, ScopeDoc> {
  const byScope = new Map<string, ScopeDoc>();
  for (const item of items) {
    if (item.kind !== TOKEN_DRAFT_KIND) throw new ReleaseDataError('UNKNOWN_KIND');
    if (!knownScopes.has(item.scope)) throw new ReleaseDataError('UNKNOWN_SCOPE');
    const sanitized = sanitizeStoredDoc(item.doc);
    byScope.set(item.scope, { doc: sanitized.doc, orphans: sanitized.orphans, invalid: sanitized.invalid });
  }
  return byScope;
}

/** Writes the restored document: a create when the scope has no row, else a compare-and-swap on {id, revision}. */
async function writeRestored(
  ctx: ServiceCtx,
  tx: StudioTx,
  row: DraftRow | undefined,
  scope: string,
  doc: TokenSetDoc,
): Promise<void> {
  const checksum = hashCanonical(doc);
  if (row === undefined) {
    try {
      await tx.draft.create({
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
    } catch (error) {
      if (isUniqueConflict(error)) throw stale();
      throw error;
    }
    return;
  }
  // The guard is the draft row lock taken by lockAllDrafts. The count check is the backstop: a row that moved is 409.
  const updated = await tx.draft.updateMany({
    where: { id: row.id, revision: row.revision },
    data: { doc, checksum, revision: row.revision + 1, updatedById: ctx.actor.memberId },
  });
  if (updated.count !== 1) throw stale();
}

/** One attempt: the whole write transaction. Throws to roll back; nothing is kept unless every check passes. */
async function runRestoreAttempt(ctx: ServiceCtx, attempt: Attempt): Promise<RestoreResult> {
  const { input, observed } = attempt;
  const at = ctx.now?.() ?? new Date();
  return ctx.db.$transaction(async (tx: StudioTx): Promise<RestoreResult> => {
    // 1. The head lock is the first statement, so writers that touch a release serialise on it.
    const head = await tx.lockReleaseHead();
    observed.seq = head.seq;

    // 2. The review's reads, all locking, in lock order: projects, latest channels, drafts, then the latest release
    // and its items. The same functions as review and publish compute the checksum, so the client's value compares.
    // The head read above is the one lock: the reader's head is replaced by it, so the head is taken once.
    const reader = lockingReleaseReader(tx);
    const inputs = await readReleaseInputs({ ...reader, head: async () => head });
    const read = computeReleaseSnapshot(inputs);
    if (read.draftSetChecksum !== input.expectedDraftSetChecksum) {
      // An unknown release is 404 whatever the checksum says. This plain read locks nothing and writes nothing.
      if ((await tx.readReleaseById(input.releaseId)) === null) throw new StudioHandlerError({ code: 'NOT_FOUND' });
      throw stale();
    }

    // 3. The target release, locked after the other rows. Its items are verified before any document is used.
    const target = await tx.lockReleaseById(input.releaseId);
    if (target === null || target.id !== input.releaseId) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    observed.seq = target.seq;
    const targetItems = await tx.lockReleaseItems(target.id, target.itemCount);
    verifyTargetItems(target, targetItems);

    // 4. The documents the restore writes, per scope, after sanitizing. Archived scopes are only reported.
    const archivedKeys = inputs.projects.filter((project) => project.status !== 'active').map((project) => project.key);
    const activeKeys = inputs.projects.filter((project) => project.status === 'active').map((project) => project.key);
    const knownScopes = new Set<string>([SHARED_SCOPE, ...inputs.projects.map((project) => project.key)]);
    const targetDocs = sanitizedTargetDocs(targetItems, knownScopes);

    const draftByScope = new Map<string, DraftRow>();
    for (const row of inputs.drafts) {
      if (row.kind === TOKEN_DRAFT_KIND && row.key === TOKEN_DRAFT_KEY) draftByScope.set(row.scope, row);
    }

    // 5. Writes, one scope at a time. A scope whose stored document already equals the target is not written.
    let changed = 0;
    const dropped: RestoreDropped[] = [];
    for (const scope of [SHARED_SCOPE, ...activeKeys]) {
      const restored = targetDocs.get(scope);
      if (restored !== undefined && (restored.orphans.length > 0 || restored.invalid.length > 0)) {
        dropped.push({ scope, orphans: restored.orphans, invalid: restored.invalid });
      }
      const doc = restored?.doc ?? emptyDoc();
      const row = draftByScope.get(scope);
      if (row === undefined) {
        // An absent row is an empty document, so it is created only when the restored document has values.
        if (!hasValues(doc)) continue;
        await writeRestored(ctx, tx, undefined, scope, doc);
        changed += 1;
        continue;
      }
      if (canonicalStringify(row.doc) === canonicalStringify(doc)) continue;
      await writeRestored(ctx, tx, row, scope, doc);
      changed += 1;
    }
    dropped.sort((a, b) => compareText(a.scope, b.scope));
    const skippedArchived = [...archivedKeys].sort(compareText);

    if (changed === 0) {
      return { seq: target.seq, changed: 0, dropped, skippedArchived };
    }

    // 6. In the same transaction as the writes: if this throws, every write above is rolled back too.
    await appendAuditLog(tx, {
      action: 'release.restore_to_draft',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'release',
      targetId: target.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: { seq: target.seq, changed },
      at,
    });
    return { seq: target.seq, changed, dropped, skippedArchived };
  }, { maxWait: RESTORE_MAX_WAIT_MS, timeout: attempt.timeout });
}

/**
 * Restores every non-archived token draft to release `releaseId` (S5 P12). `can()` runs before any read. An unknown
 * release is 404, whatever the checksum. A checksum mismatch, or a release changed since the client read the review, is
 * 409 stale. An integrity failure is recorded
 * after its transaction has rolled back, and the original error is rethrown so the route answers 500. A busy database
 * error reaches the HTTP layer, which answers 409 busy.
 */
export async function restoreReleaseToDrafts(ctx: ServiceCtx, input: RestoreInput): Promise<RestoreResult> {
  authorize(ctx);
  const size = await restoreWorkSize(ctx.db, input.releaseId);
  const timeout = Math.min(RESTORE_TIMEOUT_CAP_MS, RESTORE_TIMEOUT_FLOOR_MS + RESTORE_TIMEOUT_PER_ROW_MS * size);
  const observed = { seq: 0 };
  try {
    return await runRestoreAttempt(ctx, { input, timeout, observed });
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
