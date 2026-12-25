import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { CsrfProvider } from '../src/client/csrf-provider.ts';
import {
  ReviewOwnerOnlyPanel,
  ReviewSampleSection,
  type ReviewSampleView,
  ReviewScreen,
  type ReviewScreenView,
} from '../src/client/review-view.ts';
import { isCurrentNavPath, StudioNav } from '../src/client/studio-shell.ts';

// S5 U1: the read-only review markup. Owner panel, one h1, the framed tables, escaping, and no controls.

function view(overrides: Partial<ReviewScreenView> = {}): ReviewScreenView {
  return {
    latest: 'Latest release r12.',
    next: 'The next release is r13.',
    size: '2 items, 2.0 KiB.',
    noChanges: null,
    changes: [{ item: 'tokens/default', scope: 'Shared', change: 'Changed', revision: 'revision 3', revert: null }],
    diffEmpty: 'No token value differs from the latest release.',
    diff: [{ scope: 'Shared', token: 'builder-accent', mode: 'Light', before: '#aa0000', after: '#bb0000' }],
    blocking: [],
    warnings: [],
    publishNote: 'No blocking issues. Publishing is not available in this view yet.',
    channels: [{ channel: 'lil-p production', now: 'r12', moves: 'r13' }],
    sample: null,
    actions: null,
    ...overrides,
  };
}

// S5 U2: the owner's view carries actions. Its controls call useApiFetch, so the render sits inside the provider.
function ownerView(overrides: Partial<ReviewScreenView> = {}): ReviewScreenView {
  return view({
    changes: [
      {
        item: 'tokens/default',
        scope: 'Shared',
        change: 'Changed',
        revision: 'revision 3',
        revert: {
          scopeKey: null,
          expectedRevision: 3,
          effect: 'The draft takes the values of r12. Nothing is published.',
        },
      },
    ],
    actions: {
      nextSeq: 13,
      draftSetChecksum: 'a1'.repeat(32),
      suggestedNotes: 'Token changes in Shared.',
      disabledReason: null,
    },
    ...overrides,
  });
}

function renderOwner(screen: ReviewScreenView): string {
  return renderToStaticMarkup(
    createElement(CsrfProvider, { initialToken: 'csrf-token' }, createElement(ReviewScreen, { view: screen })),
  );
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
  for (const name of ['Changed items', 'Token value changes', 'Channel pointers']) {
    assert.match(html, new RegExp(`class="studio-table-frame" role="region" tabindex="0" aria-label="${name}"`));
  }
  assert.doesNotMatch(html, /aria-label="Live channels"/, 'the channel table region must not repeat the section heading');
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
      view: view({ changes: [{ item: 'tokens/<img src=x onerror=alert(1)>', scope: 'Shared', change: 'Added', revision: 'revision 1', revert: null }] }),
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
          { item: 'tokens/default', scope: 'Shared', change: 'Changed', revision: 'revision 3', revert: null },
          { item: 'tokens/default', scope: 'lil-p', change: 'Added', revision: 'revision 1', revert: null },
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

function sampleView(overrides: Partial<ReviewSampleView> = {}): ReviewSampleView {
  return {
    label: 'lil.p (lil-p)',
    scopes: [
      { label: 'Shared', href: '/review?scope=shared', current: false },
      { label: 'lil.p (lil-p)', href: '/review?scope=lil-p', current: true },
    ],
    beforeNote: 'Before: the latest release, r12.',
    afterNote: 'After: the next release, r13.',
    before: { css: '.cms-core.studio-review-before{--builder-accent:#cc0000}', scopeClass: 'studio-review-before' },
    after: { css: '.cms-core.studio-review-after{--builder-accent:#aa0000}', scopeClass: 'studio-review-after' },
    colorNames: ['builder-accent'],
    ...overrides,
  };
}

test('review sample: the scope links name the scope and mark the current one', () => {
  const html = renderToStaticMarkup(createElement(ReviewScreen, { view: view({ sample: sampleView() }) }));
  assert.match(html, /<nav aria-label="Sample scope">/);
  assert.match(html, /<a href="\/review\?scope=shared" style="[^"]*">Shared<\/a>/);
  assert.match(html, /<a href="\/review\?scope=lil-p" style="[^"]*" aria-current="true">lil\.p \(lil-p\)<\/a>/);
});

test('review sample: the Before and After toggle starts on After, and the shown side carries its own scoped style', () => {
  const html = renderToStaticMarkup(createElement(ReviewScreen, { view: view({ sample: sampleView() }) }));
  assert.match(html, /<button type="button" aria-pressed="false"[^>]*>Before<\/button>/);
  assert.match(html, /<button type="button" aria-pressed="true"[^>]*>After<\/button>/);
  assert.match(html, /<style>\.cms-core\.studio-review-after\{--builder-accent:#aa0000\}<\/style>/);
  assert.doesNotMatch(html, /studio-review-before/, 'the hidden side is not rendered');
});

test('review sample: the before side renders its own style, with a named region and the description', () => {
  const html = renderToStaticMarkup(
    createElement(ReviewSampleSection, { sample: sampleView(), side: 'before', onSide: () => undefined, id: 'test' }),
  );
  assert.match(html, /<button type="button" aria-pressed="true"[^>]*>Before<\/button>/);
  assert.match(html, /<style>\.cms-core\.studio-review-before\{--builder-accent:#cc0000\}<\/style>/);
  assert.match(html, /class="studio-table-frame" role="region" tabindex="0" aria-label="Before and after sample"/);
  assert.doesNotMatch(html, /aria-label="Preview sample"/);
  assert.match(html, /Sample contents: headings/);
  assert.match(html, /Before: the latest release, r12\./);
  assert.match(html, /After: the next release, r13\./);
});

test('review sample: a side that cannot be scoped shows the unavailable notice and no sample', () => {
  const html = renderToStaticMarkup(
    createElement(ReviewSampleSection, {
      sample: sampleView({ after: { css: null, scopeClass: 'studio-review-after' } }),
      side: 'after',
      onSide: () => undefined,
      id: 'test',
    }),
  );
  assert.match(html, /<p role="status"[^>]*>Preview is not available\. The values could not be shown here\.<\/p>/);
  assert.doesNotMatch(html, /<style>|studio-review-after/);
});

test('review sample: it sits after the value diff and before the checks, and is absent without a sample', () => {
  const html = renderToStaticMarkup(createElement(ReviewScreen, { view: view({ sample: sampleView() }) }));
  const diff = html.indexOf('Value changes');
  const sample = html.indexOf('>Before and after<');
  const checks = html.indexOf('>Checks<');
  assert.ok(diff !== -1 && diff < sample && sample < checks, 'diff, then sample, then checks');
  const none = renderToStaticMarkup(createElement(ReviewScreen, { view: view() }));
  assert.doesNotMatch(none, /Sample scope|Before and after/);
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

test('review actions (owner): the Publish trigger names the next release and opens a dialog, not a form', () => {
  const html = renderOwner(ownerView());
  assert.match(html, /<button type="button"[^>]*>Publish r13<\/button>/);
  assert.match(html, /<dialog[^>]*aria-labelledby="[^"]+"/);
  assert.doesNotMatch(html, /<form/);
  assert.match(html, /<h2 id="[^"]+"[^>]*>Publish r13\?<\/h2>/);
  assert.match(html, /Release notes \(optional\)/);
  // No maxLength: the browser counts UTF-16 units, the server counts characters. The client check counts characters.
  assert.match(html, /<textarea(?![^>]*maxLength)[^>]*>Token changes in Shared\.<\/textarea>/);
});

test('review actions (owner): the checksum is sent by the dialog, not shown as text on the page', () => {
  const html = renderOwner(ownerView());
  assert.doesNotMatch(html, new RegExp('a1'.repeat(32)), 'the checksum stays in the controls, out of the text');
});

test('review actions (owner): the Revert column appears, with a Revert button named for its row', () => {
  const html = renderOwner(ownerView());
  assert.match(html, /<th scope="col"[^>]*>Revert<\/th>/);
  assert.match(html, /<button type="button" aria-label="Revert tokens\/default in Shared"[^>]*>Revert<\/button>/);
});

test('review actions (owner): a row with no revert says so in text, and publish is off with its reason', () => {
  const html = renderOwner(
    ownerView({
      changes: [{ item: 'tokens/default', scope: 'Shared', change: 'Added', revision: 'revision 1', revert: null }],
      actions: { nextSeq: 1, draftSetChecksum: 'a1'.repeat(32), suggestedNotes: '', disabledReason: 'Publishing is blocked until the blocking issues are fixed.' },
    }),
  );
  assert.match(html, /No release to revert to yet\./);
  assert.match(html, /aria-disabled="true"/);
  assert.match(html, /Publishing is blocked until the blocking issues are fixed\./);
});

test('review actions (owner): the Back to editing link goes to the tokens page', () => {
  const html = renderOwner(ownerView());
  assert.match(html, /<a href="\/tokens"[^>]*>Back to editing<\/a>/);
});

test('review actions (owner): the Changes heading is the focus target, focusable from script, and keeps its id', () => {
  const html = renderOwner(ownerView());
  assert.match(html, /<h2 id="review-changes-heading" tabindex="-1">Changes<\/h2>/);
});

// The focus rule for a refresh that removes a row (its open dialog or its trigger goes with it). The harness has no DOM,
// so these assertions read the screen's source: the rule runs in ReviewScreen's effect after every view change, and the
// heading it focuses is the one the section renders with a ref. Removing the wiring fails them.
test('review screen: the focus rule runs in the screen after every view change and after each held outcome', () => {
  const source = readFileSync(new URL('../src/client/review-view.ts', import.meta.url), 'utf8');
  assert.match(
    source,
    /useEffect\(\(\) => \{[\s\S]*?focusMovesToChanges\(\{[\s\S]*?\}\);[\s\S]*?if \(moves\) headingRef\.current\?\.focus\(\);[\s\S]*?\}, \[view, outcome\]\);/,
    'the decision and the heading focus run in the effect keyed on [view, outcome]',
  );
  assert.match(source, /const \[outcome, dispatchOutcome\] = useReducer\(revertOutcomeAfter, null\);/);
  assert.match(source, /publishSection\(view, onChanged, \(\) => dispatchOutcome\(\{ type: 'published' \}\)\)/, 'a successful publish clears the held outcome');
  assert.match(source, /\], headingRef\);/, 'the Changes section takes the heading ref');
  assert.match(source, /tabIndex: -1 \}/, 'the ref-carrying heading is focusable from script');
});

test('review actions: a read-only view never shows a publish or revert control', () => {
  const html = renderToStaticMarkup(createElement(ReviewScreen, { view: view() }));
  assert.doesNotMatch(html, /Publish r|Revert|Back to editing|dialog/);
});
