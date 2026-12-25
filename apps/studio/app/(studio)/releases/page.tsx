import { randomUUID } from 'node:crypto';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../src/client/members-table.ts';
import { ReleasesScreen } from '../../../src/client/releases-view.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../src/server/auth/index.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import {
  diffReleases,
  getRelease,
  listReleases,
  type ReleaseListPage,
  type ReleaseReadCtx,
} from '../../../src/server/releases/read-releases.ts';
import {
  decideReleasesPage,
  isMissingReleaseError,
  parseReleasesQuery,
  RELEASES_ROUTE,
  releasesViewerIsOwner,
} from '../../../src/server/releases/releases-page.ts';
import {
  buildReleaseCompareView,
  buildReleaseDetailView,
  buildReleasesListView,
  buildReleasesMessageView,
} from '../../../src/server/releases/releases-screen.ts';

/**
 * Release history page (S5 U3; WF-8.2 read and compare). The query picks the view: the list (`?cursor=`, 20 per
 * page), one release (`?release=`), or a comparison (`?release=&compare=`). Every read runs in the service, which
 * applies the visibility rules (P8-R24); this page decides the gate and maps each answer to a view.
 *
 * A missing release, or a malformed id, is an in-page not-found state, not notFound(): the page has no loading.tsx
 * and one route for every view. An unassigned member gets the not-available state with no read. The compare choices
 * are read apart from the release: when that read fails, the release still shows, without the compare form, and the
 * page says why. An integrity failure is logged and recorded by the service (read-releases.ts) before it reaches here;
 * the page only rethrows, so error.tsx shows the generic message.
 */
type ReleasesSearchParams = Record<string, string | string[] | undefined>;

/** The newest page of releases for the compare choices. Null when it cannot be read: the page still shows. */
async function readChoices(ctx: ReleaseReadCtx): Promise<ReleaseListPage | null> {
  try {
    return await listReleases(ctx, { cursor: null });
  } catch {
    return null;
  }
}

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

  const owner = releasesViewerIsOwner(decision.actor);
  const ctx: ReleaseReadCtx = {
    db: getSharedStudioDb(readStudioAuthEnv().databaseUrl),
    actor: decision.actor,
    requestId: randomUUID(),
    clientIp: null,
    route: RELEASES_ROUTE,
  };
  try {
    if (query.mode === 'list') {
      const page = await listReleases(ctx, { cursor: query.cursor });
      return <ReleasesScreen view={buildReleasesListView(page, { owner, cursor: query.cursor })} />;
    }
    const choices = await readChoices(ctx);
    if (query.mode === 'detail') {
      const detail = await getRelease(ctx, query.release);
      return (
        <ReleasesScreen
          view={buildReleaseDetailView(detail, { owner, choices, compareEmpty: query.compareEmpty })}
        />
      );
    }
    const diff = await diffReleases(ctx, query.release, query.compare);
    return <ReleasesScreen view={buildReleaseCompareView(diff, { owner, choices })} />;
  } catch (error) {
    if (isMissingReleaseError(error)) return <ReleasesScreen view={buildReleasesMessageView('not-found')} />;
    throw error;
  }
}
