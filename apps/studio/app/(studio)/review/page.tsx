import { randomUUID } from 'node:crypto';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../src/client/members-table.ts';
import { ReviewOwnerOnlyPanel, ReviewScreen } from '../../../src/client/review-view.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../src/server/auth/index.ts';
import { can } from '../../../src/server/auth/policy.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import { readReleaseReview, releaseIntegrityLogCode } from '../../../src/server/releases/review.ts';
import { buildReviewScreenView } from '../../../src/server/releases/review-screen.ts';
import { writeStructuredLog } from '../../../src/server/structured-log.ts';

/**
 * Review and publish read page (S5 U1; WF-8.1 without its actions). Owner only: the session is checked
 * here, because pages are not the boundary. Anyone without release.publish gets the owner-only panel before any
 * review read. The review is one read-only
 * transaction (readReleaseReview). An integrity failure is logged by its stable code, with no values, and
 * the error boundary (error.tsx) shows the generic message. No loading.tsx: a streamed not-found would answer 200.
 */
export default async function ReviewPage() {
  const session = await getStudioSession();
  if (session === null) {
    const jar = await cookies();
    redirect(jar.has(sessionCookieName()) ? '/login?reason=expired' : '/login');
  }
  const actor = actorFromSessionUser(session.user);
  if (actor === null || !can(actor, 'release.publish')) {
    return <ReviewOwnerOnlyPanel />;
  }
  const db = getSharedStudioDb(readStudioAuthEnv().databaseUrl);
  let review: Awaited<ReturnType<typeof readReleaseReview>>;
  try {
    review = await readReleaseReview({ db, actor });
  } catch (error) {
    const code = releaseIntegrityLogCode(error);
    if (code !== null) {
      writeStructuredLog({
        level: 'error',
        event: 'studio.release.integrity',
        requestId: randomUUID(),
        route: '/review',
        actor: actor.memberId,
        status: 500,
        code,
      });
    }
    throw error;
  }
  return <ReviewScreen view={buildReviewScreenView(review)} />;
}
