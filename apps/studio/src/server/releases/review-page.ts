import { type Actor, type AuthenticatedActor, can } from '../auth/policy.ts';
import type { StructuredLogInput } from '../structured-log.ts';
import { releaseIntegrityLogCode } from './review.ts';

// S5 U1: the decisions the Review and publish page makes before it reads anything, and the log line for
// an integrity failure. Pure: no next/*, no DB, no React, so the page file stays thin and these rules are
// tested directly (the same split as decideTokensRequest for /tokens).

export const REVIEW_ROUTE = '/review';

export type ReviewPageDecision =
  | { kind: 'redirect'; to: '/login' | '/login?reason=expired' }
  | { kind: 'owner-only' }
  | { kind: 'review'; actor: AuthenticatedActor };

/**
 * No session: a redirect to /login, with reason=expired when a session cookie exists. A session whose actor
 * is missing, or that lacks release.publish: the owner-only panel, with no review read. Only the owner gets
 * `review`. The page passes the actor from the session only; it reads no request input.
 */
export function decideReviewPage(input: { actor: Actor; hasSession: boolean; hasSessionCookie: boolean }): ReviewPageDecision {
  if (!input.hasSession) {
    return { kind: 'redirect', to: input.hasSessionCookie ? '/login?reason=expired' : '/login' };
  }
  if (input.actor === null || !can(input.actor, 'release.publish')) {
    return { kind: 'owner-only' };
  }
  return { kind: 'review', actor: input.actor };
}

/**
 * The structured log line for an integrity failure of the review, or null for any other error. It carries
 * only the stable code (without its RELEASE_ prefix), the request id, the route and the member id: no values,
 * no message. The same event name as the API route (`studio.release.integrity`).
 */
export function releaseIntegrityLogInput(
  error: unknown,
  ctx: { requestId: string; actorMemberId: string },
): StructuredLogInput | null {
  const code = releaseIntegrityLogCode(error);
  if (code === null) return null;
  return {
    level: 'error',
    event: 'studio.release.integrity',
    requestId: ctx.requestId,
    route: REVIEW_ROUTE,
    actor: ctx.actorMemberId,
    status: 500,
    code,
  };
}
