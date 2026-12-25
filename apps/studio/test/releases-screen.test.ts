import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ReleaseDetail, ReleaseDiff, ReleaseListPage, ReleaseSummary } from '../src/server/releases/read-releases.ts';
import {
  buildReleaseCompareView,
  buildReleaseDetailView,
  buildReleasesListView,
  buildReleasesMessageView,
  channelsText,
  releasesHref,
  whenText,
} from '../src/server/releases/releases-screen.ts';

// S5 U3: the text the Release history screen shows, built from the P10 reads. The owner-only fields must never
// reach a non-owner view, and every count is the one the read computed after its visibility filter.

const created = new Date('2026-12-25T14:10:00.000Z');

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
    checksum: 'a'.repeat(64),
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

test('list, owner: notes and the next page link are shown; the older link carries the next cursor', () => {
  const view = buildReleasesListView(page([summary(13), summary(12)], 12), { owner: true, cursor: null });
  assert.equal(view.kind, 'list');
  assert.equal(view.owner, true);
  assert.equal(view.rows[0]?.label, 'r13');
  assert.equal(view.rows[0]?.notes, 'Change tone');
  assert.equal(view.rows[0]?.items, '2 items');
  assert.equal(view.rows[0]?.openHref, '/releases?release=rel-13');
  assert.equal(view.olderHref, '/releases?cursor=12');
  assert.equal(view.newestHref, null, 'the first page has no newest link');
  assert.equal(view.emptyText, null);
  assert.deepEqual(view.options, [
    { value: 'rel-13', label: 'r13' },
    { value: 'rel-12', label: 'r12' },
  ]);
});

test('list, non-owner: no notes reach the view, even when the read returned some', () => {
  const view = buildReleasesListView(page([summary(5, { notes: 'secret note', checksum: undefined, createdById: undefined })], null), {
    owner: false,
    cursor: null,
  });
  assert.equal(view.rows[0]?.notes, null);
  assert.equal(JSON.stringify(view).includes('secret note'), false);
});

test('list: no releases is the truthful empty state on the first page only', () => {
  const first = buildReleasesListView(page([], null), { owner: true, cursor: null });
  assert.equal(first.emptyText, 'No releases yet. Nothing has been published.');
  assert.equal(first.rows.length, 0);
});

test('list: a later page with nothing on it has no empty text and offers the newest link', () => {
  const view = buildReleasesListView(page([], null), { owner: true, cursor: 3 });
  assert.equal(view.emptyText, null);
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
  const view = buildReleaseDetailView(detail, { owner: true, options: [] });
  assert.equal(view.heading, 'Release r12');
  assert.ok(view.chips.some((chip) => chip.label === 'Checksum' && chip.value === 'a'.repeat(64)));
  assert.equal(view.notes, 'Change tone');
  assert.deepEqual(view.items, [
    { item: 'tokens/default', scope: 'Shared', values: '2 token names' },
    { item: 'tokens/default', scope: 'lil-p', values: '0 token names' },
  ]);
  assert.equal(view.itemsEmptyText, null);
});

test('detail, non-owner: no checksum chip and no notes', () => {
  const view = buildReleaseDetailView(
    { ...detail, notes: 'secret', checksum: undefined, createdById: undefined, items: [detail.items[0]!] },
    { owner: false, options: [] },
  );
  assert.equal(view.chips.some((chip) => chip.label === 'Checksum'), false);
  assert.equal(view.notes, null);
  assert.equal(JSON.stringify(view).includes('secret'), false);
});

test('detail: a release with no visible items says so', () => {
  const view = buildReleaseDetailView({ ...detail, items: [] }, { owner: false, options: [] });
  assert.equal(view.itemsEmptyText, 'No items in this release that you can see.');
});

test('detail: a doc without a values object is "Unreadable", never zero', () => {
  const view = buildReleaseDetailView(
    { ...detail, items: [{ kind: 'tokens', scope: 'shared', key: 'default', doc: null }] },
    { owner: true, options: [] },
  );
  assert.equal(view.items[0]?.values, 'Unreadable');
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

test('compare: the summary names both releases and the changed count, and the rows show Not set and Removed', () => {
  const view = buildReleaseCompareView(diff, { owner: true, options: [] });
  assert.equal(view.summary, 'From r11 to r12: 1 item changed.');
  assert.equal(view.from, 'rel-11');
  assert.equal(view.to, 'rel-12');
  assert.deepEqual(view.rows, [
    { item: 'default', scope: 'Shared', token: 'builder-accent', mode: 'Light', before: '#aa0000', after: 'Removed' },
    { item: 'default', scope: 'Shared', token: 'builder-accent', mode: 'Dark', before: 'Not set', after: '#ff8888' },
  ]);
  assert.equal(view.emptyText, null);
});

test('compare, non-owner: the summary says only visible items are counted', () => {
  const view = buildReleaseCompareView(diff, { owner: false, options: [] });
  assert.match(view.summary, /Only the items you can see are counted\.$/);
});

test('compare: no differing value is said in words, not an empty table', () => {
  const view = buildReleaseCompareView({ ...diff, changedItems: 0, rows: [] }, { owner: true, options: [] });
  assert.equal(view.emptyText, 'No token value differs between r11 and r12.');
  assert.equal(view.rows.length, 0);
  const nonOwner = buildReleaseCompareView({ ...diff, changedItems: 0, rows: [] }, { owner: false, options: [] });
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
