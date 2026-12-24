import { randomUUID } from 'node:crypto';

import { CONTRAST_PAIRS } from '@parker2808/cms-core/release';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../src/client/members-table.ts';
import { NoAssignmentPanel, TokensScreen } from '../../../src/client/tokens-table.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../src/server/auth/index.ts';
import { can } from '../../../src/server/auth/policy.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import { noReleases } from '../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../src/server/projects/project-validation.ts';
import { listProjects } from '../../../src/server/projects/read-projects.ts';
import { StudioHandlerError } from '../../../src/server/projects/service-error.ts';
import { readTokens, type TokenReadTarget, type TokenReadView } from '../../../src/server/tokens/read-tokens.ts';
import { buildTokensScreenView, parseTokenGroup } from '../../../src/server/tokens/tokens-screen.ts';

/**
 * Theme tokens read page (S4 P13a; WF-4.1 and WF-4.2). Read only: it reads the scope and group from the
 * query string, and no other request input. Authorization is in readTokens (can() before any token row is
 * read). A member with no assignment at /tokens with no scope gets the no-assignment panel and no data.
 * Any scope the actor may not see, and any malformed scope, is a 404 (notFound), the same as an unknown key.
 */
type TokensSearchParams = Record<string, string | string[] | undefined>;

export default async function TokensPage({ searchParams }: { searchParams: Promise<TokensSearchParams> }) {
  const session = await getStudioSession();
  const actor = session === null ? null : actorFromSessionUser(session.user);
  if (actor === null) {
    const jar = await cookies();
    redirect(jar.has(sessionCookieName()) ? '/login?reason=expired' : '/login');
  }

  const params = await searchParams;
  const rawScope = params.scope;
  if (rawScope !== undefined && typeof rawScope !== 'string') notFound();

  let target: TokenReadTarget;
  if (rawScope === undefined) {
    if (!can(actor, 'project.read', { scope: 'shared' })) {
      return <NoAssignmentPanel />;
    }
    target = { scope: 'shared' };
  } else if (rawScope === 'shared') {
    target = { scope: 'shared' };
  } else {
    const key = projectKeySchema.safeParse(rawScope);
    if (!key.success) notFound();
    target = { scope: 'project', key: key.data };
  }

  const db = getSharedStudioDb(readStudioAuthEnv().databaseUrl);
  const ctx = { db, actor, requestId: randomUUID(), clientIp: null, releases: noReleases };

  let view: TokenReadView;
  try {
    view = await readTokens(ctx, target);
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
  });
  return <TokensScreen view={model} />;
}
