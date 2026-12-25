import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ReleaseDetail, ReleaseDiff, ReleaseListPage, ReleaseSummary } from '../src/server/releases/read-releases.ts';
import {
  buildCompareChoices,
  buildReleaseCompareView,
  buildReleaseDetailView,
  buildReleasesListView,
  buildReleasesMessageView,
  channelsText,
  CHOICES_UNAVAILABLE_TEXT,
  releasesHref,
  whenText,
} from '../src/server/releases/releases-screen.ts';

// S5 U3: the text the Release history screen shows, built from the P10 reads. The owner-only fields must never reach
// a non-owner view, every count is the one the read computed after its visibility filter, and a comparison reads
// oldest to newest whichever release the path named.

const created = new Date('2026-12-25T14:10:00.000Z');
const CHECKSUM = 'b'.repeat(64);

function summary(seq: number, overrides: Partial<ReleaseSummary> = {}): ReleaseSummary {
  return {
    id: `rel-${seq}`,
    seq,
    createdAt: created,
    minPackage: '0.2.0',
    itemCount: 2,
    sizeBytes: 2048,
    channels: [],
    notes: 'Change tone',
    checksum: CHECKSUM,
    createdById: 'member-owner-1',
    ...overrides,
  };
}

const page = (releases: ReleaseSummary[], nextCursor: number | null): ReleaseListPage => ({ releases, nextCursor });

test('when: the time is shown in ICT (UTC+7), so 14:10 UTC reads as 21:10', () => {
  assert.match(whenText(created), /21:10/);
});

test('href: the screen links carry only the parameters they are given', () => {
  assert.equal(releasesHref(), '/releases');
  assert.equal(releasesHref({ cursor: 20 }), '/releases?cursor=20');
  assert.equal(releasesHref({ release: 'rel-1', compare: 'rel-2' }), '/releases?release=rel-1&compare=rel-2');
});

test('channels: each channel names its project, name and policy; none is "None"', () => {
  assert.equal(channelsText([]), 'None');
  assert.equal(
    channelsText([
      { projectKey: 'lil-p', name: 'production', policy: 'latest' },
      { projectKey: 'site-hai', name: 'production', policy: 'pinned' },
    ]),
    'lil-p production (latest); site-hai production (pinned)',
  );
});

test('choices, list page with two releases: the note names them, both are offered, and the form is shown', () => {
  const choices = buildCompareChoices(page([summary(13), summary(12)], null), { exclude: null, onPage: true });
  assert.equal(choices.note, 'Choices are the 2 releases on this page.');
  assert.deepEqual(choices.options, [
    { value: 'rel-13', label: 'r13' },
    { value: 'rel-12', label: 'r12' },
  ]);
  assert.equal(choices.unavailableText, null);
});

test('choices, list page with one release: the note says so and the form is replaced by the reason', () => {
  const choices = buildCompareChoices(page([summary(13)], null), { exclude: null, onPage: true });
  assert.equal(choices.note, 'There is one release on this page.');
  assert.equal(choices.unavailableText, 'Comparing needs at least two releases on this page.');
});

test('choices, list page with older releases beyond it: the note says they cannot be picked here', () => {
  const choices = buildCompareChoices(page([summary(13), summary(12)], 12), { exclude: null, onPage: true });
  assert.equal(choices.note, 'Choices are the 2 releases on this page. Older releases cannot be picked here.');
});

test('choices, detail: the release itself is not offered, and it names the newest page', () => {
  const releases = Array.from({ length: 20 }, (_, index) => summary(20 - index));
  const choices = buildCompareChoices(page(releases, 1), { exclude: 'rel-20', onPage: false });
  assert.equal(choices.note, 'Choices are the newest 20 releases. Older releases cannot be picked here.');
  assert.equal(choices.options.length, 19);
  assert.equal(choices.options.some((option) => option.value === 'rel-20'), false);
  assert.equal(choices.unavailableText, null);
});

test('choices, detail of the only release: there is no other release to compare with', () => {
  const choices = buildCompareChoices(page([summary(12)], null), { exclude: 'rel-12', onPage: false });
  assert.deepEqual(choices.options, []);
  assert.equal(choices.note, 'There is one release to choose from.');
  assert.equal(choices.unavailableText, 'There is no other release to compare with.');
});

test('choices, no releases at all: the note says there is nothing to choose from', () => {
  const choices = buildCompareChoices(page([], null), { exclude: null, onPage: true });
  assert.equal(choices.note, 'There are no releases on this page to choose from.');
  assert.equal(choices.unavailableText, 'Comparing needs at least two releases on this page.');
});

test('choices, when the page could not be read: the reason replaces the form, and nothing is offered', () => {
  const choices = buildCompareChoices(null, { exclude: 'rel-12', onPage: false });
  assert.deepEqual(choices.options, []);
  assert.equal(choices.note, CHOICES_UNAVAILABLE_TEXT);
  assert.equal(choices.unavailableText, CHOICES_UNAVAILABLE_TEXT);
});

test('list: rows, the older link carries the next cursor, and the newest link is absent on the first page', () => {
  const view = buildReleasesListView(page([summary(13), summary(12)], 12), { owner: true, cursor: null });
  assert.equal(view.kind, 'list');
  assert.equal(view.rows[0]?.label, 'r13');
  assert.equal(view.rows[0]?.notes, 'Change tone');
  assert.equal(view.rows[0]?.items, '2 items');
  assert.equal(view.rows[0]?.openHref, '/releases?release=rel-13');
  assert.equal(view.olderHref, '/releases?cursor=12');
  assert.equal(view.newestHref, null);
  assert.equal(view.emptyText, null);
});

test('list, owner against non-owner: notes reach the owner view only, even when the read returned them', () => {
  const releases = [summary(5, { notes: 'secret note', checksum: CHECKSUM, createdById: 'member-owner-1' })];
  const asOwner = buildReleasesListView(page(releases, null), { owner: true, cursor: null });
  const asMember = buildReleasesListView(page(releases, null), { owner: false, cursor: null });
  assert.equal(asOwner.rows[0]?.notes, 'secret note');
  assert.equal(asMember.rows[0]?.notes, null);
  assert.equal(JSON.stringify(asMember).includes('secret note'), false);
  assert.equal(JSON.stringify(asMember).includes(CHECKSUM), false);
});

test('list: no releases is the truthful empty state on the first page', () => {
  const view = buildReleasesListView(page([], null), { owner: true, cursor: null });
  assert.equal(view.emptyText, 'No releases yet. Nothing has been published.');
  assert.equal(view.rows.length, 0);
});

test('list: a later page with nothing on it says there are no older releases, and offers the newest link', () => {
  const view = buildReleasesListView(page([], null), { owner: true, cursor: 3 });
  assert.equal(view.emptyText, 'There are no older releases.');
  assert.equal(view.newestHref, '/releases');
});

const detail: ReleaseDetail = {
  ...summary(12),
  items: [
    { kind: 'tokens', scope: 'shared', key: 'default', doc: { schemaVersion: 1, values: { a: { light: '#000' }, b: { light: '#fff' } } } },
    { kind: 'tokens', scope: 'lil-p', key: 'default', doc: { schemaVersion: 1, values: {} } },
  ],
};

test('detail, owner: the checksum chip, notes, and token name counts per item', () => {
  const view = buildReleaseDetailView(detail, { owner: true, choices: page([summary(12)], null), compareEmpty: false });
  assert.equal(view.heading, 'Release r12');
  assert.ok(view.chips.some((chip) => chip.label === 'Checksum' && chip.value === CHECKSUM));
  assert.equal(view.notes, 'Change tone');
  assert.deepEqual(view.items, [
    { item: 'tokens/default', scope: 'Shared', values: '2 token names' },
    { item: 'tokens/default', scope: 'lil-p', values: '0 token names' },
  ]);
  assert.equal(view.compareNotice, null);
});

test('detail, non-owner: the read carried a checksum and notes, and neither reaches the view', () => {
  // The fixture carries the owner-only fields on purpose: a view that forwarded them would fail here.
  const view = buildReleaseDetailView(
    { ...detail, notes: 'secret', checksum: CHECKSUM, items: [detail.items[0]!] },
    { owner: false, choices: page([summary(12)], null), compareEmpty: false },
  );
  assert.equal(view.chips.some((chip) => chip.label === 'Checksum'), false);
  assert.equal(view.notes, null);
  const json = JSON.stringify(view);
  assert.equal(json.includes(CHECKSUM), false);
  assert.equal(json.includes('secret'), false);
});

test('detail: a release with no visible items says so', () => {
  const view = buildReleaseDetailView(
    { ...detail, items: [] },
    { owner: false, choices: null, compareEmpty: false },
  );
  assert.equal(view.itemsEmptyText, 'No items in this release that you can see.');
});

test('detail: a doc without a values object is "Unreadable", never zero', () => {
  const view = buildReleaseDetailView(
    { ...detail, items: [{ kind: 'tokens', scope: 'shared', key: 'default', doc: null }] },
    { owner: true, choices: null, compareEmpty: false },
  );
  assert.equal(view.items[0]?.values, 'Unreadable');
});

test('detail: an empty compare value shows the choose-a-release notice', () => {
  const view = buildReleaseDetailView(detail, { owner: true, choices: page([summary(12)], null), compareEmpty: true });
  assert.equal(view.compareNotice, 'Choose a release to compare with.');
});

test('detail: when the choices could not be read, the release still shows and the form is replaced by the reason', () => {
  const view = buildReleaseDetailView(detail, { owner: true, choices: null, compareEmpty: false });
  assert.equal(view.heading, 'Release r12');
  assert.equal(view.items.length, 2);
  assert.equal(view.compare.unavailableText, CHOICES_UNAVAILABLE_TEXT);
});

const diff: ReleaseDiff = {
  before: { id: 'rel-11', seq: 11 },
  after: { id: 'rel-12', seq: 12 },
  changedItems: 1,
  rows: [
    { scope: 'shared', key: 'default', name: 'builder-accent', mode: 'light', before: '#aa0000', after: null },
    { scope: 'shared', key: 'default', name: 'builder-accent', mode: 'dark', before: null, after: '#ff8888' },
  ],
};

test('compare, already oldest to newest: the summary, the column labels, and the rows read as the diff gives them', () => {
  const view = buildReleaseCompareView(diff, { owner: true, choices: page([summary(12), summary(11)], null) });
  assert.equal(view.summary, 'From r11 to r12: 1 item changed.');
  assert.equal(view.beforeLabel, 'r11');
  assert.equal(view.afterLabel, 'r12');
  assert.equal(view.from, 'rel-11');
  assert.equal(view.to, 'rel-12');
  assert.deepEqual(view.rows, [
    { item: 'default', scope: 'Shared', token: 'builder-accent', mode: 'Light', before: '#aa0000', after: 'Removed' },
    { item: 'default', scope: 'Shared', token: 'builder-accent', mode: 'Dark', before: 'Not set', after: '#ff8888' },
  ]);
  assert.equal(view.emptyText, null);
});

test('compare, started from the newer release: the pair is still oldest to newest, with the rows turned to match', () => {
  const reversed: ReleaseDiff = { before: { id: 'rel-12', seq: 12 }, after: { id: 'rel-11', seq: 11 }, changedItems: 1, rows: diff.rows };
  const view = buildReleaseCompareView(reversed, { owner: true, choices: page([summary(12), summary(11)], null) });
  assert.equal(view.summary, 'From r11 to r12: 1 item changed.');
  assert.equal(view.beforeLabel, 'r11');
  assert.equal(view.afterLabel, 'r12');
  assert.equal(view.from, 'rel-11');
  assert.equal(view.to, 'rel-12');
  // The newer release (path) had #aa0000 and the older had none, so the older side reads Not set and the newer reads #aa0000.
  assert.deepEqual(view.rows[0], {
    item: 'default',
    scope: 'Shared',
    token: 'builder-accent',
    mode: 'Light',
    before: 'Not set',
    after: '#aa0000',
  });
});

test('compare: the choices exclude the older release (the one the form keeps as its first value)', () => {
  const view = buildReleaseCompareView(diff, { owner: true, choices: page([summary(12), summary(11)], null) });
  assert.deepEqual(view.compare.options, [{ value: 'rel-12', label: 'r12' }]);
  assert.equal(view.compare.unavailableText, null);
});

test('compare, non-owner: the summary says only visible items are counted', () => {
  const view = buildReleaseCompareView(diff, { owner: false, choices: null });
  assert.match(view.summary, /Only the items you can see are counted\.$/);
});

test('compare: no differing value is said in words, not an empty table', () => {
  const view = buildReleaseCompareView({ ...diff, changedItems: 0, rows: [] }, { owner: true, choices: null });
  assert.equal(view.emptyText, 'No token value differs between r11 and r12.');
  assert.equal(view.rows.length, 0);
  const nonOwner = buildReleaseCompareView({ ...diff, changedItems: 0, rows: [] }, { owner: false, choices: null });
  assert.equal(nonOwner.emptyText, 'No token value you can see differs between r11 and r12.');
});

test('messages: not-found and not-available name no cause and link back to the list', () => {
  const notFound = buildReleasesMessageView('not-found');
  assert.equal(notFound.kind, 'not-found');
  assert.equal(notFound.backHref, '/releases');
  const notAvailable = buildReleasesMessageView('not-available');
  assert.equal(notAvailable.kind, 'not-available');
  assert.match(notAvailable.message, /assigned to a project/);
});
