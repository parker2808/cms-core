import { renderTokenCss, type ResolvedTokens, TOKEN_SCHEMA } from '@parker2808/cms-core/release';

import type { ReviewSampleView } from '../../client/review-view.ts';
import { scopeTokenCss } from '../tokens/preview-view.ts';
import { SHARED_SCOPE, TOKEN_DRAFT_KEY, TOKEN_DRAFT_KIND } from '../tokens/read-tokens.ts';
import { resolveStoredTokens } from '../tokens/token-doc.ts';
import type { ReleaseReview, ReviewSampleDoc, ReviewSampleSource } from './review.ts';

// S5 U1b: the before and after sample on /review (WF-8.1, approved with the live sample). Pure: no DB, route or
// React import. Both sides are resolved from the review's own transaction (ReviewSampleSource), never from a new
// read: `before` is the latest release's items and `after` the next snapshot's items. Each side resolves the
// same way the tokens page does (the shared document, then the scope's override), renders with the unchanged
// renderer, and is scoped by scopeTokenCss to its own class. A side that cannot be scoped has css null, and the
// page shows "not available" for it instead of a sample.

export const REVIEW_BEFORE_CLASS = 'studio-review-before';
export const REVIEW_AFTER_CLASS = 'studio-review-after';

/** The scopes the sample can show: the ones the review changes. Shared first, then the rest in review order. */
function changedScopes(review: ReleaseReview): string[] {
  const scopes = [...new Set(review.changes.map((change) => change.scope))];
  return scopes.sort((a, b) => Number(b === SHARED_SCOPE) - Number(a === SHARED_SCOPE));
}

/**
 * The scope the sample shows: the requested one when the review changes it, otherwise the first changed scope
 * (shared when it changes). An unknown or repeated request falls back the same way, so no other scope is read.
 */
export function chooseSampleScope(scopes: readonly string[], requested: string | undefined): string | null {
  if (scopes.length === 0) return null;
  return requested !== undefined && scopes.includes(requested) ? requested : (scopes[0] ?? null);
}

function documentOf(docs: readonly ReviewSampleDoc[], scope: string): unknown {
  return docs.find((row) => row.kind === TOKEN_DRAFT_KIND && row.scope === scope && row.key === TOKEN_DRAFT_KEY)?.doc;
}

/** The resolved values of one scope: the shared document under the scope's own override (none for shared). */
function resolvedOf(docs: readonly ReviewSampleDoc[], scope: string): ResolvedTokens {
  const shared = documentOf(docs, SHARED_SCOPE);
  return resolveStoredTokens(shared, scope === SHARED_SCOPE ? undefined : documentOf(docs, scope)).resolved;
}

/** One side of the sample. A renderer or scoping failure gives css null (fail closed), never a partial sample. */
function sideOf(docs: readonly ReviewSampleDoc[], scope: string, scopeClass: string): { css: string | null; scopeClass: string } {
  try {
    return { css: scopeTokenCss(renderTokenCss(resolvedOf(docs, scope), TOKEN_SCHEMA), scopeClass), scopeClass };
  } catch {
    return { css: null, scopeClass };
  }
}

/** "Shared", or the project's name with its key, so two projects with one name stay apart. */
function scopeName(scope: string, names: ReviewSampleSource['projects']): string {
  if (scope === SHARED_SCOPE) return 'Shared';
  const name = names.find((project) => project.key === scope)?.name;
  return name === undefined ? scope : `${name} (${scope})`;
}

/**
 * The sample view for the review, or null when no scope changes (the value diff already says so). `requested` is
 * the page's scope query value, unchecked: only a changed scope is honoured.
 */
export function buildReviewSample(input: {
  review: ReleaseReview;
  source: ReviewSampleSource;
  requested: string | undefined;
}): ReviewSampleView | null {
  const { review, source } = input;
  const scopes = changedScopes(review);
  const scope = chooseSampleScope(scopes, input.requested);
  if (scope === null) return null;
  const { head } = review;
  return {
    label: scopeName(scope, source.projects),
    scopes: scopes.map((name) => ({
      label: scopeName(name, source.projects),
      href: `/review?scope=${encodeURIComponent(name)}`,
      current: name === scope,
    })),
    beforeNote:
      head.releaseId === null ? 'Before: no release yet, so the package values.' : `Before: the latest release, r${head.seq}.`,
    afterNote: `After: the next release, r${head.seq + 1}.`,
    before: sideOf(source.before, scope, REVIEW_BEFORE_CLASS),
    after: sideOf(source.after, scope, REVIEW_AFTER_CLASS),
    colorNames: Object.keys(TOKEN_SCHEMA).filter((name) => TOKEN_SCHEMA[name]?.group === 'color'),
  };
}
