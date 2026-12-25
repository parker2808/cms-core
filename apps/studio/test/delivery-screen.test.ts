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
  assert.match(html, /<code>GET \/api\/delivery\/v1\/lil-p\/production<\/code>/);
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
    more: false,
  });
  assert.match(chooser, /<a href="\/delivery\?project=lil-p"/);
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
