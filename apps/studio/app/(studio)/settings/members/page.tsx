import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { actorFromSessionUser, MembersTable, OwnerOnlyPanel } from '../../../../src/client/members-table.ts';
import { PermissionMatrixSection, toMatrixView } from '../../../../src/client/permission-matrix.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../../src/server/auth/index.ts';
import { listMembers } from '../../../../src/server/auth/member-queries.ts';
import { buildPermissionMatrix, can } from '../../../../src/server/auth/policy.ts';
import { getSharedStudioDb } from '../../../../src/server/db/studio-db-singleton.ts';
import { MemberStatusAction } from './member-status-action.tsx';

/**
 * Members read page (WF-2.3, PR7). The page reads no request input (no searchParams, no returnTo). It
 * only checks whether the session cookie exists, to choose between two fixed redirect targets. The actor
 * comes from the session only. Layouts and pages render independently, and client navigation can skip
 * the layout, so this page keeps its own check. Without members.manage the owner-only panel renders and
 * no member query runs.
 */
export default async function MembersPage() {
  const session = await getStudioSession();
  if (session === null) {
    const jar = await cookies();
    redirect(jar.has(sessionCookieName()) ? '/login?reason=expired' : '/login');
  }
  const actor = actorFromSessionUser(session.user);
  if (actor === null || !can(actor, 'members.manage')) {
    return <OwnerOnlyPanel />;
  }
  const db = getSharedStudioDb(readStudioAuthEnv().databaseUrl);
  const page = await listMembers({ db, actor });
  const matrix = toMatrixView(buildPermissionMatrix());
  return (
    <>
      <MembersTable
        page={page}
        actorMemberId={actor.memberId}
        renderActions={(member, isYou) => (
          <MemberStatusAction memberId={member.id} login={member.login} status={member.status} isYou={isYou} />
        )}
      />
      <PermissionMatrixSection rows={matrix} />
    </>
  );
}
