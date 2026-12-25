import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { CsrfProvider } from '../src/client/csrf-provider.ts';
import { DeliveryScreen } from '../src/client/delivery-screen.ts';
import type { DeliveryScreenView } from '../src/client/delivery-view.ts';

const PROJECT: DeliveryScreenView = {
  kind: 'project',
  key: 'lil-p',
  name: 'lil.p',
  archived: false,
  limit: 10,
  activeCount: 1,
  channels: ['production', 'staging'],
  addresses: [
    { channel: 'production', path: '/api/delivery/v1/lil-p/production' },
    { channel: 'staging', path: '/api/delivery/v1/lil-p/staging' },
  ],
  tokens: [
    {
      id: 'tok1',
      label: 'lil.p production',
      prefix: 'cmsd_abcdefgh',
      channel: 'All channels',
      created: '1 Dec 2026, 09:00 UTC',
      lastUsed: '25 Dec 2026, 13:29 UTC',
      packageVersion: '0.2.0',
      active: true,
      revoked: null,
      rotateHint: false,
    },
    {
      id: 'tok2',
      label: 'old',
      prefix: 'cmsd_zyxwvuts',
      channel: 'staging',
      created: '2 Jun 2026, 09:00 UTC',
      lastUsed: 'Never',
      packageVersion: 'Not reported',
      active: true,
      revoked: null,
      rotateHint: true,
    },
  ],
};

function render(view: DeliveryScreenView): string {
  return renderToStaticMarkup(
    createElement(CsrfProvider, {
      initialToken: null,
      children: createElement(DeliveryScreen, { view, onChanged: () => undefined }),
    }),
  );
}

test('project screen: heading, read address, the create trigger and a scrollable token table', () => {
  const html = render(PROJECT);
  assert.match(html, /<h1[^>]*>Delivery · lil\.p<\/h1>/);
  assert.match(html, /Tokens \(2 active of 10\)/);
  assert.match(html, /<code style="[^"]*">GET \/api\/delivery\/v1\/lil-p\/production<\/code>/);
  assert.match(html, /<button type="button"[^>]*>Create token<\/button>/);
  assert.match(html, /<div class="studio-table-frame" role="region" tabindex="0" aria-label="Read tokens, lil\.p">/);
  assert.match(html, /aria-label="Revoke lil\.p production"/);
  assert.match(html, /Older than 180 days: rotate/);
  assert.match(html, /Authorization: Bearer &lt;token&gt;|Authorization: Bearer <token>/);
});

test('project screen: the markup carries prefixes only, no token value and no open dialog', () => {
  const html = render(PROJECT);
  assert.doesNotMatch(html, /cmsd_[0-9A-Za-z]{43}/);
  assert.doesNotMatch(html, /<dialog[^>]* open/);
  assert.doesNotMatch(html, /<form/, 'the create form exists only while the dialog is open');
});

test('project screen: zero tokens shows the first-token prompt and no table', () => {
  const html = render({ ...PROJECT, activeCount: 0, tokens: [] });
  assert.match(html, /No tokens yet\. This project cannot read releases until you create the first token\./);
  assert.doesNotMatch(html, /<table/);
  assert.match(html, /Tokens \(0 active of 10\)/);
});

test('project screen: an archived project says its tokens still work', () => {
  const html = render({ ...PROJECT, archived: true });
  assert.match(html, /This project is archived\. Its tokens still work/);
});

test('owner-only message and chooser render without a token table', () => {
  const denied = render({
    kind: 'message',
    state: 'not-available',
    message: 'Only the workspace owner can manage delivery tokens.',
    backHref: '/',
    backLabel: 'Back to Studio home',
  });
  assert.match(denied, /<p role="status">Only the workspace owner can manage delivery tokens\.<\/p>/);
  assert.doesNotMatch(denied, /<table|Create token/);

  const chooser = render({
    kind: 'chooser',
    projects: [{ key: 'lil-p', name: 'lil.p', archived: false, href: '/delivery?project=lil-p' }],
    next: { href: '/delivery?after=lil-p', label: 'Show the projects after lil-p' },
    firstPageHref: null,
  });
  assert.match(chooser, /<a href="\/delivery\?project=lil-p"/);
  assert.match(chooser, /<a href="\/delivery\?after=lil-p"[^>]*>Show the projects after lil-p<\/a>/);
  assert.doesNotMatch(chooser, /Back to the first projects/);
});

test('layout: the heading and the table cannot widen the page at 430 px; the table scrolls in its own region', () => {
  const html = render(PROJECT);
  assert.match(html, /<h1 tabindex="-1" style="overflow-wrap:anywhere;min-width:0">/);
  assert.match(html, /<table style="min-width:44rem;border-collapse:collapse">/);
  // Dates and prefixes do not wrap; labels and channel names do.
  assert.match(html, /<td style="white-space:nowrap">1 Dec 2026, 09:00 UTC<\/td>/);
  assert.match(html, /<td style="overflow-wrap:anywhere;min-width:0">lil\.p production<\/td>/);
  const section = readFileSync(new URL('../src/client/delivery-screen.ts', import.meta.url), 'utf8');
  assert.match(section, /gridTemplateColumns: 'minmax\(0, 1fr\)'/);
});

test('create dialog: cancel is prevented while busy or while the token is shown, and close is undone there', () => {
  const text = readFileSync(new URL('../src/client/delivery-screen.ts', import.meta.url), 'utf8');
  // The guard that stops an Escape from closing the one-time dialog. Removing it fails this row.
  assert.match(
    text,
    /onCancel: \(event: Event\) => \{\s*if \(createCloseDecision\(create\) === 'reopen'\) event\.preventDefault\(\);\s*\}/,
  );
  assert.match(text, /if \(createCloseDecision\(create\) === 'reopen'\) \{\s*createDialogRef\.current\?\.showModal\(\);\s*return;\s*\}/);
  assert.match(text, /if \(revokeCloseDecision\(revoke\) === 'reopen'\) event\.preventDefault\(\);/);
});

test('revoke dialog focuses Cancel first, never the destructive Revoke button', () => {
  const text = readFileSync(new URL('../src/client/delivery-screen.ts', import.meta.url), 'utf8');
  assert.match(text, /revokeCancelRef\.current\?\.focus\(\);/);
  assert.doesNotMatch(text, /revokeConfirmRef/);
});

test('a one-time token holds the page: beforeunload is armed while shown and the created reply does not refresh the list', () => {
  const text = readFileSync(new URL('../src/client/delivery-screen.ts', import.meta.url), 'utf8');
  assert.match(text, /window\.addEventListener\('beforeunload', onBeforeUnload\);/);
  assert.match(text, /if \(!unloadWarningActive\(create\)\) return;/);
  const created = text.match(/if \(reply\.kind === 'created'\) \{([\s\S]*?)\} else if \(reply\.kind === 'unknown'\)/);
  assert.ok(created, 'the created branch is present');
  assert.doesNotMatch(created[1] ?? '', /onChanged/, 'no refresh while the token is on screen');
  const saved = text.match(/function savedClose\(\): void \{([\s\S]*?)\n {2}\}/);
  assert.match(saved?.[1] ?? '', /onChanged\(\);/, 'Saved, close refreshes the list');
});

test('client sources keep the token out of storage, the URL and logs', () => {
  const sources = [
    '../src/client/delivery-screen.ts',
    '../src/client/delivery-tokens-model.ts',
    '../src/client/delivery-view.ts',
    '../app/(studio)/delivery/delivery-route.tsx',
    '../app/(studio)/delivery/page.tsx',
    '../src/server/projects/delivery-screen.ts',
  ];
  for (const path of sources) {
    const text = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /localStorage|sessionStorage|indexedDB|document\.cookie/, path);
    assert.doesNotMatch(text, /console\.|\blogger\b|writeStructuredLog\(\{[^}]*token/, path);
    assert.doesNotMatch(text, /location\.(search|hash|href)|URLSearchParams|history\.(push|replace)/, path);
  }
});

test('the route wrapper is a use-client module that exports only its component', () => {
  const text = readFileSync(new URL('../app/(studio)/delivery/delivery-route.tsx', import.meta.url), 'utf8');
  assert.match(text, /^'use client';/);
  const exports = text.match(/^export [^\n]*/gm) ?? [];
  assert.deepEqual(exports, ['export function DeliveryRoute({ view }: { view: DeliveryScreenView }): ReactNode {']);
});

test('the create path never auto-resends: the only create call is in submitCreate and it is guarded', () => {
  const text = readFileSync(new URL('../src/client/delivery-screen.ts', import.meta.url), 'utf8');
  assert.equal(text.match(/tokensPath\(view\.key\)/g)?.length, 1);
  assert.match(text, /if \(createBusy\.current\) return;/);
  assert.doesNotMatch(text, /retry|setTimeout/i);
});
