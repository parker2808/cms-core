import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { OwnerActionsView } from '../src/client/release-actions.ts';
import type { OwnerActionsRead } from '../src/server/releases/release-actions-read.ts';
import {
  buildOwnerActionsView,
  RESTORE_UNAVAILABLE_TEXT,
  ROLLBACK_UNAVAILABLE_TEXT,
} from '../src/server/releases/release-actions-screen.ts';
import { buildReleaseDetailView } from '../src/server/releases/releases-screen.ts';

// S5 U4: the wording of the rollback and restore dialogs, built from the owner's read. These are the sentences the
// owner confirms: a latest channel advances again, restore overwrites every non-archived draft, a scope the release
// lacks is emptied, names the restore drops are named, archived scopes are skipped, and only channels that would
// really move are offered.

const DOC_SHARED = { schemaVersion: 1, values: { 'builder-accent': { light: '#303030' } } };
const DOC_ALPHA = {
  schemaVersion: 1,
  values: { 'builder-accent': { light: '#aa0000' }, 'builder-gone': { light: '#000000' } },
};

const read: OwnerActionsRead = {
  draftSetChecksum: 'c'.repeat(64),
  draftsIntegrityCode: null,
  projects: [
    { key: 'alpha', status: 'active' },
    { key: 'beta-kit', status: 'active' },
    { key: 'gamma', status: 'archived' },
  ],
  channels: [
    { projectKey: 'beta-kit', projectStatus: 'active', name: 'production', policy: 'latest', releaseId: 'rel-13', releaseSeq: 13, revision: 7 },
    { projectKey: 'alpha', projectStatus: 'active', name: 'production', policy: 'latest', releaseId: 'rel-12', releaseSeq: 12, revision: 3 },
    { projectKey: 'alpha', projectStatus: 'active', name: 'staging', policy: 'pinned', releaseId: 'rel-11', releaseSeq: 11, revision: 2 },
    { projectKey: 'alpha', projectStatus: 'active', name: 'preview', policy: 'pinned', releaseId: null, releaseSeq: null, revision: 1 },
    { projectKey: 'gamma', projectStatus: 'archived', name: 'production', policy: 'latest', releaseId: 'rel-13', releaseSeq: 13, revision: 9 },
  ],
};

const release = { id: 'rel-12', seq: 12 };
const items = [
  { kind: 'tokens', scope: 'shared', key: 'default', doc: DOC_SHARED },
  { kind: 'tokens', scope: 'alpha', key: 'default', doc: DOC_ALPHA },
  { kind: 'tokens', scope: 'gamma', key: 'default', doc: DOC_SHARED },
];

test('no read: both dialogs say they are unavailable and send no checksum', () => {
  const view = buildOwnerActionsView({ release, items, read: null });
  assert.equal(view.rollback.unavailableText, ROLLBACK_UNAVAILABLE_TEXT);
  assert.equal(view.rollback.options.length, 0);
  assert.equal(view.restore.unavailableText, RESTORE_UNAVAILABLE_TEXT);
  assert.equal(view.restore.expectedDraftSetChecksum, null);
});

test('rollback offers only channels of active projects that would really move', () => {
  const { rollback } = buildOwnerActionsView({ release, items, read });
  assert.deepEqual(
    rollback.options.map((option) => option.value),
    ['alpha/preview', 'alpha/staging', 'beta-kit/production'],
    'the channel already on r12 and the archived project are not offered, and the order is by project then channel',
  );
  assert.equal(rollback.unavailableText, null);
  assert.equal(rollback.targetLabel, 'r12');
});

test('rollback carries the revision the page read, so the move is checked against it', () => {
  const revisions = buildOwnerActionsView({ release, items, read }).rollback.options.map((option) => option.revision);
  assert.deepEqual(revisions, [1, 2, 7]);
});

test('a pinned channel says it stays at the target; a latest channel says the next publish advances it again', () => {
  const options = buildOwnerActionsView({ release, items, read }).rollback.options;
  const byValue = Object.fromEntries(options.map((option) => [option.value, option.summary]));
  assert.match(byValue['alpha/preview'] ?? '', /moves from no release to r12\. .*stays at r12 until it is moved again\./);
  assert.match(byValue['alpha/staging'] ?? '', /moves from r11 to r12\. .*stays at r12/);
  const latest = byValue['beta-kit/production'] ?? '';
  assert.match(latest, /moves from r13 to r12\./);
  assert.match(latest, /the next publish advances it to the newest release again/);
  assert.match(latest, /not available on this screen yet/);
});

test('with no channel to move, rollback says so and names the target', () => {
  const view = buildOwnerActionsView({ release, items, read: { ...read, channels: [] } });
  assert.equal(view.rollback.options.length, 0);
  assert.match(view.rollback.unavailableText ?? '', /none can be moved to r12/);
});

test('when only the drafts could not be read, restore is unavailable and moving a channel still works', () => {
  // Item 1: the checksum comes from the review's read. Its integrity failure must not take the channel moves with it.
  const view = buildOwnerActionsView({
    release,
    items,
    read: { ...read, draftSetChecksum: null, draftsIntegrityCode: 'BLOB_CHECKSUM' },
  });
  assert.equal(view.restore.expectedDraftSetChecksum, null);
  assert.equal(view.restore.unavailableText, RESTORE_UNAVAILABLE_TEXT);
  assert.deepEqual(view.restore.lines, []);
  assert.deepEqual(
    view.rollback.options.map((option) => option.value),
    ['alpha/preview', 'alpha/staging', 'beta-kit/production'],
  );
  assert.equal(view.rollback.unavailableText, null, 'the channels were read, so they are not said to be unreadable');
});

test('the channels-unreadable text is only for a failed channel read', () => {
  const view = buildOwnerActionsView({ release, items, read: null });
  assert.equal(view.rollback.unavailableText, ROLLBACK_UNAVAILABLE_TEXT);
  assert.match(ROLLBACK_UNAVAILABLE_TEXT, /^The channels could not be read, so moving a channel is not available/);
});

test('restore names every non-archived scope: overwritten when the release holds it, emptied when it does not', () => {
  const { restore } = buildOwnerActionsView({ release, items, read });
  assert.deepEqual(
    restore.lines.map((line) => [line.scope, line.effect]),
    [
      ['Shared', 'Overwritten with the r12 values.'],
      ['alpha', 'Overwritten with the r12 values.'],
      ['beta-kit', 'Emptied: r12 holds no values for it.'],
    ],
    'shared first, then active projects by key; the archived scope is not a line',
  );
  assert.equal(restore.expectedDraftSetChecksum, 'c'.repeat(64));
  assert.equal(restore.unavailableText, null);
});

test('restore names the orphan names a restored document drops, and nothing for a clean one', () => {
  const { restore } = buildOwnerActionsView({ release, items, read });
  const byScope = Object.fromEntries(restore.lines.map((line) => [line.scope, line.dropped]));
  assert.equal(byScope.alpha, 'Not carried over: builder-gone (not in this package).');
  assert.equal(byScope.Shared, null);
});

test('restore says which archived projects are not restored', () => {
  const { restore } = buildOwnerActionsView({ release, items, read });
  assert.equal(restore.archivedText, 'Not restored, because archived: gamma.');
  assert.equal(
    buildOwnerActionsView({ release, items, read: { ...read, projects: [{ key: 'alpha', status: 'active' }] } }).restore
      .archivedText,
    null,
  );
});

test('the release detail carries the owner actions for the owner only', () => {
  const detail = {
    id: 'rel-12',
    seq: 12,
    createdAt: new Date('2026-12-25T10:00:00Z'),
    minPackage: '0.2.0',
    itemCount: 3,
    sizeBytes: 100,
    channels: [],
    notes: null,
    checksum: 'a'.repeat(64),
    createdById: 'm-owner',
    items: [],
  };
  const actions: OwnerActionsView = buildOwnerActionsView({ release, items, read });
  const owner = buildReleaseDetailView(detail, { owner: true, choices: null, compareEmpty: false, actions });
  assert.equal(owner.actions, actions);
  const member = buildReleaseDetailView(
    { ...detail, notes: undefined, checksum: undefined, createdById: undefined },
    { owner: false, choices: null, compareEmpty: false, actions },
  );
  assert.equal(member.actions, null, 'a non-owner never gets the actions, even when they are passed');
  const none = buildReleaseDetailView(detail, { owner: true, choices: null, compareEmpty: false });
  assert.equal(none.actions, null);
});
