import { renderTokenCss, type ResolvedTokens, TOKEN_SCHEMA } from '@parker2808/cms-core/release';

import type { PreviewViewData } from '../../client/preview-parent.ts';
import { can } from '../auth/policy.ts';
import type { ServiceCtx } from '../projects/create-project.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { PREVIEW_SCOPE_CLASS, scopeTokenCss } from '../tokens/preview-view.ts';
import { readTokens, SHARED_SCOPE, TOKEN_DRAFT_KEY, TOKEN_DRAFT_KIND } from '../tokens/read-tokens.ts';
import { resolveStoredTokens } from '../tokens/token-doc.ts';
import { getRelease, listReleases, type ReleaseReadCtx } from './read-releases.ts';

// S5 V2 (WF-8.3): the data for /preview-view. Pure computation is kept here with the reads, in the order the
// authorization requires:
//
// - Project view (draft and release): the project row is read, then can(project.read) on that project, and only
//   then any token or release row. An unknown key and a key the actor may not read are the same NOT_FOUND.
// - Shared-only view: the project must exist (unknown is NOT_FOUND), then readTokens for the shared document, which
//   checks can(project.read) on shared (an unassigned member gets NOT_FOUND). Only shared items are used.
// - Release data is read through read-releases.ts, so it has the same visibility rules as the history: a viewer
//   gets the shared items and the items of their assigned projects, nothing else (P8-R24). Draft data is read through
//   read-tokens.ts, which applies the same gate as the tokens page.
//
// The CSS is built here, once, with the unchanged renderer and the S4 scoping (the same as the tokens preview), and
// the page sends only that CSS and the mode to the frame. A renderer failure gives css null, never a partial sample.

export const PREVIEW_VIEW_ROUTE = '/preview-view';

function notFound(): StudioHandlerError {
  return new StudioHandlerError({ code: 'NOT_FOUND' });
}

/** The scoped CSS for one resolved token set, or null when it cannot be rendered and scoped (fail closed). */
function cssOf(resolved: ResolvedTokens): string | null {
  try {
    return scopeTokenCss(renderTokenCss(resolved, TOKEN_SCHEMA), PREVIEW_SCOPE_CLASS);
  } catch {
    return null;
  }
}

type ReleaseItemDoc = { kind: string; scope: string; key: string; doc: unknown };

function docOf(items: readonly ReleaseItemDoc[], scope: string): unknown {
  return items.find((item) => item.kind === TOKEN_DRAFT_KIND && item.key === TOKEN_DRAFT_KEY && item.scope === scope)?.doc;
}

/**
 * The CSS of the latest release for one view. `projectKey` null is the shared-only view: the shared document alone.
 * A release with no token items resolves to the package values (the same as a release that stores empty documents).
 */
function releaseCss(items: readonly ReleaseItemDoc[], projectKey: string | null): string | null {
  const shared = docOf(items, SHARED_SCOPE);
  const override = projectKey === null ? undefined : docOf(items, projectKey);
  return cssOf(resolveStoredTokens(shared, override).resolved);
}

/** The latest release's items, read through the history service (visibility applied there), or null with no release. */
async function latestRelease(
  ctx: ServiceCtx,
): Promise<{ seq: number; items: ReleaseItemDoc[] } | null> {
  const readCtx: ReleaseReadCtx = {
    db: ctx.db,
    actor: ctx.actor,
    requestId: ctx.requestId,
    clientIp: ctx.clientIp,
    route: PREVIEW_VIEW_ROUTE,
  };
  const page = await listReleases(readCtx, { cursor: null });
  const newest = page.releases[0];
  if (newest === undefined) return null;
  const detail = await getRelease(readCtx, newest.id);
  return { seq: detail.seq, items: detail.items };
}

/**
 * The preview data for one project (or, with `sharedOnly`, the shared values for it). Throws NOT_FOUND for an
 * unknown project, for a project the actor may not read, and (shared-only) for an actor who may not read shared.
 */
export async function readPreviewView(
  ctx: ServiceCtx,
  input: { key: string; sharedOnly: boolean },
): Promise<PreviewViewData> {
  const row = await ctx.db.project.findUnique({ where: { key: input.key }, select: { id: true, key: true, name: true } });
  if (row === null) throw notFound();

  if (input.sharedOnly) {
    const shared = await readTokens(ctx, { scope: 'shared' });
    const release = await latestRelease(ctx);
    return {
      projectKey: row.key,
      projectName: row.name,
      sharedOnly: true,
      draftRevision: shared.revision,
      draftCss: cssOf(shared.resolved),
      release: release === null ? null : { seq: release.seq, css: releaseCss(release.items, null) },
    };
  }

  if (!can(ctx.actor, 'project.read', { projectId: row.id, scope: 'project' })) throw notFound();
  const view = await readTokens(ctx, { scope: 'project', key: row.key });
  const release = await latestRelease(ctx);
  return {
    projectKey: row.key,
    projectName: row.name,
    sharedOnly: false,
    draftRevision: view.revision,
    draftCss: cssOf(view.resolved),
    release: release === null ? null : { seq: release.seq, css: releaseCss(release.items, row.key) },
  };
}
