import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import { ReleaseReviewIntegrityError } from '../src/server/releases/release-snapshot.ts';
import {
  decideReleasesPage,
  parseReleasesQuery,
  releasesIntegrityLogInput,
} from '../src/server/releases/releases-page.ts';

// S5 U3: the release history page's gate, its query parsing and its integrity log line. These are the rules
// app/(studio)/releases/page.tsx applies; the page file only calls them.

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

test('query: release alone is the detail of that release', () => {
  assert.deepEqual(parseReleasesQuery({ release: 'clx123' }), { mode: 'detail', release: 'clx123' });
});

test('query: release with compare is the comparison from the first to the second', () => {
  assert.deepEqual(parseReleasesQuery({ release: 'r-a', compare: 'r-b' }), {
    mode: 'compare',
    release: 'r-a',
    compare: 'r-b',
  });
});

test('query: a compare without a release is ignored (the list)', () => {
  assert.deepEqual(parseReleasesQuery({ compare: 'r-b' }), { mode: 'list', cursor: null });
});

test('query: a malformed release or compare id is invalid, so it is shown as not found without a read', () => {
  assert.deepEqual(parseReleasesQuery({ release: 'bad id' }), { mode: 'invalid' });
  assert.deepEqual(parseReleasesQuery({ release: 'r-a', compare: 'x'.repeat(65) }), { mode: 'invalid' });
  assert.deepEqual(parseReleasesQuery({ release: '' }), { mode: 'invalid' });
});

test('integrity log: a manifest mismatch logs the stable code with the releases route and the actor', () => {
  const line = releasesIntegrityLogInput(new ReleaseReviewIntegrityError('RELEASE_MANIFEST_MISMATCH'), {
    requestId: 'req-9',
    actorMemberId: owner.memberId,
  });
  assert.deepEqual(line, {
    level: 'error',
    event: 'studio.release.integrity',
    requestId: 'req-9',
    route: '/releases',
    actor: 'member-owner-1',
    status: 500,
    code: 'MANIFEST_MISMATCH',
  });
});

test('integrity log: an error that is not an integrity failure logs nothing', () => {
  assert.equal(releasesIntegrityLogInput(new Error('connection lost'), { requestId: 'req-1', actorMemberId: 'm' }), null);
});
