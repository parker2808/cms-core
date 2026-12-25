import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ReleaseReview, ReviewSampleSource } from '../src/server/releases/review.ts';
import {
  buildReviewSample,
  chooseSampleScope,
  REVIEW_AFTER_CLASS,
  REVIEW_BEFORE_CLASS,
} from '../src/server/releases/review-sample.ts';
import { buildReviewScreenView } from '../src/server/releases/review-screen.ts';
import { scopeTokenCss } from '../src/server/tokens/preview-view.ts';

// S5 U1b: the before and after sample on /review. The sample is built from the review's own documents, so these
// tests give the documents directly and check the view and the scoped CSS.

const LONG_NAME = 'lil-project-'.padEnd(80, 'x');
const SHARED_BEFORE = { schemaVersion: 1, values: { 'builder-accent': { light: '#bb0000' } } };
const SHARED_AFTER = { schemaVersion: 1, values: { 'builder-accent': { light: '#1d4fb8' } } };
const LIL_BEFORE = { schemaVersion: 1, values: { 'builder-accent': { light: '#cc0000' } } };
const LIL_AFTER = { schemaVersion: 1, values: { 'builder-accent': { light: '#aa0000' } } };

function doc(scope: string, value: unknown) {
  return { kind: 'tokens', scope, key: 'default', doc: value };
}

function source(before: unknown[], after: unknown[]): ReviewSampleSource {
  return {
    before: before as ReviewSampleSource['before'],
    after: after as ReviewSampleSource['after'],
    projects: [{ key: 'lil-p', name: LONG_NAME }],
  };
}

const SOURCE = source(
  [doc('shared', SHARED_BEFORE), doc('lil-p', LIL_BEFORE)],
  [doc('shared', SHARED_AFTER), doc('lil-p', LIL_AFTER)],
);

function review(
  changes: { scope: string }[],
  head: { releaseId: string | null; seq: number } = { releaseId: 'rel-12', seq: 12 },
): ReleaseReview {
  return {
    head,
    canPublish: true,
    draftSetChecksum: 'a1'.repeat(32),
    releaseChecksum: 'b2'.repeat(32),
    itemCount: 2,
    sizeBytes: 2048,
    changes: changes.map((change) => ({ kind: 'tokens', key: 'default', type: 'changed', draftId: 'd', revision: 1, ...change })) as ReleaseReview['changes'],
    diff: [],
    checks: { blocking: [], warnings: [] },
    channels: [],
  } as unknown as ReleaseReview;
}

const BOTH = review([{ scope: 'lil-p' }, { scope: 'shared' }]);

test('S5 U1b chooseSampleScope: a requested changed scope wins; anything else is the first changed scope', () => {
  assert.equal(chooseSampleScope(['shared', 'lil-p'], 'lil-p'), 'lil-p');
  assert.equal(chooseSampleScope(['shared', 'lil-p'], undefined), 'shared');
  assert.equal(chooseSampleScope(['shared', 'lil-p'], 'unchanged'), 'shared', 'an unchanged scope is never shown');
  assert.equal(chooseSampleScope(['lil-p'], undefined), 'lil-p');
  assert.equal(chooseSampleScope([], 'lil-p'), null, 'no change, no sample');
});

test('S5 U1b the scope list is shared first, then the changed projects, each marked when current', () => {
  const view = buildReviewSample({ review: BOTH, source: SOURCE, requested: 'lil-p' });
  assert.ok(view !== null);
  assert.deepEqual(
    view.scopes.map((scope) => [scope.label, scope.href, scope.current]),
    [
      ['Shared', '/review?scope=shared', false],
      [`${LONG_NAME} (lil-p)`, '/review?scope=lil-p', true],
    ],
  );
});

test('S5 U1b the label names the project and its key, and keeps an 80-character unspaced name whole', () => {
  const view = buildReviewSample({ review: BOTH, source: SOURCE, requested: 'lil-p' });
  assert.equal(view?.label, `${LONG_NAME} (lil-p)`);
  assert.equal(LONG_NAME.length, 80);
  assert.ok(!LONG_NAME.includes(' '));
});

test('S5 U1b before and after have distinct scope classes, and each CSS is scoped to its own class only', () => {
  const view = buildReviewSample({ review: BOTH, source: SOURCE, requested: 'lil-p' });
  assert.ok(view !== null);
  assert.equal(view.before.scopeClass, REVIEW_BEFORE_CLASS);
  assert.equal(view.after.scopeClass, REVIEW_AFTER_CLASS);
  assert.notEqual(REVIEW_BEFORE_CLASS, REVIEW_AFTER_CLASS);
  assert.ok(view.after.css?.startsWith(`.cms-core.${REVIEW_AFTER_CLASS}{`), 'after CSS starts with its own class');
  assert.ok(!view.after.css?.includes(REVIEW_BEFORE_CLASS), 'after CSS never names the before class');
  assert.ok(!view.before.css?.includes(REVIEW_AFTER_CLASS), 'before CSS never names the after class');
  for (const side of [view.before.css, view.after.css]) {
    assert.ok(side !== null && !side.includes('.cms-core.cms-core'), 'no host selector is left');
  }
});

test('S5 U1b the before side shows the latest release values and the after side the next snapshot values', () => {
  const view = buildReviewSample({ review: BOTH, source: SOURCE, requested: 'lil-p' });
  assert.ok(view !== null);
  assert.ok(view.before.css?.includes('--builder-accent:#cc0000'), 'project before: its override over shared');
  assert.ok(view.after.css?.includes('--builder-accent:#aa0000'), 'project after: its override over shared');
  assert.equal(view.beforeNote, 'Before: the latest release, r12.');
  assert.equal(view.afterNote, 'After: the next release, r13.');
});

test('S5 U1b a shared sample uses the shared documents only', () => {
  const view = buildReviewSample({ review: BOTH, source: SOURCE, requested: 'shared' });
  assert.equal(view?.label, 'Shared');
  assert.ok(view?.before.css?.includes('--builder-accent:#bb0000'));
  assert.ok(view?.after.css?.includes('--builder-accent:#1d4fb8'));
});

test('S5 U1b with no release yet, the before side is the package values (an empty sample, not null)', () => {
  const first = review([{ scope: 'shared' }], { releaseId: null, seq: 0 });
  const view = buildReviewSample({
    review: first,
    source: source([], [doc('shared', SHARED_AFTER)]),
    requested: undefined,
  });
  assert.ok(view !== null);
  assert.equal(view.before.css, '', 'nothing differs from the package, so no style is needed');
  assert.equal(view.beforeNote, 'Before: no release yet, so the package values.');
  assert.ok(view.after.css?.includes('--builder-accent:#1d4fb8'));
});

test('S5 U1b no changed scope means no sample, and the screen view carries none', () => {
  assert.equal(buildReviewSample({ review: review([]), source: SOURCE, requested: undefined }), null);
  const screen = buildReviewScreenView(review([]), { source: SOURCE, requested: undefined });
  assert.equal(screen.sample, null);
  assert.equal(buildReviewScreenView(BOTH).sample, null, 'without the sample input the view carries none');
});

test('S5 U1b scopeTokenCss takes a class: the review classes accept the renderer shapes and nothing else', () => {
  const css = '.cms-core.cms-core{--builder-accent:#1d4fb8}';
  assert.equal(scopeTokenCss(css, REVIEW_AFTER_CLASS), `.cms-core.${REVIEW_AFTER_CLASS}{--builder-accent:#1d4fb8}`);
  assert.equal(scopeTokenCss(`${css}.x{color:red}`, REVIEW_AFTER_CLASS), null, 'an extra rule fails closed');
  assert.equal(scopeTokenCss(css.replace('.cms-core.cms-core', '.other'), REVIEW_AFTER_CLASS), null, 'a foreign selector fails closed');
  for (const bad of ['', 'Studio', 'a b', 'x.y', 'studio-review-after,.x', 'studio_review']) {
    assert.equal(scopeTokenCss(css, bad), null, `class ${JSON.stringify(bad)} is refused`);
  }
});

test('S5 U1b the default class keeps the S4 preview behaviour', () => {
  assert.equal(scopeTokenCss('.cms-core.cms-core{--a:1}'), '.cms-core.studio-token-preview{--a:1}');
  assert.equal(scopeTokenCss('.cms-core.cms-core{--a:1}.x{color:red}'), null);
});
