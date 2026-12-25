import type { Actor, AuthenticatedActor } from '../auth/policy.ts';
import { projectKeySchema } from '../projects/project-validation.ts';

// S5 V2 (WF-8.3): the decisions the /preview-view page makes before it reads anything. Pure: no next/*, no DB and no
// React, so the page file stays thin and these rules are tested directly (the same split as decideReviewPage).
//
// The query has two values: `project` (a project key) and `view` (absent for the project view, or `shared` for the
// shared-only view). No `project` gives the project chooser. Any other value, and a repeated or malformed value,
// is not found before any read. A missing session redirects to login.

export const PREVIEW_VIEW_PAGE = '/preview-view';

export type PreviewViewRequest =
  | { kind: 'redirect'; to: '/login' | '/login?reason=expired' }
  | { kind: 'not-found' }
  | { kind: 'chooser'; actor: AuthenticatedActor }
  | { kind: 'read'; actor: AuthenticatedActor; key: string; sharedOnly: boolean };

export function decidePreviewViewRequest(input: {
  actor: Actor;
  hasSessionCookie: boolean;
  project: unknown;
  view: unknown;
}): PreviewViewRequest {
  const { actor } = input;
  if (actor === null) {
    return { kind: 'redirect', to: input.hasSessionCookie ? '/login?reason=expired' : '/login' };
  }
  if (input.view !== undefined && input.view !== 'shared') return { kind: 'not-found' };
  if (input.project === undefined) {
    return input.view === undefined ? { kind: 'chooser', actor } : { kind: 'not-found' };
  }
  if (typeof input.project !== 'string') return { kind: 'not-found' };
  const key = projectKeySchema.safeParse(input.project);
  if (!key.success) return { kind: 'not-found' };
  return { kind: 'read', actor, key: key.data, sharedOnly: input.view === 'shared' };
}
