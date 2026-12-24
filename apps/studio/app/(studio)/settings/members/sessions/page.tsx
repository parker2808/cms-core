import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../../../src/client/members-table.ts';
import { SessionsTable } from '../../../../../src/client/sessions-table.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../../../src/server/auth/index.ts';
import { listMySessions, MY_SESSION_LIMIT } from '../../../../../src/server/auth/member-queries.ts';
import { getSharedStudioDb } from '../../../../../src/server/db/studio-db-singleton.ts';

/**
 * My sessions (WF-2.3 sessions tab, S2g PR13). Read only: no revoke control and no request input (no
 * searchParams). Every authenticated member may list their own sessions, so there is no `can()` check. The
 * actor comes from the session only and the query filters to that actor. Without a usable session or actor
 * the page redirects with the same targets as the layout. The shell provides the main landmark.
 */
export default async function MySessionsPage() {
  const session = await getStudioSession();
  const actor = session === null ? null : actorFromSessionUser(session.user);
  if (actor === null) {
    const jar = await cookies();
    redirect(jar.has(sessionCookieName()) ? '/login?reason=expired' : '/login');
  }
  const db = getSharedStudioDb(readStudioAuthEnv().databaseUrl);
  const rows = await listMySessions({ db, actor });
  return <SessionsTable rows={rows} capped={rows.length >= MY_SESSION_LIMIT} />;
}
