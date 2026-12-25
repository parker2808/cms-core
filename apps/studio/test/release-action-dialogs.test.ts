import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { CsrfProvider } from '../src/client/csrf-provider.ts';
import { ReleasesScreen, type ReleasesScreenView } from '../src/client/releases-view.ts';
import type { OwnerActionsRead } from '../src/server/releases/release-actions-read.ts';
import { buildOwnerActionsView } from '../src/server/releases/release-actions-screen.ts';
import { buildReleaseDetailView } from '../src/server/releases/releases-screen.ts';

// S5 U4: the owner's rollback and restore section on the release detail, rendered as markup. The state machine and
// the replies are tested in release-actions.test.ts; here the checks are what a reader sees: the triggers, the
// named changes, the owner-only rule, the unavailable states, and one heading as the stable focus target.

const read: OwnerActionsRead = {
  draftSetChecksum: 'd'.repeat(64),
  draftsIntegrityCode: null,
  projects: [
    { key: 'alpha', status: 'active' },
    { key: 'gamma', status: 'archived' },
  ],
  channels: [
    { projectKey: 'alpha', projectStatus: 'active', name: 'production', policy: 'latest', releaseId: 'rel-13', releaseSeq: 13, revision: 5 },
  ],
};

const release = { id: 'rel-12', seq: 12 };
const items = [{ kind: 'tokens', scope: 'alpha', key: 'default', doc: { schemaVersion: 1, values: { 'builder-accent': { light: '#aa0000' } } } }];

function detailView(owner: boolean, actionsRead: OwnerActionsRead | null): ReleasesScreenView {
  const detail = {
    id: release.id,
    seq: release.seq,
    createdAt: new Date('2026-12-25T10:00:00Z'),
    minPackage: '0.2.0',
    itemCount: items.length,
    sizeBytes: 60,
    channels: [],
    notes: owner ? 'Notes' : undefined,
    checksum: owner ? 'a'.repeat(64) : undefined,
    createdById: owner ? 'm-owner' : undefined,
    items: items.map((item) => ({ kind: item.kind, scope: item.scope, key: item.key, doc: item.doc })),
  };
  const actions = owner ? buildOwnerActionsView({ release, items, read: actionsRead }) : null;
  return buildReleaseDetailView(detail, { owner, choices: null, compareEmpty: false, actions });
}

function render(view: ReleasesScreenView): string {
  return renderToStaticMarkup(
    createElement(CsrfProvider, { initialToken: 'token-for-render' }, createElement(ReleasesScreen, { view })),
  );
}

test('owner: both triggers, the channel choice and the named restore changes are on the page, under one heading', () => {
  const html = render(detailView(true, read));
  assert.match(html, /<h2 id="release-actions-heading" tabindex="-1">Owner actions<\/h2>/);
  assert.equal((html.match(/id="release-actions-heading"/g) ?? []).length, 1);
  assert.match(html, />Move a channel to r12</);
  assert.doesNotMatch(html, /Roll back/, 'a move can point a channel forward as well as back, so the page never says roll back');
  assert.match(html, />Restore r12 to drafts</);
  assert.match(html, /<option value="alpha\/production">alpha production<\/option>/);
  assert.match(html, /aria-label="What restore changes"/);
  assert.match(html, /Shared: Emptied: r12 holds no values for it\./, 'the release has no shared item, so shared is emptied');
  assert.match(html, /alpha: Overwritten with the r12 values\./);
  assert.match(html, /Not restored, because archived: gamma\./);
  assert.match(html, /Nothing is published, and this release does not change\./);
});

test('owner: the dialogs are native modal dialogs with a title each', () => {
  const html = render(detailView(true, read));
  assert.equal((html.match(/<dialog/g) ?? []).length, 2);
  assert.match(html, /<h2 id="[^"]+" style="[^"]*">Move a channel to r12\?<\/h2>/);
  assert.match(html, /<h2 id="[^"]+" style="[^"]*">Restore r12 to drafts\?<\/h2>/);
});

test('member: no owner actions at all, even when the actions were passed', () => {
  const html = render(detailView(false, read));
  assert.doesNotMatch(html, /Owner actions/);
  assert.doesNotMatch(html, /Move a channel/);
  assert.doesNotMatch(html, /Restore r12 to drafts/);
  assert.doesNotMatch(html, /<dialog/);
});

test('owner with no channel to move: the move trigger is gone and the reason is shown', () => {
  const html = render(detailView(true, { ...read, channels: [] }));
  assert.doesNotMatch(html, />Move a channel to r12</);
  assert.match(html, /none can be moved to r12/);
  assert.match(html, />Restore r12 to drafts</, 'restore is still offered');
});

test('owner with the drafts unreadable: restore is unavailable, no trigger and no checksum is rendered', () => {
  const html = render(detailView(true, null));
  assert.doesNotMatch(html, />Restore r12 to drafts</);
  assert.match(html, /The drafts could not be read, so restoring is not available right now\./);
  assert.match(html, /The channels could not be read, so moving a channel is not available right now\./);
  assert.doesNotMatch(html, /dddddddd/);
});

test('owner with only the drafts unreadable (rollback still readable): the move trigger stays, restore says drafts', () => {
  // Item 1: a latest release that fails its integrity check must not make the channel moves unavailable.
  const html = render(detailView(true, { ...read, draftSetChecksum: null, draftsIntegrityCode: 'BLOB_CHECKSUM' }));
  assert.match(html, />Move a channel to r12</);
  assert.doesNotMatch(html, />Restore r12 to drafts</);
  assert.match(html, /The drafts could not be read, so restoring is not available right now\./);
  assert.doesNotMatch(html, /The channels could not be read/);
});

test('the checksum the restore sends is not shown as text on the page', () => {
  const html = render(detailView(true, read));
  assert.doesNotMatch(html, /d{64}/);
});
