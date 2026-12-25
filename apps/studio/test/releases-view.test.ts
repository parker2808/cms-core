import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ReleasesScreen, type ReleasesScreenView } from '../src/client/releases-view.ts';

// S5 U3: the release history markup. One h1 per view, labelled forms and selects, framed tables that scroll from the
// keyboard, the owner-only column, and escaping of stored text.

const listRow = {
  label: 'r13',
  when: '25 Dec 2026, 21:10',
  whenIso: '2026-12-25T14:10:00.000Z',
  items: '2 items',
  channels: 'lil-p production (latest)',
  notes: '<script>x</script>',
  openHref: '/releases?release=rel-13',
};

const list: ReleasesScreenView = {
  kind: 'list',
  focusKey: 'list:first',
  owner: true,
  rows: [listRow],
  emptyText: null,
  olderHref: '/releases?cursor=13',
  newestHref: null,
  options: [{ value: 'rel-13', label: 'r13' }],
};

function render(view: ReleasesScreenView): string {
  return renderToStaticMarkup(createElement(ReleasesScreen, { view }));
}

test('list: one h1, a labelled history frame, and a keyboard-reachable scroll region', () => {
  const html = render(list);
  assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1);
  assert.match(html, /<h1 tabindex="-1">Releases<\/h1>/);
  assert.match(html, /role="region" tabindex="0" aria-label="Release history, newest first"/);
  assert.match(html, /<caption[^>]*>Release history, newest first<\/caption>/);
});

test('list: the owner sees the notes column, escaped as text', () => {
  const html = render(list);
  assert.match(html, /<th scope="col"[^>]*>Notes<\/th>/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>x<\/script>/);
});

test('list: a non-owner gets no notes column and no notes text', () => {
  const html = render({ ...list, owner: false, rows: [{ ...listRow, notes: null }] });
  assert.doesNotMatch(html, />Notes</);
  assert.doesNotMatch(html, /script/);
});

test('list: compare-two is a GET form to /releases with two labelled selects', () => {
  const html = render(list);
  assert.match(html, /<form [^>]*action="\/releases"[^>]*method="get"/);
  assert.match(html, /<label for="compare-from">Compare from<\/label>/);
  assert.match(html, /<label for="compare-to">Compare to<\/label>/);
  assert.match(html, /<select id="compare-from" name="release"/);
  assert.match(html, /<select id="compare-to" name="compare"/);
});

test('list: the first page has no newest link, and the older link is present', () => {
  const html = render(list);
  assert.doesNotMatch(html, />Newest releases</);
  assert.match(html, /<a href="\/releases\?cursor=13"[^>]*>Older releases<\/a>/);
});

test('list: no releases is a status message, not an empty table', () => {
  const html = render({ ...list, rows: [], emptyText: 'No releases yet. Nothing has been published.', olderHref: null });
  assert.match(html, /<p role="status">No releases yet\. Nothing has been published\.<\/p>/);
  assert.doesNotMatch(html, /<table/);
});

test('detail: one h1 with the release, a compare form that sends this release, and no publish or restore controls', () => {
  const html = render({
    kind: 'detail',
    focusKey: 'detail:rel-13',
    heading: 'Release r13',
    owner: true,
    when: '25 Dec 2026, 21:10',
    whenIso: '2026-12-25T14:10:00.000Z',
    chips: [{ label: 'Items', value: '2 items' }],
    channels: 'None',
    notes: 'Change tone',
    items: [{ item: 'tokens/default', scope: 'Shared', values: '2 token names' }],
    itemsEmptyText: null,
    release: 'rel-13',
    options: [
      { value: 'rel-13', label: 'r13' },
      { value: 'rel-12', label: 'r12' },
    ],
    backHref: '/releases',
  });
  assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1);
  assert.match(html, /<h1 tabindex="-1">Release r13<\/h1>/);
  assert.match(html, /<input type="hidden" name="release" value="rel-13"\/>/);
  assert.match(html, /<option value="rel-12">r12<\/option>/);
  assert.doesNotMatch(html, /<option value="rel-13">/, 'the release is not offered as its own compare choice');
  assert.match(html, /<table/);
  assert.doesNotMatch(html, /Restore|Rollback|Roll back|Download/);
});

test('compare: the summary is a status, the rows are a framed table, and the empty case is words', () => {
  const html = render({
    kind: 'compare',
    focusKey: 'compare:a:b',
    heading: 'Compare releases',
    summary: 'From r11 to r12: 1 item changed.',
    rows: [{ item: 'default', scope: 'Shared', token: 'builder-accent', mode: 'Light', before: '#aa0000', after: 'Removed' }],
    emptyText: null,
    options: [{ value: 'rel-12', label: 'r12' }],
    from: 'rel-11',
    to: 'rel-12',
    backHref: '/releases',
  });
  assert.match(html, /<p role="status">From r11 to r12: 1 item changed\.<\/p>/);
  assert.match(html, /aria-label="Token values that differ"/);
  assert.match(html, /<th scope="col"[^>]*>Before<\/th>/);
  const empty = render({
    kind: 'compare',
    focusKey: 'compare:a:b',
    heading: 'Compare releases',
    summary: 'From r11 to r12: 0 items changed.',
    rows: [],
    emptyText: 'No token value differs between r11 and r12.',
    options: [],
    from: 'rel-11',
    to: 'rel-12',
    backHref: '/releases',
  });
  assert.match(empty, /No token value differs between r11 and r12\./);
  assert.doesNotMatch(empty, /<table/);
});

test('not-found and not-available: one h1, the message as status, and a link back to the list', () => {
  for (const kind of ['not-found', 'not-available'] as const) {
    const html = render({ kind, focusKey: kind, message: 'Nothing here.', backHref: '/releases' });
    assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1);
    assert.match(html, /<p role="status">Nothing here\.<\/p>/);
    assert.match(html, /<a href="\/releases"[^>]*>Back to all releases<\/a>/);
  }
});
