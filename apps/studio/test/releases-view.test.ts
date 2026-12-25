import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ReleasesScreen, type ReleasesScreenView } from '../src/client/releases-view.ts';

// S5 U3: the release history markup. One h1 per view, required and labelled selects, the choice note always shown,
// text in place of a form when no pair can be chosen, framed tables that scroll from the keyboard, the owner-only
// column, release-number column labels, and escaping of stored text.

const listRow = {
  label: 'r13',
  when: '25 Dec 2026, 21:10',
  whenIso: '2026-12-25T14:10:00.000Z',
  items: '2 items',
  channels: 'lil-p production (latest)',
  notes: '<script>x</script>',
  openHref: '/releases?release=rel-13',
};

const twoChoices = {
  options: [
    { value: 'rel-13', label: 'r13' },
    { value: 'rel-12', label: 'r12' },
  ],
  note: 'Choices are the 2 releases on this page.',
  unavailableText: null,
};

const list: ReleasesScreenView = {
  kind: 'list',
  focusKey: 'list:first',
  owner: true,
  rows: [listRow],
  emptyText: null,
  olderHref: '/releases?cursor=13',
  newestHref: null,
  compare: twoChoices,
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

test('list: the choice note is shown, and compare-two is a GET form with two required, labelled selects', () => {
  const html = render(list);
  assert.match(html, /<p style="[^"]*">Choices are the 2 releases on this page\.<\/p>/);
  assert.match(html, /<form [^>]*action="\/releases"[^>]*method="get"/);
  assert.match(html, /<label for="compare-from">Compare from<\/label>/);
  assert.match(html, /<label for="compare-to">Compare to<\/label>/);
  assert.match(html, /<select id="compare-from" name="release" required=""/);
  assert.match(html, /<select id="compare-to" name="compare" required=""/);
});

test('list: with fewer than two releases the form is not shown; the reason is, with the note', () => {
  const html = render({
    ...list,
    rows: [listRow],
    compare: {
      options: [{ value: 'rel-13', label: 'r13' }],
      note: 'Choices are the 1 release on this page.',
      unavailableText: 'Comparing needs at least two releases on this page.',
    },
  });
  assert.match(html, /Choices are the 1 release on this page\./);
  assert.match(html, /<p>Comparing needs at least two releases on this page\.<\/p>/);
  assert.doesNotMatch(html, /<form/);
  assert.doesNotMatch(html, /<select/);
});

test('list: when the choices could not load, the release table still shows, with the reason and no form', () => {
  const unavailable = 'The release choices could not load, so comparing is not available right now.';
  const html = render({ ...list, compare: { options: [], note: unavailable, unavailableText: unavailable } });
  assert.match(html, /<table/);
  assert.doesNotMatch(html, /<form/);
  // The note and the reason are the same sentence, so it is shown once.
  assert.equal(html.split(unavailable).length - 1, 1);
});

test('list: the first page has no newest link, and the older link is present', () => {
  const html = render(list);
  assert.doesNotMatch(html, />Newest releases</);
  assert.match(html, /<a href="\/releases\?cursor=13"[^>]*>Older releases<\/a>/);
});

test('list: no releases on the first page is a status message, not an empty table', () => {
  const html = render({
    ...list,
    rows: [],
    emptyText: 'No releases yet. Nothing has been published.',
    olderHref: null,
    compare: { options: [], note: 'There are no releases on this page to choose from.', unavailableText: 'Comparing needs at least two releases on this page.' },
  });
  assert.match(html, /<p role="status">No releases yet\. Nothing has been published\.<\/p>/);
  assert.doesNotMatch(html, /<table/);
});

test('list: a later page with nothing on it says there are no older releases, and links back to the newest', () => {
  const html = render({
    ...list,
    rows: [],
    emptyText: 'There are no older releases.',
    olderHref: null,
    newestHref: '/releases',
  });
  assert.match(html, /<p role="status">There are no older releases\.<\/p>/);
  assert.match(html, /<a href="\/releases"[^>]*>Newest releases<\/a>/);
});

test('detail: one h1, a compare form that sends this release and offers the others, and no publish or restore controls', () => {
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
    compare: {
      options: [{ value: 'rel-12', label: 'r12' }],
      note: 'Choices are all 2 releases.',
      unavailableText: null,
    },
    compareNotice: null,
    backHref: '/releases',
  });
  assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1);
  assert.match(html, /<h1 tabindex="-1">Release r13<\/h1>/);
  assert.match(html, /<input type="hidden" name="release" value="rel-13"\/>/);
  assert.match(html, /<select id="compare-with" name="compare" required=""/);
  assert.match(html, /<option value="rel-12">r12<\/option>/);
  assert.doesNotMatch(html, /<option value="rel-13">/, 'the release is not offered as its own compare choice');
  assert.match(html, /<table/);
  assert.doesNotMatch(html, /Restore|Rollback|Roll back|Download/);
});

test('detail: an empty compare shows the choose-a-release notice above the form', () => {
  const html = render({
    kind: 'detail',
    focusKey: 'detail:rel-13',
    heading: 'Release r13',
    owner: false,
    when: '25 Dec 2026, 21:10',
    whenIso: '2026-12-25T14:10:00.000Z',
    chips: [],
    channels: 'None',
    notes: null,
    items: [],
    itemsEmptyText: 'No items in this release that you can see.',
    release: 'rel-13',
    compare: { options: [{ value: 'rel-12', label: 'r12' }], note: 'Choices are all 2 releases.', unavailableText: null },
    compareNotice: 'Choose a release to compare with.',
    backHref: '/releases',
  });
  assert.match(html, /<p role="status">Choose a release to compare with\.<\/p>/);
  assert.match(html, /<form/);
});

test('detail: when the choices could not load, the release shows and the reason replaces the form', () => {
  const reason = 'The release choices could not load, so comparing is not available right now.';
  const html = render({
    kind: 'detail',
    focusKey: 'detail:rel-13',
    heading: 'Release r13',
    owner: true,
    when: '25 Dec 2026, 21:10',
    whenIso: '2026-12-25T14:10:00.000Z',
    chips: [{ label: 'Items', value: '2 items' }],
    channels: 'None',
    notes: null,
    items: [{ item: 'tokens/default', scope: 'Shared', values: '2 token names' }],
    itemsEmptyText: null,
    release: 'rel-13',
    compare: { options: [], note: reason, unavailableText: reason },
    compareNotice: null,
    backHref: '/releases',
  });
  assert.match(html, /<h1 tabindex="-1">Release r13<\/h1>/);
  assert.match(html, /<table/);
  assert.doesNotMatch(html, /<form/);
  assert.match(html, /The release choices could not load/);
});

test('compare: the column headers are the release numbers, the choice note shows, and the table is framed', () => {
  const html = render({
    kind: 'compare',
    focusKey: 'compare:a:b',
    heading: 'Compare releases',
    summary: 'From r11 to r12: 1 item changed.',
    beforeLabel: 'r11',
    afterLabel: 'r12',
    rows: [{ item: 'default', scope: 'Shared', token: 'builder-accent', mode: 'Light', before: '#aa0000', after: 'Removed' }],
    emptyText: null,
    compare: { options: [{ value: 'rel-12', label: 'r12' }], note: 'Choices are all 2 releases.', unavailableText: null },
    from: 'rel-11',
    to: 'rel-12',
    backHref: '/releases',
  });
  assert.match(html, /<p role="status">From r11 to r12: 1 item changed\.<\/p>/);
  assert.match(html, /aria-label="Token values that differ"/);
  assert.match(html, /<th scope="col"[^>]*>r11<\/th>/);
  assert.match(html, /<th scope="col"[^>]*>r12<\/th>/);
  assert.doesNotMatch(html, /<th scope="col"[^>]*>Before<\/th>/);
  assert.match(html, /<input type="hidden" name="release" value="rel-11"\/>/);
});

test('compare: no differing value is words, not an empty table', () => {
  const html = render({
    kind: 'compare',
    focusKey: 'compare:a:b',
    heading: 'Compare releases',
    summary: 'From r11 to r12: 0 items changed.',
    beforeLabel: 'r11',
    afterLabel: 'r12',
    rows: [],
    emptyText: 'No token value differs between r11 and r12.',
    compare: { options: [], note: 'Choices are all 2 releases.', unavailableText: 'There is no other release to compare with.' },
    from: 'rel-11',
    to: 'rel-12',
    backHref: '/releases',
  });
  assert.match(html, /No token value differs between r11 and r12\./);
  assert.doesNotMatch(html, /<table/);
});

test('not-found and not-available: one h1, the message as status, and a link back to the list', () => {
  for (const kind of ['not-found', 'not-available'] as const) {
    const html = render({ kind, focusKey: kind, message: 'Nothing here.', backHref: '/releases' });
    assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1);
    assert.match(html, /<p role="status">Nothing here\.<\/p>/);
    assert.match(html, /<a href="\/releases"[^>]*>Back to all releases<\/a>/);
  }
});
