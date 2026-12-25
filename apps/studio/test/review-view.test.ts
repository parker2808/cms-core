import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ReviewOwnerOnlyPanel, ReviewScreen, type ReviewScreenView } from '../src/client/review-view.ts';
import { isCurrentNavPath, StudioNav } from '../src/client/studio-shell.ts';

// S5 U1: the read-only review markup. Owner panel, one h1, the framed tables, escaping, and no controls.

function view(overrides: Partial<ReviewScreenView> = {}): ReviewScreenView {
  return {
    latest: 'Latest release r12.',
    next: 'The next release is r13.',
    size: '2 items, 2.0 KiB.',
    noChanges: null,
    changes: [{ item: 'tokens/default', scope: 'Shared', change: 'Changed', revision: 'revision 3' }],
    diffEmpty: 'No token value differs from the latest release.',
    diff: [{ scope: 'Shared', token: 'builder-accent', mode: 'Light', before: '#aa0000', after: '#bb0000' }],
    blocking: [],
    warnings: [],
    publishNote: 'No blocking issues. Publishing is not available in this view yet.',
    channels: [{ channel: 'lil-p production', now: 'r12', moves: 'r13' }],
    ...overrides,
  };
}

test('review screen: one h1, the latest and next release as text, and the status as role status', () => {
  const html = renderToStaticMarkup(createElement(ReviewScreen, { view: view() }));
  assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1);
  assert.match(html, /<h1>Review and publish<\/h1>/);
  assert.match(html, /<p role="status">Latest release r12\. The next release is r13\.<\/p>/);
  assert.match(html, /<p>2 items, 2\.0 KiB\.<\/p>/);
});

test('review screen: it renders no button, form or input (read only)', () => {
  const html = renderToStaticMarkup(createElement(ReviewScreen, { view: view() }));
  assert.doesNotMatch(html, /<button|<form|<input|<select|<textarea/);
});

test('review screen: each table sits in a named, focusable scrolling frame and names its columns', () => {
  const html = renderToStaticMarkup(createElement(ReviewScreen, { view: view() }));
  for (const name of ['Changed items', 'Token value changes', 'Live channels that move']) {
    assert.match(html, new RegExp(`class="studio-table-frame" role="region" tabindex="0" aria-label="${name}"`));
  }
  assert.match(html, /<th scope="col"[^>]*>Item<\/th>/);
  assert.match(html, /<th scope="col"[^>]*>Before<\/th>/);
  assert.match(html, /<th scope="col"[^>]*>After<\/th>/);
  assert.match(html, /<th scope="col"[^>]*>After publish<\/th>/);
});

test('review screen: empty changes show the notice and no changes table', () => {
  const html = renderToStaticMarkup(
    createElement(ReviewScreen, {
      view: view({
        noChanges: 'Nothing to publish: no draft differs from r12.',
        changes: [],
        diff: [],
        channels: [],
        publishNote: 'Publishing is blocked: there is nothing to publish.',
      }),
    }),
  );
  assert.match(html, /<p role="status">Nothing to publish: no draft differs from r12\.<\/p>/);
  assert.doesNotMatch(html, /aria-label="Changed items"/);
  assert.match(html, /No token value differs from the latest release\./);
  assert.match(html, /No live channel is on the latest pointer\./);
  assert.match(html, /Publishing is blocked: there is nothing to publish\./);
});

test('review screen: blocking and warning issues are listed as text, and the no-issue text shows when empty', () => {
  const html = renderToStaticMarkup(
    createElement(ReviewScreen, {
      view: view({
        blocking: ['lil-p: invalid values: builder-accent.'],
        warnings: ['Shared: names not in this package, so they are not released: builder-old.'],
        publishNote: 'Publishing is blocked until the blocking issues are fixed.',
      }),
    }),
  );
  assert.match(html, /<h3 id="review-blocking-heading">Blocking<\/h3><ul[^>]*><li>lil-p: invalid values: builder-accent\.<\/li><\/ul>/);
  assert.match(html, /<li>Shared: names not in this package, so they are not released: builder-old\.<\/li>/);
  const clear = renderToStaticMarkup(createElement(ReviewScreen, { view: view() }));
  assert.match(clear, /No blocking issues\./);
  assert.match(clear, /No warnings\./);
});

test('review screen: a name with markup is escaped and shown as text', () => {
  const html = renderToStaticMarkup(
    createElement(ReviewScreen, {
      view: view({ changes: [{ item: 'tokens/<img src=x onerror=alert(1)>', scope: 'Shared', change: 'Added', revision: 'revision 1' }] }),
    }),
  );
  assert.doesNotMatch(html, /<img /);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('review screen: the impact text says pinned channels stay, and only latest channels move', () => {
  const html = renderToStaticMarkup(createElement(ReviewScreen, { view: view() }));
  assert.match(html, /Each live channel on the latest pointer moves to the next release when publish succeeds\. Pinned channels stay where they are\./);
  assert.match(html, /<th scope="row"[^>]*>lil-p production<\/th><td[^>]*>r12<\/td><td[^>]*>r13<\/td>/);
});

test('review screen: row headers name scope and mode, so rows are distinct', () => {
  const html = renderToStaticMarkup(
    createElement(ReviewScreen, {
      view: view({
        changes: [
          { item: 'tokens/default', scope: 'Shared', change: 'Changed', revision: 'revision 3' },
          { item: 'tokens/default', scope: 'lil-p', change: 'Added', revision: 'revision 1' },
        ],
        diff: [
          { scope: 'Shared', token: 'builder-accent', mode: 'Light', before: '#aa0000', after: '#bb0000' },
          { scope: 'Shared', token: 'builder-accent', mode: 'Dark', before: 'Not set', after: '#ff8888' },
        ],
      }),
    }),
  );
  assert.match(html, /<th scope="row"[^>]*>tokens\/default, Shared<\/th>/);
  assert.match(html, /<th scope="row"[^>]*>tokens\/default, lil-p<\/th>/);
  assert.match(html, /<th scope="row"[^>]*>builder-accent, Shared, Light<\/th>/);
  assert.match(html, /<th scope="row"[^>]*>builder-accent, Shared, Dark<\/th>/);
});

test('review screen: table cells break only where a word does not fit, never anywhere', () => {
  const html = renderToStaticMarkup(createElement(ReviewScreen, { view: view() }));
  assert.doesNotMatch(html, /<t[dh][^>]*overflow-wrap:anywhere/, 'no table cell may break every word');
  assert.match(html, /<td[^>]*overflow-wrap:break-word/);
  assert.match(html, /<th[^>]*overflow-wrap:break-word/);
});

test('review screen: the frame that holds each table scrolls sideways (global stylesheet rule)', () => {
  const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.studio-table-frame\s*\{[^}]*max-width:\s*100%[^}]*\}/);
  assert.match(css, /\.studio-table-frame\s*\{[^}]*overflow-x:\s*auto[^}]*\}/);
});

test('review screen: the diff shows the view empty notice when no value differs', () => {
  const html = renderToStaticMarkup(
    createElement(ReviewScreen, {
      view: view({ diff: [], diffEmpty: 'No token values to release yet.' }),
    }),
  );
  assert.match(html, /<p>No token values to release yet\.<\/p>/);
  assert.doesNotMatch(html, /aria-label="Token value changes"/);
});

test('owner-only panel: names the owner rule, one h1, and a 44 px link home, with no review data', () => {
  const html = renderToStaticMarkup(createElement(ReviewOwnerOnlyPanel));
  assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1);
  assert.match(html, /<p role="status">Only the workspace owner can review and publish releases\.<\/p>/);
  assert.match(html, /<a href="\/"[^>]*min-height:44px[^>]*>Back to Studio home<\/a>/);
  assert.doesNotMatch(html, /<table|studio-table-frame/);
});

test('studio nav: Review and publish is a 44 px link and is marked current on /review', () => {
  const html = renderToStaticMarkup(createElement(StudioNav, { pathname: '/review' }));
  assert.match(html, /<a href="\/review" aria-current="page" style="[^"]*min-height:44px[^"]*">Review and publish<\/a>/);
  assert.equal(isCurrentNavPath('/review', '/review'), true);
  assert.equal(isCurrentNavPath('/reviews', '/review'), false);
});
