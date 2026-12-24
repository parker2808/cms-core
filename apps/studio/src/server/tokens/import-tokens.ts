import { createHash } from 'node:crypto';

import { canonicalStringify, type TokenSetDoc } from '@parker2808/cms-core/release';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { can } from '../auth/policy.ts';
import type { StudioTx } from '../db/studio-db-types.ts';
import type { ServiceCtx } from '../projects/create-project.ts';
import { resolveProjectResource } from '../projects/project-resource.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { type ImportCssResult, parseImportCss } from './import-css.ts';
import { SHARED_SCOPE, TOKEN_DRAFT_KEY, TOKEN_DRAFT_KIND } from './read-tokens.ts';
import type { TokenSaveTarget } from './save-tokens.ts';
import { sanitizeStoredDoc } from './token-doc.ts';

// Import service for the Part 4 token screen (S4 P11; design section 3, Import, and Revisions 1 and 2).
//
// The server parses the pasted CSS itself (import-css.ts, P10). The client's parse and counts are never
// trusted. Preview computes the merge and writes nothing: no transaction, no row, no audit.
// Apply merges the accepted names into the current document, writes it and writes `draft.import` in
// ONE transaction, so an audit failure rolls the write back. A stale revision writes nothing and audits
// nothing. Plain saves are not audited (design D7).
//
// Authorization, the project lock, the archived refusal and the revision compare-and-swap follow
// save-tokens.ts (P7). The helpers are mirrored here rather than exported from that file.
// Stored documents are sanitized (orphans dropped, as a save drops them) before the merge.

const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;
const MAX_LISTED = 100;

export type TokenImportTarget = TokenSaveTarget;

type ParsedCss = Extract<ImportCssResult, { ok: true }>;

/** The merge result. `doc` is what apply would write; preview never writes it. */
export type TokenImportPlan = {
  doc: TokenSetDoc;
  acceptedCount: number;
  ignoredCount: number;
  accepted: string[];
  ignored: string[];
};

export type TokenImportPreview = {
  /** `shared`, or the stored project key. */
  scope: string;
  /** Revision to send as expectedRevision when applying (0 with no row). */
  revision: number;
  acceptedCount: number;
  ignoredCount: number;
  accepted: string[];
  ignored: string[];
};

export type TokenImportPreviewResult = { ok: true; preview: TokenImportPreview } | { ok: false; reason: 'too_long' };

export type TokenImportApplyInput = { css: string; expectedRevision: number };

export type TokenImportApplyResult =
  | { ok: true; scope: string; revision: number; changed: boolean; acceptedCount: number; ignoredCount: number }
  | { ok: false; reason: 'too_long' };

function notFound(): StudioHandlerError {
  return new StudioHandlerError({ code: 'NOT_FOUND' });
}

function archived(): StudioHandlerError {
  return new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
}

function stale(): StudioHandlerError {
  return new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
}

function draftWhere(scope: string) {
  return { kind_scope_key: { kind: TOKEN_DRAFT_KIND, scope, key: TOKEN_DRAFT_KEY } };
}

function checksumOf(doc: TokenSetDoc): string {
  return createHash('sha256').update(canonicalStringify(doc)).digest('hex');
}

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && (error as { code: unknown }).code === 'P2002'
  );
}

/**
 * Permission per scope, before any token row, lock or parse. Same rules as save-tokens.ts: a project the
 * actor may not read, and a key that matches no project, both give NOT_FOUND after one project id read.
 */
async function authorize(ctx: ServiceCtx, target: TokenImportTarget): Promise<void> {
  if (target.scope === 'shared') {
    if (!can(ctx.actor, 'project.read', { scope: 'shared' })) throw notFound();
    if (!can(ctx.actor, 'draft.edit.shared', { scope: 'shared' })) {
      throw new StudioHandlerError({ code: 'FORBIDDEN' });
    }
    return;
  }
  const resource = await resolveProjectResource(ctx.db, target.key);
  if (!can(ctx.actor, 'project.read', resource)) throw notFound();
  if (!can(ctx.actor, 'draft.edit', resource)) throw new StudioHandlerError({ code: 'FORBIDDEN' });
}

/**
 * Merges parsed tokens into a sanitized current document (pure; the inputs are not mutated).
 * A pasted mode replaces the stored one; a mode the paste does not carry keeps its stored value.
 * A pasted dark value with no light value in the paste or the stored document is ignored.
 */
export function planTokenImport(current: TokenSetDoc, parsed: ParsedCss): TokenImportPlan {
  const values: TokenSetDoc['values'] = { ...current.values };
  const accepted: string[] = [];
  const ignored: string[] = [...parsed.ignored];
  let ignoredCount = parsed.ignoredCount;
  for (const token of parsed.tokens) {
    const stored = Object.hasOwn(current.values, token.name) ? current.values[token.name] : undefined;
    const light = token.light ?? stored?.light;
    if (light === undefined) {
      ignoredCount += 1;
      if (ignored.length < MAX_LISTED) ignored.push(token.name);
      continue;
    }
    const dark = token.dark ?? stored?.dark;
    values[token.name] = dark === undefined ? { light } : { light, dark };
    accepted.push(token.name);
  }
  return {
    doc: { schemaVersion: 1, values },
    acceptedCount: accepted.length,
    ignoredCount,
    accepted,
    ignored,
  };
}

/**
 * Preview of a paste for the shared layer or one project (S4 P11). Writes nothing and opens no
 * transaction. An archived project is refused (409), as apply would refuse it.
 */
export async function previewTokenImport(
  ctx: ServiceCtx,
  target: TokenImportTarget,
  css: string,
): Promise<TokenImportPreviewResult> {
  await authorize(ctx, target);
  const parsed = parseImportCss(css);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  let scope = SHARED_SCOPE;
  if (target.scope === 'project') {
    const project = await ctx.db.project.findUnique({
      where: { key: target.key },
      select: { key: true, status: true },
    });
    if (project === null) throw notFound();
    if (project.status === 'archived') throw archived();
    // The stored key is the draft scope, not the caller's casing.
    scope = project.key;
  }

  const row = await ctx.db.draft.findUnique({
    where: draftWhere(scope),
    select: { doc: true, revision: true },
  });
  const plan = planTokenImport(sanitizeStoredDoc(row?.doc).doc, parsed);
  return {
    ok: true,
    preview: {
      scope,
      revision: row?.revision ?? 0,
      acceptedCount: plan.acceptedCount,
      ignoredCount: plan.ignoredCount,
      accepted: plan.accepted,
      ignored: plan.ignored,
    },
  };
}

/**
 * Applies a paste (S4 P11). One transaction: lock the project (unknown = NOT_FOUND, archived = 409),
 * lock and read the draft row (current read), refuse a stale revision (409, no write, no audit), merge,
 * then write and audit `draft.import` with the server's counts. Nothing is written when no name is accepted or the merged
 * document equals the stored one. The audit row carries no values and no CSS.
 */
export async function applyTokenImport(
  ctx: ServiceCtx,
  target: TokenImportTarget,
  input: TokenImportApplyInput,
): Promise<TokenImportApplyResult> {
  await authorize(ctx, target);
  const parsed = parseImportCss(input.css);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  return ctx.db.$transaction(async (tx: StudioTx): Promise<TokenImportApplyResult> => {
    let scope = SHARED_SCOPE;
    let projectId: string | null = null;
    if (target.scope === 'project') {
      const locked = await tx.lockProject(target.key);
      if (locked === null) throw notFound();
      if (locked.project.status === 'archived') throw archived();
      scope = locked.project.key;
      projectId = locked.project.id;
    }

    // A current read (FOR UPDATE), not a snapshot read: see save-tokens.ts. The plan merges this document.
    const row = await tx.lockDraft({ kind: TOKEN_DRAFT_KIND, scope, key: TOKEN_DRAFT_KEY });
    const readRevision = row?.revision ?? 0;
    if (readRevision !== input.expectedRevision) throw stale();

    const plan = planTokenImport(sanitizeStoredDoc(row?.doc).doc, parsed);
    // Compared with the stored document as it is, so an orphan that the merge drops counts as a change.
    const storedCanonical = canonicalStringify(row?.doc ?? { schemaVersion: 1, values: {} });
    if (plan.acceptedCount === 0 || storedCanonical === canonicalStringify(plan.doc)) {
      return {
        ok: true,
        scope,
        revision: readRevision,
        changed: false,
        acceptedCount: plan.acceptedCount,
        ignoredCount: plan.ignoredCount,
      };
    }

    const checksum = checksumOf(plan.doc);
    let draftId: string;
    let revision: number;
    if (row === null) {
      try {
        const created = await tx.draft.create({
          data: {
            kind: TOKEN_DRAFT_KIND,
            scope,
            key: TOKEN_DRAFT_KEY,
            doc: plan.doc,
            checksum,
            revision: 1,
            updatedById: ctx.actor.memberId,
          },
          select: { id: true },
        });
        draftId = created.id;
        revision = 1;
      } catch (error) {
        if (isUniqueConflict(error)) throw stale();
        throw error;
      }
    } else {
      // Same write as save-tokens.ts: the guard is the draft row lock held since lockDraft; the
      // revision filter is a snapshot SELECT inside Prisma's updateMany, not a guard on its own.
      const updated = await tx.draft.updateMany({
        where: { id: row.id, revision: row.revision },
        data: { doc: plan.doc, checksum, revision: row.revision + 1, updatedById: ctx.actor.memberId },
      });
      if (updated.count !== 1) throw stale();
      draftId = row.id;
      revision = row.revision + 1;
    }

    // Same transaction as the write: if this throws, the write above is rolled back too (S4 P11).
    await appendAuditLog(tx, {
      action: 'draft.import',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'draft',
      targetId: draftId,
      projectId,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: { acceptedCount: plan.acceptedCount, ignoredCount: plan.ignoredCount },
      at: ctx.now?.(),
    });

    return {
      ok: true,
      scope,
      revision,
      changed: true,
      acceptedCount: plan.acceptedCount,
      ignoredCount: plan.ignoredCount,
    };
  }, TX_OPTIONS);
}
