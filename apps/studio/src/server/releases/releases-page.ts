import { type Actor, type AuthenticatedActor, can, isWorkspaceOwner } from '../auth/policy.ts';
import { StudioHandlerError } from '../projects/service-error.ts';

// S5 U3: the decisions the Release history page makes before it reads anything, and how it reads its query. Pure:
// no next/*, no DB, no React, so the page file stays thin and these rules are tested directly (the same split as
// review-page.ts for /review).
//
// The integrity records are not written here: the P10 read service (read-releases.ts) writes the OpsError, the audit
// row and the structured log for each failed read, after its transaction has rolled back. The page only rethrows to
// error.tsx. The owner actions read (U4, release-actions-read.ts) logs its drafts failure by code only.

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

/** Owner-only fields (checksum, notes, creator) are shown only when this is true. */
export function releasesViewerIsOwner(actor: AuthenticatedActor): boolean {
  return isWorkspaceOwner(actor);
}

/** True for the service's NOT_FOUND (an unknown release or comparison id), the only error that becomes a view. */
export function isMissingReleaseError(error: unknown): boolean {
  return error instanceof StudioHandlerError && error.code === 'NOT_FOUND';
}

export type ReleasesQuery =
  | { mode: 'list'; cursor: number | null }
  | { mode: 'detail'; release: string; compareEmpty: boolean }
  | { mode: 'compare'; release: string; compare: string }
  | { mode: 'invalid' };

type RawParams = Record<string, string | string[] | undefined>;

/** One value of a query key: undefined when absent, 'repeated' when sent more than once (never a valid input). */
function single(value: string | string[] | undefined): string | undefined | 'repeated' {
  if (Array.isArray(value)) return 'repeated';
  return value;
}

/**
 * The query picks one view. `release` alone is the detail of that release. `release` with a non-empty `compare` is the
 * comparison. `release` with an empty `compare` is the detail with a notice that a second release is still to be
 * chosen (the form sends it when the select is left on its placeholder). An empty `release` is nothing chosen, so
 * the list. A malformed or repeated id is `invalid` (shown as not found, with no read). A malformed or missing cursor
 * falls back to the first page. Unknown keys are ignored.
 */
export function parseReleasesQuery(params: RawParams): ReleasesQuery {
  const release = single(params.release);
  const compare = single(params.compare);
  if (release === 'repeated' || compare === 'repeated') return { mode: 'invalid' };
  if (release !== undefined && release !== '') {
    if (!RELEASE_ID_PARAM_RE.test(release)) return { mode: 'invalid' };
    if (compare === undefined) return { mode: 'detail', release, compareEmpty: false };
    if (compare === '') return { mode: 'detail', release, compareEmpty: true };
    if (!RELEASE_ID_PARAM_RE.test(compare)) return { mode: 'invalid' };
    return { mode: 'compare', release, compare };
  }
  const cursor = single(params.cursor);
  return {
    mode: 'list',
    cursor: typeof cursor === 'string' && RELEASES_CURSOR_RE.test(cursor) ? Number(cursor) : null,
  };
}
