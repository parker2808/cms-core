import {
  readPackageTokenDefaults,
  type ResolvedTokens,
  TOKEN_SCHEMA,
  type TokenSchema,
  type TokenSetDoc,
} from '@parker2808/cms-core/release';

import { can, isWorkspaceOwner } from '../auth/policy.ts';
import type { ServiceCtx } from '../projects/create-project.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { type ContrastByMode, contrastByMode, resolveStoredTokens } from './token-doc.ts';

// Read service for the Part 4 token screen (S4 P6; design section 3, Read).
// Reads only: no write, no audit, no transaction. Stored documents are sanitized in token-doc.ts
// before anything resolves them.
//
// Authorization: `can()` runs before any token row is read. An unknown project key and a key the
// actor may not read throw the same NOT_FOUND, after the same single project id read, so the two
// cannot be told apart (design Revision 1, item 1).

/** Draft.kind and Draft.key of a token document (S4 P3 schema). Rows are sparse. */
export const TOKEN_DRAFT_KIND = 'tokens';
export const TOKEN_DRAFT_KEY = 'default';
/** Draft.scope of the shared layer. `shared` is a reserved project key, so no project can collide with it. */
export const SHARED_SCOPE = 'shared';

export type TokenReadTarget = { scope: 'shared' } | { scope: 'project'; key: string };

export type TokenContrastEntry = ContrastByMode & {
  /** `shared`, or the key of the one project this entry is for. */
  scope: string;
};

export type TokenReadView = {
  /** `shared`, or the project key. */
  scope: string;
  schema: TokenSchema;
  packageDefaults: ResolvedTokens;
  /** Sanitized shared document; `{schemaVersion: 1, values: {}}` when there is no row. */
  shared: TokenSetDoc;
  /** Sanitized project override. Project view only. */
  override?: TokenSetDoc;
  resolved: ResolvedTokens;
  /** Revision of the document this view edits (the override in project view, shared in shared view). 0 with no row. */
  revision: number;
  /** Orphan and invalid names of the document this view edits. */
  orphans: string[];
  invalid: string[];
  /** Shared view: `shared` plus each active project the actor may read. Project view: that project only. */
  contrast: TokenContrastEntry[];
};

type DraftRead = { scope: string; doc: unknown; revision: number };

function notFound(): StudioHandlerError {
  return new StudioHandlerError({ code: 'NOT_FOUND' });
}

// One query for every scope the view needs. The scope list is built from the actor's visible
// projects, so a row the actor may not see is never loaded (not loaded then filtered).
async function readDrafts(ctx: ServiceCtx, scopes: string[]): Promise<Map<string, DraftRead>> {
  const rows = await ctx.db.draft.findMany({
    where: { kind: TOKEN_DRAFT_KIND, key: TOKEN_DRAFT_KEY, scope: { in: scopes } },
    select: { scope: true, doc: true, revision: true },
  });
  return new Map(
    rows.map((row): [string, DraftRead] => [row.scope, { scope: row.scope, doc: row.doc, revision: row.revision }]),
  );
}

async function readSharedView(ctx: ServiceCtx): Promise<TokenReadView> {
  if (!can(ctx.actor, 'project.read', { scope: 'shared' })) {
    throw notFound();
  }
  // Active projects only (archived ones leave the contrast list). A member gets assigned projects only.
  const projects = await ctx.db.project.findMany({
    where: isWorkspaceOwner(ctx.actor)
      ? { status: 'active' }
      : { status: 'active', id: { in: Object.keys(ctx.actor.projects) } },
    orderBy: { key: 'asc' },
    select: { key: true },
  });
  const rows = await readDrafts(ctx, [SHARED_SCOPE, ...projects.map((project) => project.key)]);
  const sharedRow = rows.get(SHARED_SCOPE);
  const shared = resolveStoredTokens(sharedRow?.doc, undefined);

  // Each project's contrast uses its own override over shared, so the shared view shows no more of
  // a project than its contrast result. Overrides are never returned here.
  const contrast: TokenContrastEntry[] = [{ scope: SHARED_SCOPE, ...contrastByMode(shared.resolved) }];
  for (const project of projects) {
    const stored = resolveStoredTokens(sharedRow?.doc, rows.get(project.key)?.doc);
    contrast.push({ scope: project.key, ...contrastByMode(stored.resolved) });
  }

  return {
    scope: SHARED_SCOPE,
    schema: TOKEN_SCHEMA,
    packageDefaults: readPackageTokenDefaults(TOKEN_SCHEMA),
    shared: shared.shared.doc,
    resolved: shared.resolved,
    revision: sharedRow?.revision ?? 0,
    orphans: shared.shared.orphans,
    invalid: shared.shared.invalid,
    contrast,
  };
}

async function readProjectView(ctx: ServiceCtx, key: string): Promise<TokenReadView> {
  const row = await ctx.db.project.findUnique({ where: { key }, select: { id: true, key: true } });
  if (row === null || !can(ctx.actor, 'project.read', { projectId: row.id, scope: 'project' })) {
    throw notFound();
  }
  // The stored key is the draft scope and the returned scope. The key column is case-insensitive,
  // so the caller's casing can match a project without being its key (S4 P7 follow-up, P8).
  const storedKey = row.key;
  const rows = await readDrafts(ctx, [SHARED_SCOPE, storedKey]);
  const overrideRow = rows.get(storedKey);
  const stored = resolveStoredTokens(rows.get(SHARED_SCOPE)?.doc, overrideRow?.doc);

  return {
    scope: storedKey,
    schema: TOKEN_SCHEMA,
    packageDefaults: readPackageTokenDefaults(TOKEN_SCHEMA),
    shared: stored.shared.doc,
    override: stored.project.doc,
    resolved: stored.resolved,
    revision: overrideRow?.revision ?? 0,
    orphans: stored.project.orphans,
    invalid: stored.project.invalid,
    contrast: [{ scope: storedKey, ...contrastByMode(stored.resolved) }],
  };
}

/**
 * Tokens for the shared view or one project (S4 P6). A project the actor may not read, and a key
 * that matches no project, both throw NOT_FOUND before any token row is read.
 */
export async function readTokens(ctx: ServiceCtx, target: TokenReadTarget): Promise<TokenReadView> {
  if (target.scope === 'shared') {
    return readSharedView(ctx);
  }
  return readProjectView(ctx, target.key);
}

/** What the project view needs beyond the token values (S4 P13b): name, archived state, and edit permission. */
/**
 * Names of the active projects among `keys` that the actor may read (S4 P17 review: the contrast card labels
 * projects beyond the first project page). Same visibility as the shared view's contrast list: an owner gets
 * every active project, a member only assigned ones. It reads project rows only, never token rows.
 */
export async function readContrastScopeNames(
  ctx: ServiceCtx,
  keys: readonly string[],
): Promise<{ key: string; name: string }[]> {
  if (keys.length === 0) return [];
  const rows = await ctx.db.project.findMany({
    where: isWorkspaceOwner(ctx.actor)
      ? { status: 'active', key: { in: [...keys] } }
      : { status: 'active', key: { in: [...keys] }, id: { in: Object.keys(ctx.actor.projects) } },
    select: { key: true, name: true },
  });
  return rows.map((row) => ({ key: row.key, name: row.name }));
}

export type TokenProjectMeta = { name: string; archived: boolean; canEdit: boolean };

/**
 * Name, archived state and edit permission of one project, for the project view (S4 P13b). Call it after
 * readTokens for the same key. It repeats the same gate (NOT_FOUND for an unknown or unassigned key) and
 * reads one project row, never a token row. The route does not return it, so the API response is unchanged.
 */
export async function readTokenProjectMeta(ctx: ServiceCtx, key: string): Promise<TokenProjectMeta> {
  const row = await ctx.db.project.findUnique({ where: { key }, select: { id: true, name: true, status: true } });
  if (row === null || !can(ctx.actor, 'project.read', { projectId: row.id, scope: 'project' })) {
    throw notFound();
  }
  return {
    name: row.name,
    archived: row.status === 'archived',
    canEdit: can(ctx.actor, 'draft.edit', { projectId: row.id, scope: 'project' }),
  };
}
