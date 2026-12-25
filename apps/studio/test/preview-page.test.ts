import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decidePreviewViewRequest } from '../src/server/releases/preview-page.ts';
import { ALPHA_VIEWER, OWNER } from './release-read-fixtures.ts';

// S5 V2: the decisions the /preview-view page makes before any read (no DB, no next/*).

test('V2-P1: no session redirects to login; a session cookie with no session says it expired', () => {
  assert.deepEqual(decidePreviewViewRequest({ actor: null, hasSessionCookie: false, project: 'alpha', view: undefined }), {
    kind: 'redirect',
    to: '/login',
  });
  assert.deepEqual(decidePreviewViewRequest({ actor: null, hasSessionCookie: true, project: undefined, view: undefined }), {
    kind: 'redirect',
    to: '/login?reason=expired',
  });
});

test('V2-P2: no project gives the chooser for any signed-in actor', () => {
  assert.equal(decidePreviewViewRequest({ actor: ALPHA_VIEWER, hasSessionCookie: true, project: undefined, view: undefined }).kind, 'chooser');
});

test('V2-P3: a project alone is the project view; view=shared is the shared-only view', () => {
  assert.deepEqual(decidePreviewViewRequest({ actor: OWNER, hasSessionCookie: true, project: 'alpha', view: undefined }), {
    kind: 'read',
    actor: OWNER,
    key: 'alpha',
    sharedOnly: false,
  });
  assert.deepEqual(decidePreviewViewRequest({ actor: OWNER, hasSessionCookie: true, project: 'alpha', view: 'shared' }), {
    kind: 'read',
    actor: OWNER,
    key: 'alpha',
    sharedOnly: true,
  });
});

test('V2-P4: a malformed, repeated or unknown query value is not found before any read', () => {
  const cases: Array<{ project: unknown; view: unknown }> = [
    { project: ['alpha', 'beta-kit'], view: undefined },
    { project: 'alpha', view: ['shared', 'shared'] },
    { project: 'alpha', view: 'release' },
    { project: '../secrets', view: undefined },
    { project: '', view: undefined },
    { project: undefined, view: 'shared' },
  ];
  for (const { project, view } of cases) {
    assert.equal(decidePreviewViewRequest({ actor: OWNER, hasSessionCookie: true, project, view }).kind, 'not-found', JSON.stringify({ project, view }));
  }
});
