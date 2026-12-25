import { randomUUID } from 'node:crypto';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../src/client/members-table.ts';
import { ReleasesScreen } from '../../../src/client/releases-view.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../src/server/auth/index.ts';
import { isWorkspaceOwner } from '../../../src/server/auth/policy.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import { StudioHandlerError } from '../../../src/server/projects/service-error.ts';
import {
  diffReleases,
  getRelease,
  listReleases,
  type ReleaseReadCtx,
} from '../../../src/server/releases/read-releases.ts';
import {
  decideReleasesPage,
  parseReleasesQuery,
  RELEASES_ROUTE,
  releasesIntegrityLogInput,
} from '../../../src/server/releases/releases-page.ts';
import {
  buildReleaseCompareView,
  buildReleaseDetailView,
  buildReleasesListView,
  buildReleasesMessageView,
  optionsOf,
} from '../../../src/server/releases/releases-screen.ts';
import { writeStructuredLog } from '../../../src/server/structured-log.ts';

/**
 * Release history page (S5 U3; WF-8.2 read and compare). The query picks the view: the list (`?cursor=`, 20 per
 * page), one release (`?release=`) or a comparison (`?release=&compare=`). Every read runs in the service, which
 * applies the visibility rules (P8-R24); this page only decides the gate and maps the answer to a view.
 *
 * A missing release, or a malformed id, is an in-page not-found state, not notFound(): the page is one route for
 * every view, and the answer carries no internal detail. An unassigned member gets the not-available state with no
 * read. An integrity failure is logged by its stable code (no values) and the error boundary (error.tsx) shows the
 * generic message. No loading.tsx on this page.
 */
type ReleasesSearchParams = Record<string, string | string[] | undefined>;

export default async function ReleasesPage({ searchParams }: { searchParams: Promise<ReleasesSearchParams> }) {
  const session = await getStudioSession();
  const jar = await cookies();
  const actor = session === null ? null : actorFromSessionUser(session.user);
  const decision = decideReleasesPage({
    actor,
    hasSession: session !== null,
    hasSessionCookie: jar.has(sessionCookieName()),
  });
  if (decision.kind === 'redirect') redirect(decision.to);
  if (decision.kind === 'not-available') return <ReleasesScreen view={buildReleasesMessageView('not-available')} />;

  const query = parseReleasesQuery(await searchParams);
  if (query.mode === 'invalid') return <ReleasesScreen view={buildReleasesMessageView('not-found')} />;

  const owner = isWorkspaceOwner(decision.actor);
  const requestId = randomUUID();
  const ctx: ReleaseReadCtx = {
    db: getSharedStudioDb(readStudioAuthEnv().databaseUrl),
    actor: decision.actor,
    requestId,
    clientIp: null,
    route: RELEASES_ROUTE,
  };
  try {
    if (query.mode === 'list') {
      const page = await listReleases(ctx, { cursor: query.cursor });
      return <ReleasesScreen view={buildReleasesListView(page, { owner, cursor: query.cursor })} />;
    }
    // The detail and the comparison offer the first page of releases as compare choices.
    const first = await listReleases(ctx, { cursor: null });
    const options = optionsOf(first.releases);
    if (query.mode === 'detail') {
      const detail = await getRelease(ctx, query.release);
      return <ReleasesScreen view={buildReleaseDetailView(detail, { owner, options })} />;
    }
    const diff = await diffReleases(ctx, query.release, query.compare);
    return <ReleasesScreen view={buildReleaseCompareView(diff, { owner, options })} />;
  } catch (error) {
    if (error instanceof StudioHandlerError && error.code === 'NOT_FOUND') {
      return <ReleasesScreen view={buildReleasesMessageView('not-found')} />;
    }
    const line = releasesIntegrityLogInput(error, { requestId, actorMemberId: decision.actor.memberId });
    if (line !== null) writeStructuredLog(line);
    throw error;
  }
}
