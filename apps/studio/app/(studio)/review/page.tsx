import { randomUUID } from 'node:crypto';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../src/client/members-table.ts';
import { ReviewOwnerOnlyPanel } from '../../../src/client/review-view.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../src/server/auth/index.ts';
import { isWorkspaceOwner } from '../../../src/server/auth/policy.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import { readReleaseReviewRead } from '../../../src/server/releases/review.ts';
import { decideReviewPage, releaseIntegrityLogInput } from '../../../src/server/releases/review-page.ts';
import { buildReviewScreenView } from '../../../src/server/releases/review-screen.ts';
import { writeStructuredLog } from '../../../src/server/structured-log.ts';
import { ReviewRoute } from './review-route.tsx';

/**
 * Review and publish read page (S5 U1; WF-8.1 without its actions; S5 U1b adds the before and after sample).
 * Owner only. The gate and the redirect are decided by decideReviewPage (src/server/releases/review-page.ts),
 * because pages are not the boundary: anyone without release.publish gets the owner-only panel before any
 * review read. The review and the sample come from one read-only transaction (readReleaseReviewRead). The only
 * request input is the optional `scope` query value, which picks the sample's scope among the changed ones.
 * An integrity failure is logged by its stable code, with no values, and the error boundary (error.tsx) shows
 * the generic message. No loading.tsx: a streamed not-found would answer 200.
 */
type ReviewSearchParams = Record<string, string | string[] | undefined>;

export default async function ReviewPage({ searchParams }: { searchParams: Promise<ReviewSearchParams> }) {
  const session = await getStudioSession();
  const jar = await cookies();
  const actor = session === null ? null : actorFromSessionUser(session.user);
  const decision = decideReviewPage({
    actor,
    hasSession: session !== null,
    hasSessionCookie: jar.has(sessionCookieName()),
  });
  if (decision.kind === 'redirect') redirect(decision.to);
  if (decision.kind === 'owner-only') return <ReviewOwnerOnlyPanel />;

  const params = await searchParams;
  const requested = typeof params.scope === 'string' ? params.scope : undefined;
  const db = getSharedStudioDb(readStudioAuthEnv().databaseUrl);
  const requestId = randomUUID();
  try {
    const { review, sample } = await readReleaseReviewRead({ db, actor: decision.actor });
    // The page is owner-only (decideReviewPage), so the publish and revert controls are the owner's. The check is
    // repeated here so the view never offers them to anyone else.
    const view = buildReviewScreenView(review, { source: sample, requested }, { actions: isWorkspaceOwner(decision.actor) });
    return <ReviewRoute view={view} />;
  } catch (error) {
    const line = releaseIntegrityLogInput(error, { requestId, actorMemberId: decision.actor.memberId });
    if (line !== null) writeStructuredLog(line);
    throw error;
  }
}
