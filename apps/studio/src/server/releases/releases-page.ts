import { type Actor, type AuthenticatedActor, can } from '../auth/policy.ts';
import type { StructuredLogInput } from '../structured-log.ts';
import { releaseIntegrityLogCode } from './review.ts';

// S5 U3: the decisions the Release history page makes before it reads anything, its query parsing and the log
// line for an integrity failure. Pure: no next/*, no DB, no React, so the page file stays thin (the same split
// as review-page.ts for /review).

export const RELEASES_ROUTE = '/releases';

export const RELEASES_CURSOR_RE = /^[1-9][0-9]{0,8}$/;
export const RELEASE_ID_PARAM_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type ReleasesPageDecision =
  | { kind: 'redirect'; to: '/login' | '/login?reason=expired' }
  | { kind: 'not-available' }
  | { kind: 'releases'; actor: AuthenticatedActor };

/**
 * No session: a redirect to /login, with reason=expired when a session cookie exists. A session whose actor is
 * missing, or who cannot read the shared layer (an unassigned member), gets the not-available state with no
 * release read. Owners and assigned members get the history, filtered by the service.
 */
export function decideReleasesPage(input: {
  actor: Actor;
  hasSession: boolean;
  hasSessionCookie: boolean;
}): ReleasesPageDecision {
  if (!input.hasSession) {
    return { kind: 'redirect', to: input.hasSessionCookie ? '/login?reason=expired' : '/login' };
  }
  if (input.actor === null || !can(input.actor, 'project.read', { scope: 'shared' })) {
    return { kind: 'not-available' };
  }
  return { kind: 'releases', actor: input.actor };
}

export type ReleasesQuery =
  | { mode: 'list'; cursor: number | null }
  | { mode: 'detail'; release: string }
  | { mode: 'compare'; release: string; compare: string }
  | { mode: 'invalid' };

type RawParams = Record<string, string | string[] | undefined>;

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * The query picks one view. `release` alone is the detail of that release; `release` with `compare` is the
 * comparison from the first to the second. A malformed id is `invalid` (shown as not found, with no read). A
 * malformed or missing cursor falls back to the first page. Unknown keys are ignored.
 */
export function parseReleasesQuery(params: RawParams): ReleasesQuery {
  const release = single(params.release);
  const compare = single(params.compare);
  if (release !== undefined) {
    if (!RELEASE_ID_PARAM_RE.test(release)) return { mode: 'invalid' };
    if (compare !== undefined) {
      if (!RELEASE_ID_PARAM_RE.test(compare)) return { mode: 'invalid' };
      return { mode: 'compare', release, compare };
    }
    return { mode: 'detail', release };
  }
  const cursor = single(params.cursor);
  return { mode: 'list', cursor: cursor !== undefined && RELEASES_CURSOR_RE.test(cursor) ? Number(cursor) : null };
}

/**
 * The structured log line for an integrity failure of the history, or null for any other error. Only the stable
 * code, the request id, the route and the member id: no values, no message. Same event name as the API route.
 */
export function releasesIntegrityLogInput(
  error: unknown,
  ctx: { requestId: string; actorMemberId: string },
): StructuredLogInput | null {
  const code = releaseIntegrityLogCode(error);
  if (code === null) return null;
  return {
    level: 'error',
    event: 'studio.release.integrity',
    requestId: ctx.requestId,
    route: RELEASES_ROUTE,
    actor: ctx.actorMemberId,
    status: 500,
    code,
  };
}
