import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import {
  decideReleasesPage,
  isMissingReleaseError,
  parseReleasesQuery,
  releasesViewerIsOwner,
} from '../src/server/releases/releases-page.ts';

// S5 U3: the release history page's gate, its query parsing, the owner flag and the missing-release mapping. These
// are the rules app/(studio)/releases/page.tsx applies; the page file only calls them.

const owner: AuthenticatedActor = { memberId: 'member-owner-1', role: 'owner', projects: {} };
const assigned: AuthenticatedActor = { memberId: 'member-2', role: 'member', projects: { 'lil-p': 'viewer' } };
const unassigned: AuthenticatedActor = { memberId: 'member-3', role: 'member', projects: {} };

test('gate: no session and no cookie goes to /login', () => {
  assert.deepEqual(decideReleasesPage({ actor: null, hasSession: false, hasSessionCookie: false }), {
    kind: 'redirect',
    to: '/login',
  });
});

test('gate: no session but a cookie goes to /login?reason=expired', () => {
  assert.deepEqual(decideReleasesPage({ actor: null, hasSession: false, hasSessionCookie: true }), {
    kind: 'redirect',
    to: '/login?reason=expired',
  });
});

test('gate: a session whose actor cannot be read gets not-available, with no release read', () => {
  assert.deepEqual(decideReleasesPage({ actor: null, hasSession: true, hasSessionCookie: true }), {
    kind: 'not-available',
  });
});

test('gate: an unassigned member gets not-available (the same answer as the 404 route)', () => {
  assert.deepEqual(decideReleasesPage({ actor: unassigned, hasSession: true, hasSessionCookie: true }), {
    kind: 'not-available',
  });
});

test('gate: an assigned viewer and the owner both get the history, with the actor the reads use', () => {
  assert.deepEqual(decideReleasesPage({ actor: assigned, hasSession: true, hasSessionCookie: true }), {
    kind: 'releases',
    actor: assigned,
  });
  assert.deepEqual(decideReleasesPage({ actor: owner, hasSession: true, hasSessionCookie: true }), {
    kind: 'releases',
    actor: owner,
  });
});

test('owner flag: only the workspace owner sees the owner-only fields', () => {
  assert.equal(releasesViewerIsOwner(owner), true);
  assert.equal(releasesViewerIsOwner(assigned), false);
  assert.equal(releasesViewerIsOwner({ ...assigned, role: 'viewer' as AuthenticatedActor['role'] }), false);
});

test('missing release: only the service NOT_FOUND becomes the not-found view', () => {
  assert.equal(isMissingReleaseError(new StudioHandlerError({ code: 'NOT_FOUND' })), true);
  assert.equal(isMissingReleaseError(new StudioHandlerError({ code: 'FORBIDDEN' })), false);
  assert.equal(isMissingReleaseError(new Error('connection lost')), false);
  assert.equal(isMissingReleaseError(null), false);
});

test('query: no parameters is the first page of the list', () => {
  assert.deepEqual(parseReleasesQuery({}), { mode: 'list', cursor: null });
});

test('query: a valid cursor is the seq of the last row of the previous page', () => {
  assert.deepEqual(parseReleasesQuery({ cursor: '21' }), { mode: 'list', cursor: 21 });
});

test('query: a malformed or repeated cursor falls back to the first page', () => {
  assert.deepEqual(parseReleasesQuery({ cursor: '0' }), { mode: 'list', cursor: null });
  assert.deepEqual(parseReleasesQuery({ cursor: '1e3' }), { mode: 'list', cursor: null });
  assert.deepEqual(parseReleasesQuery({ cursor: ['2', '3'] }), { mode: 'list', cursor: null });
});

test('query: release alone is the detail of that release, with no compare notice', () => {
  assert.deepEqual(parseReleasesQuery({ release: 'clx123' }), { mode: 'detail', release: 'clx123', compareEmpty: false });
});

test('query: release with compare is the comparison of the two', () => {
  assert.deepEqual(parseReleasesQuery({ release: 'r-a', compare: 'r-b' }), {
    mode: 'compare',
    release: 'r-a',
    compare: 'r-b',
  });
});

test('query: an empty compare with a release is the detail with the choose-a-release notice, not a not-found', () => {
  assert.deepEqual(parseReleasesQuery({ release: 'r-a', compare: '' }), {
    mode: 'detail',
    release: 'r-a',
    compareEmpty: true,
  });
});

test('query: an empty release is nothing chosen, so the list (the form sends this when both selects are blank)', () => {
  assert.deepEqual(parseReleasesQuery({ release: '', compare: '' }), { mode: 'list', cursor: null });
  assert.deepEqual(parseReleasesQuery({ release: '', compare: 'r-b' }), { mode: 'list', cursor: null });
});

test('query: a compare without a release is ignored (the list)', () => {
  assert.deepEqual(parseReleasesQuery({ compare: 'r-b' }), { mode: 'list', cursor: null });
});

test('query: a malformed release or compare id is invalid, so it is shown as not found without a read', () => {
  assert.deepEqual(parseReleasesQuery({ release: 'bad id' }), { mode: 'invalid' });
  assert.deepEqual(parseReleasesQuery({ release: 'r-a', compare: 'x'.repeat(65) }), { mode: 'invalid' });
  assert.deepEqual(parseReleasesQuery({ release: 'r-a', compare: 'bad id' }), { mode: 'invalid' });
});

test('query: a repeated release or compare key is invalid, never guessed at', () => {
  assert.deepEqual(parseReleasesQuery({ release: ['r-a', 'r-b'] }), { mode: 'invalid' });
  assert.deepEqual(parseReleasesQuery({ release: 'r-a', compare: ['r-b', 'r-c'] }), { mode: 'invalid' });
});
