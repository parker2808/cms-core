import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import {
  buildDeliveryChooserView,
  buildDeliveryMessageView,
  buildDeliveryProjectView,
  decideDeliveryRequest,
  formatUtc,
} from '../src/server/projects/delivery-screen.ts';
import type { DeliveryTokenView } from '../src/server/projects/delivery-tokens.ts';

const OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const EDITOR: AuthenticatedActor = { memberId: 'm-editor', role: 'member', projects: { 'lil-p': 'editor' } };
const NOW = new Date('2026-12-25T13:31:00Z');
const DAY = 86_400_000;

function tokenView(overrides: Partial<DeliveryTokenView> & { id: string }): DeliveryTokenView {
  return {
    label: 'lil.p production',
    prefix: 'cmsd_abcdefgh',
    channelName: null,
    createdAt: new Date(NOW.getTime() - DAY),
    lastUsedAt: null,
    lastPackage: null,
    revokedAt: null,
    ...overrides,
  };
}

test('decideDeliveryRequest: anonymous callers go to sign-in, with the expired hint when a cookie is present', () => {
  assert.deepEqual(decideDeliveryRequest({ actor: null, hasSessionCookie: false, project: 'lil-p' }), { kind: 'redirect', to: '/login' });
  assert.deepEqual(decideDeliveryRequest({ actor: null, hasSessionCookie: true, project: undefined }), {
    kind: 'redirect',
    to: '/login?reason=expired',
  });
});

test('decideDeliveryRequest: editors and viewers get not-available, whatever project they name', () => {
  assert.deepEqual(decideDeliveryRequest({ actor: EDITOR, hasSessionCookie: true, project: 'lil-p' }), { kind: 'not-available' });
  assert.deepEqual(decideDeliveryRequest({ actor: EDITOR, hasSessionCookie: true, project: undefined }), { kind: 'not-available' });
});

test('decideDeliveryRequest: the owner sees the chooser without a project, and a project for a valid key', () => {
  assert.deepEqual(decideDeliveryRequest({ actor: OWNER, hasSessionCookie: true, project: undefined }), {
    kind: 'chooser',
    actor: OWNER,
    after: null,
  });
  assert.deepEqual(decideDeliveryRequest({ actor: OWNER, hasSessionCookie: true, project: 'lil-p' }), {
    kind: 'project',
    key: 'lil-p',
    actor: OWNER,
  });
});

test('decideDeliveryRequest: a malformed or repeated project is invalid before any read', () => {
  for (const project of ['Bad Key!', '', '../x', ['a', 'b'], 42]) {
    assert.deepEqual(decideDeliveryRequest({ actor: OWNER, hasSessionCookie: true, project }), { kind: 'invalid' }, String(project));
  }
});

test('decideDeliveryRequest: an after key pages the chooser, and a malformed one is invalid', () => {
  assert.deepEqual(decideDeliveryRequest({ actor: OWNER, hasSessionCookie: true, project: undefined, after: 'lil-p' }), {
    kind: 'chooser',
    actor: OWNER,
    after: 'lil-p',
  });
  assert.deepEqual(decideDeliveryRequest({ actor: OWNER, hasSessionCookie: true, project: undefined, after: '../x' }), { kind: 'invalid' });
  assert.deepEqual(decideDeliveryRequest({ actor: OWNER, hasSessionCookie: true, project: undefined, after: ['a'] }), { kind: 'invalid' });
});

test('formatUtc prints a fixed UTC time with its zone', () => {
  assert.match(formatUtc(NOW), /^25 Dec 2026, 13:31 UTC$/);
});

test('buildDeliveryProjectView copies named fields only and never carries a hash or a token value', () => {
  const view = buildDeliveryProjectView({
    detail: { key: 'lil-p', name: 'lil.p', archivedAt: null },
    tokens: [
      tokenView({ id: 't1', lastUsedAt: new Date(NOW.getTime() - 120_000), lastPackage: '0.2.0' }),
      tokenView({ id: 't2', channelName: 'staging', createdAt: new Date(NOW.getTime() - 200 * DAY), lastPackage: null }),
      tokenView({ id: 't3', revokedAt: new Date(NOW.getTime() - DAY) }),
    ],
    channels: ['production', 'staging'],
    now: NOW,
  });
  assert.equal(view.kind, 'project');
  if (view.kind !== 'project') return;
  assert.equal(view.activeCount, 2);
  assert.equal(view.limit, 10);
  assert.deepEqual(view.channels, ['production', 'staging']);
  assert.deepEqual(view.addresses, [
    { channel: 'production', path: '/api/delivery/v1/lil-p/production' },
    { channel: 'staging', path: '/api/delivery/v1/lil-p/staging' },
  ]);
  const [first, second, third] = view.tokens;
  assert.equal(first?.channel, 'All channels');
  assert.equal(first?.packageVersion, '0.2.0');
  assert.equal(first?.lastUsed, '25 Dec 2026, 13:29 UTC');
  assert.equal(first?.rotateHint, false);
  assert.equal(second?.channel, 'staging');
  assert.equal(second?.lastUsed, 'Never');
  assert.equal(second?.packageVersion, 'Not reported');
  assert.equal(second?.rotateHint, true, 'an active token older than 180 days is flagged');
  assert.equal(third?.active, false);
  assert.equal(third?.rotateHint, false, 'a revoked token is not flagged');
  assert.notEqual(third?.revoked, null);
  const json = JSON.stringify(view);
  // The prefix is shown by design; a full token (prefix plus 43 characters) or a hash field must never appear.
  assert.doesNotMatch(json, /hash|secret/i);
  assert.doesNotMatch(json, /cmsd_[0-9A-Za-z]{43}/);
});

test('buildDeliveryProjectView marks an archived project and keeps an empty token list empty', () => {
  const view = buildDeliveryProjectView({
    detail: { key: 'lil-p', name: 'lil.p', archivedAt: NOW },
    tokens: [],
    channels: [],
    now: NOW,
  });
  assert.equal(view.kind === 'project' && view.archived, true);
  assert.equal(view.kind === 'project' && view.tokens.length, 0);
  assert.equal(view.kind === 'project' && view.addresses.length, 0);
});

test('chooser and message views', () => {
  const chooser = buildDeliveryChooserView(
    {
      projects: [{ key: 'lil-p', name: 'lil.p', note: null, packageVersion: null, status: 'archived', archivedAt: NOW }],
      nextCursor: 'lil-p',
    },
    { onFirstPage: true },
  );
  assert.deepEqual(chooser, {
    kind: 'chooser',
    projects: [{ key: 'lil-p', name: 'lil.p', archived: true, href: '/delivery?project=lil-p' }],
    next: { href: '/delivery?after=lil-p', label: 'Show the projects after lil-p' },
    firstPageHref: null,
  });
  const lastPage = buildDeliveryChooserView(
    { projects: [{ key: 'zeta', name: 'Zeta', note: null, packageVersion: null, status: 'active', archivedAt: null }], nextCursor: null },
    { onFirstPage: false },
  );
  assert.deepEqual(lastPage, {
    kind: 'chooser',
    projects: [{ key: 'zeta', name: 'Zeta', archived: false, href: '/delivery?project=zeta' }],
    next: null,
    firstPageHref: '/delivery',
  });
  const denied = buildDeliveryMessageView('not-available');
  const missing = buildDeliveryMessageView('not-found');
  assert.equal(denied.kind, 'message');
  assert.equal(missing.kind, 'message');
  assert.match(denied.kind === 'message' ? denied.message : '', /Only the workspace owner/);
  assert.match(missing.kind === 'message' ? missing.message : '', /No project has that key/);
});
