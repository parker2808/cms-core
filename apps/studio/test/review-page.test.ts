import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import { ReleaseDataError } from '../src/server/releases/release-doc.ts';
import { ReleaseReviewIntegrityError } from '../src/server/releases/release-snapshot.ts';
import { decideReviewPage, releaseIntegrityLogInput } from '../src/server/releases/review-page.ts';
import { writeStructuredLog } from '../src/server/structured-log.ts';

// S5 U1: the page's gate (who sees the review, and where the rest is sent) and the integrity log line.
// These are the rules app/(studio)/review/page.tsx applies; the page file only calls them.

const owner: AuthenticatedActor = { memberId: 'member-owner-1', role: 'owner', projects: {} };
const member: AuthenticatedActor = { memberId: 'member-2', role: 'member', projects: { 'lil-p': 'editor' } };

test('gate: no session and no cookie goes to /login', () => {
  assert.deepEqual(decideReviewPage({ actor: null, hasSession: false, hasSessionCookie: false }), {
    kind: 'redirect',
    to: '/login',
  });
});

test('gate: no session but a cookie goes to /login?reason=expired', () => {
  assert.deepEqual(decideReviewPage({ actor: null, hasSession: false, hasSessionCookie: true }), {
    kind: 'redirect',
    to: '/login?reason=expired',
  });
});

test('gate: a session whose actor cannot be read gets the owner-only panel, not a review', () => {
  assert.deepEqual(decideReviewPage({ actor: null, hasSession: true, hasSessionCookie: true }), { kind: 'owner-only' });
});

test('gate: a member gets the owner-only panel, so no review is read for them', () => {
  assert.deepEqual(decideReviewPage({ actor: member, hasSession: true, hasSessionCookie: true }), { kind: 'owner-only' });
});

test('gate: the owner gets the review with the actor the review reads for', () => {
  assert.deepEqual(decideReviewPage({ actor: owner, hasSession: true, hasSessionCookie: true }), {
    kind: 'review',
    actor: owner,
  });
});

test('integrity log: a head or manifest mismatch logs the stable code without the RELEASE_ prefix, with the route and actor', () => {
  const line = releaseIntegrityLogInput(new ReleaseReviewIntegrityError('RELEASE_HEAD_MISMATCH'), {
    requestId: 'req-1',
    actorMemberId: owner.memberId,
  });
  assert.deepEqual(line, {
    level: 'error',
    event: 'studio.release.integrity',
    requestId: 'req-1',
    route: '/review',
    actor: 'member-owner-1',
    status: 500,
    code: 'HEAD_MISMATCH',
  });
});

test('integrity log: a bad stored doc (ReleaseDataError) logs its code too', () => {
  const line = releaseIntegrityLogInput(new ReleaseDataError('BLOB_CHECKSUM'), {
    requestId: 'req-2',
    actorMemberId: owner.memberId,
  });
  assert.equal(line?.code, 'BLOB_CHECKSUM');
});

test('integrity log: any other error (a database outage) logs nothing here', () => {
  assert.equal(releaseIntegrityLogInput(new Error('connection refused'), { requestId: 'req-3', actorMemberId: 'm' }), null);
  assert.equal(releaseIntegrityLogInput('not an error', { requestId: 'req-4', actorMemberId: 'm' }), null);
});

test('integrity log: the written line holds the code and no message or prefix', () => {
  const input = releaseIntegrityLogInput(new ReleaseReviewIntegrityError('RELEASE_MANIFEST_MISMATCH'), {
    requestId: 'req-5',
    actorMemberId: owner.memberId,
  });
  assert.ok(input !== null);
  const lines: string[] = [];
  writeStructuredLog(input, (line) => lines.push(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? '', /MANIFEST_MISMATCH/);
  assert.doesNotMatch(lines[0] ?? '', /RELEASE_MANIFEST_MISMATCH/);
  assert.doesNotMatch(lines[0] ?? '', /RELEASE_HEAD|Error:/);
});
