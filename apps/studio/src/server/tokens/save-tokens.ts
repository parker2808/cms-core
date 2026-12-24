import { createHash } from 'node:crypto';

import { canonicalStringify, type TokenSetDoc } from '@parker2808/cms-core/release';

import { can } from '../auth/policy.ts';
import type { StudioTx } from '../db/studio-db-types.ts';
import type { ServiceCtx } from '../projects/create-project.ts';
import { resolveProjectResource } from '../projects/project-resource.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { SHARED_SCOPE, TOKEN_DRAFT_KEY, TOKEN_DRAFT_KIND } from './read-tokens.ts';

// Save service for the Part 4 token screen (S4 P7; design section 3, Save).
// The route must pass the body through parseTokenSaveBody first (token-doc.ts). This service trusts
// that typed doc and replaces the whole stored document, so orphans and invalid stored names are dropped.
//
// Order: permission per scope (after resolving only the project id), then one transaction. For a
// project the project row is locked first; archived is refused; the draft row is locked and read
// (a current read, not a snapshot read); the read revision is compared with expectedRevision before
// any "no change" return; the write is a compare-and-swap on {id, revision}.
// Plain saves are not audited (design D7); only draft.import is (S4 P10/P11).

const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

export type TokenSaveTarget = { scope: 'shared' } | { scope: 'project'; key: string };

export type TokenSaveInput = { expectedRevision: number; doc: TokenSetDoc };

/** `changed` is false when the stored document already equals the saved one: nothing was written. */
export type TokenSaveResult = { scope: string; revision: number; changed: boolean };

type StoredRow = { id: string; doc: unknown; revision: number };

function emptyDoc(): TokenSetDoc {
  return { schemaVersion: 1, values: {} };
}

function checksumOf(doc: TokenSetDoc): string {
  return createHash('sha256').update(canonicalStringify(doc)).digest('hex');
}

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && (error as { code: unknown }).code === 'P2002'
  );
}

function stale(): StudioHandlerError {
  return new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
}

/**
 * Permission per scope, before any token row or lock. Returns the project id for the project scope
 * (the only read before `can()`). A project the actor may not read, and a key that matches no project,
 * both give the same NOT_FOUND. A viewer of an assigned project gets FORBIDDEN.
 */
async function authorize(ctx: ServiceCtx, target: TokenSaveTarget): Promise<void> {
  if (target.scope === 'shared') {
    if (!can(ctx.actor, 'project.read', { scope: 'shared' })) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    if (!can(ctx.actor, 'draft.edit.shared', { scope: 'shared' })) {
      throw new StudioHandlerError({ code: 'FORBIDDEN' });
    }
    return;
  }
  const resource = await resolveProjectResource(ctx.db, target.key);
  if (!can(ctx.actor, 'project.read', resource)) {
    throw new StudioHandlerError({ code: 'NOT_FOUND' });
  }
  if (!can(ctx.actor, 'draft.edit', resource)) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
}

/**
 * Saves the whole token document for the shared layer or one project (S4 P7). One transaction:
 * - project scope: lock the project row (unknown key = NOT_FOUND, archived = 409 project_archived),
 *   and use the stored key as the draft scope, not the caller's casing;
 * - lock the draft row with a current read, FOR UPDATE (none = revision 0 and an empty document);
 * - a read revision different from expectedRevision is 409 stale, even when the content is unchanged;
 * - an unchanged stored document writes nothing;
 * - otherwise create (revision 1; a unique violation is 409 stale) or a compare-and-swap update on
 *   {id, revision} (zero rows updated is 409 stale).
 */
export async function saveTokens(
  ctx: ServiceCtx,
  target: TokenSaveTarget,
  input: TokenSaveInput,
): Promise<TokenSaveResult> {
  await authorize(ctx, target);
  const nextDoc = input.doc;
  const nextCanonical = canonicalStringify(nextDoc);

  return ctx.db.$transaction(async (tx: StudioTx): Promise<TokenSaveResult> => {
    let scope = SHARED_SCOPE;
    if (target.scope === 'project') {
      const locked = await tx.lockProject(target.key);
      if (locked === null) {
        throw new StudioHandlerError({ code: 'NOT_FOUND' });
      }
      if (locked.project.status === 'archived') {
        throw new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
      }
      // The stored key is the scope. The lookup may match a different casing of the caller's key.
      scope = locked.project.key;
    }

    // A current read, not tx.draft.findUnique: on TiDB a plain read sees the transaction-start snapshot,
    // so a save that began before the lock holder committed would compare against the old revision.
    const row: StoredRow | null = await tx.lockDraft({ kind: TOKEN_DRAFT_KIND, scope, key: TOKEN_DRAFT_KEY });
    const readRevision = row?.revision ?? 0;
    if (readRevision !== input.expectedRevision) {
      throw stale();
    }

    // Compared with the stored document as it is, so an orphan or invalid stored name counts as a change.
    const storedCanonical = canonicalStringify(row?.doc ?? emptyDoc());
    if (storedCanonical === nextCanonical) {
      return { scope, revision: readRevision, changed: false };
    }

    const checksum = checksumOf(nextDoc);
    if (row === null) {
      try {
        await tx.draft.create({
          data: {
            kind: TOKEN_DRAFT_KIND,
            scope,
            key: TOKEN_DRAFT_KEY,
            doc: nextDoc,
            checksum,
            revision: 1,
            updatedById: ctx.actor.memberId,
          },
        });
      } catch (error) {
        if (isUniqueConflict(error)) throw stale();
        throw error;
      }
      return { scope, revision: 1, changed: true };
    }

    // Prisma 7 runs this as a SELECT of ids on {id, revision} and then UPDATE ... WHERE id IN (ids): the
    // UPDATE has no revision predicate. The guard is the draft row lock held since lockDraft above, which
    // every writer of this row takes first (save and import apply). The count check is a backstop only.
    const updated = await tx.draft.updateMany({
      where: { id: row.id, revision: row.revision },
      data: {
        doc: nextDoc,
        checksum,
        revision: row.revision + 1,
        updatedById: ctx.actor.memberId,
      },
    });
    if (updated.count !== 1) {
      throw stale();
    }
    return { scope, revision: row.revision + 1, changed: true };
  }, TX_OPTIONS);
}
