import { randomUUID } from 'node:crypto';

import { CONTRAST_PAIRS, fontStackValueSchema, TOKEN_SCHEMA } from '@parker2808/cms-core/release';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../src/client/members-table.ts';
import { editorTokensFrom, inheritedFromShared } from '../../../src/client/tokens-editor-model.ts';
import { ContrastCard, TokensPreview } from '../../../src/client/tokens-preview.ts';
import { NoAssignmentPanel, TokensScreen } from '../../../src/client/tokens-table.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../src/server/auth/index.ts';
import { isWorkspaceOwner } from '../../../src/server/auth/policy.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import { releasePort } from '../../../src/server/projects/project-resource.ts';
import { listProjects } from '../../../src/server/projects/read-projects.ts';
import { StudioHandlerError } from '../../../src/server/projects/service-error.ts';
import { buildPreviewView, previewScopeKeys } from '../../../src/server/tokens/preview-view.ts';
import {
  readContrastScopeNames,
  readTokenProjectMeta,
  readTokens,
  type TokenProjectMeta,
  type TokenReadView,
} from '../../../src/server/tokens/read-tokens.ts';
import { buildTokensScreenView, decideTokensRequest, parseTokenGroup } from '../../../src/server/tokens/tokens-screen.ts';
import { TokensEditorRoute } from './editor-route.tsx';

/**
 * Theme tokens read page (S4 P13a; WF-4.1 and WF-4.2). Read only: it reads the scope and group from the
 * query string, and no other request input. decideTokensRequest settles the redirect, the no-assignment
 * panel and the 404s before any token row is read. readTokens checks visibility again (can() before any
 * token row). Any scope the actor may not see, an unknown key, and any malformed or repeated scope, calls
 * notFound. Because tokens/loading.tsx streams this page, the response has already started with HTTP 200,
 * so the not-found UI is sent with 200 and noindex, not a 404 status. The API routes return a real 404 for an
 * unknown or unseen scope, and 422 for a malformed one (refused before authorization).
 * For a project, readTokenProjectMeta (P13b) reads the name, archived state and edit permission after
 * readTokens has passed the same gate.
 * Documented in docs/plans/studio-v2/04-theme-tokens.md (S4 P14).
 */
type TokensSearchParams = Record<string, string | string[] | undefined>;

export default async function TokensPage({ searchParams }: { searchParams: Promise<TokensSearchParams> }) {
  const session = await getStudioSession();
  const actor = session === null ? null : actorFromSessionUser(session.user);
  const jar = await cookies();
  const params = await searchParams;
  const decision = decideTokensRequest({
    actor,
    hasSessionCookie: jar.has(sessionCookieName()),
    scope: params.scope,
  });
  if (decision.kind === 'redirect') redirect(decision.to);
  if (decision.kind === 'not-found') notFound();
  if (decision.kind === 'no-assignment') return <NoAssignmentPanel />;

  const db = getSharedStudioDb(readStudioAuthEnv().databaseUrl);
  const ctx = { db, actor: decision.actor, requestId: randomUUID(), clientIp: null, releases: releasePort };

  let view: TokenReadView;
  let project: TokenProjectMeta | null = null;
  try {
    view = await readTokens(ctx, decision.target);
    if (decision.target.scope === 'project') project = await readTokenProjectMeta(ctx, view.scope);
  } catch (error) {
    if (error instanceof StudioHandlerError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }

  const projects = await listProjects(ctx, { status: 'active' });
  const group = parseTokenGroup(params.group);
  const model = buildTokensScreenView({
    view,
    group,
    projects: projects.projects,
    projectsTruncated: projects.nextCursor !== null,
    pairs: CONTRAST_PAIRS,
    isOwner: isWorkspaceOwner(decision.actor),
    project,
  });
  // P16a: the editor edits the layer this view reads (shared, or the one project's override). It renders
  // no control when the screen reports a lock (viewer, editor on shared, archived). PUT replaces the whole
  // document, so the editor holds every token, and the group only selects which rows show.
  const layer = view.scope === 'shared' ? view.shared : (view.override ?? { schemaVersion: 1, values: {} });
  const groupNames = Object.keys(TOKEN_SCHEMA).filter((name) => TOKEN_SCHEMA[name]?.group === group);
  // P16b: Override starts from the shared document alone and the package defaults (what shared sets, else the package).
  // Shared view: none.
  const inherited = view.scope === 'shared' ? null : inheritedFromShared(view.shared.values, view.packageDefaults);
  // P17: the preview and the contrast card come from the view already read. The shared card needs names only
  // for the project keys it shows (at most 50), read through the same visibility as the shared view. A project
  // view labels its one block with the name already read. A saved edit refreshes this page (editor-route.tsx).
  const names =
    view.scope === 'shared'
      ? await readContrastScopeNames(ctx, previewScopeKeys(view))
      : project === null
        ? []
        : [{ key: view.scope, name: project.name }];
  const preview = buildPreviewView({ view, pairs: CONTRAST_PAIRS, names });
  return (
    <>
      <TokensScreen view={model} />
      <TokensPreview
        key={`preview:${view.scope}`}
        css={preview.css}
        scopeClass={preview.scopeClass}
        revision={preview.revision}
        colorNames={preview.colorNames}
      />
      <ContrastCard key={`contrast:${view.scope}`} card={preview.contrast} />
      <TokensEditorRoute
        key={view.scope}
        scope={view.scope}
        layerLabel={view.scope === 'shared' ? 'shared values' : `override for ${project?.name ?? view.scope}`}
        groupLabel={group}
        revision={view.revision}
        tokens={editorTokensFrom(TOKEN_SCHEMA, layer.values)}
        groupNames={groupNames}
        fonts={fontStackValueSchema.options}
        orphans={view.orphans}
        invalid={view.invalid}
        inherited={inherited}
        locked={model.lock}
      />
    </>
  );
}
