import { randomUUID } from 'node:crypto';

import { CONTRAST_PAIRS } from '@parker2808/cms-core/release';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../src/client/members-table.ts';
import { NoAssignmentPanel, TokensScreen } from '../../../src/client/tokens-table.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../src/server/auth/index.ts';
import { isWorkspaceOwner } from '../../../src/server/auth/policy.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import { noReleases } from '../../../src/server/projects/project-resource.ts';
import { listProjects } from '../../../src/server/projects/read-projects.ts';
import { StudioHandlerError } from '../../../src/server/projects/service-error.ts';
import {
  readTokenProjectMeta,
  readTokens,
  type TokenProjectMeta,
  type TokenReadView,
} from '../../../src/server/tokens/read-tokens.ts';
import { buildTokensScreenView, decideTokensRequest, parseTokenGroup } from '../../../src/server/tokens/tokens-screen.ts';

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
  const ctx = { db, actor: decision.actor, requestId: randomUUID(), clientIp: null, releases: noReleases };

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
  const model = buildTokensScreenView({
    view,
    group: parseTokenGroup(params.group),
    projects: projects.projects,
    projectsTruncated: projects.nextCursor !== null,
    pairs: CONTRAST_PAIRS,
    isOwner: isWorkspaceOwner(decision.actor),
    project,
  });
  return <TokensScreen view={model} />;
}
