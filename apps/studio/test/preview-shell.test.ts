import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { GET } from '../app/preview/route.ts';

const ROUTE_SOURCE = readFileSync(new URL('../app/preview/route.ts', import.meta.url), 'utf8');

test('V1-S1: GET /preview answers 200 HTML with no data read', async () => {
  const response = GET();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/html/);
  const html = await response.text();
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<main id="sample"/);
});

test('V1-S2: the only script is the external frame script, with no inline code', async () => {
  const html = await GET().text();
  assert.equal((html.match(/<script\b/gi) ?? []).length, 1, 'exactly one script element');
  assert.ok(html.includes('<script src="/preview-frame.js"></script>'));
  assert.equal(html.includes('javascript:'), false);
});

test('V1-S3: no inline style, style attribute or event handler attribute', async () => {
  const html = await GET().text();
  assert.equal(/<style\b/i.test(html), false, 'no <style> element');
  assert.equal(/\sstyle\s*=/i.test(html), false, 'no style attribute');
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'no event handler attribute');
  assert.equal(/<link\b/i.test(html), false, 'no link element');
});

test('V1-S4: the script the shell loads exists in public/', () => {
  assert.equal(existsSync(new URL('../public/preview-frame.js', import.meta.url)), true);
});

test('V1-S5: the route imports nothing (no session, cookie, database or ./release code)', () => {
  assert.equal(/^\s*import\b/m.test(ROUTE_SOURCE), false);
  assert.equal(/\bcookies\b|getStudioSession|defineRoute|@parker2808\/cms-core/.test(ROUTE_SOURCE), false);
});

test('V2-S6: the shell carries the fixed token sample inside main#sample, with classes only and an inert wrapper', async () => {
  const html = await GET().text();
  const main = html.match(/<main id="sample"[^>]*>([\s\S]*)<\/main>/);
  assert.ok(main, 'main#sample has content');
  assert.match(main[1] ?? '', /class="sample-primary"/);
  assert.match(main[1] ?? '', /class="sample-panel"/);
  assert.match(main[1] ?? '', /<div class="sample-stack" inert>/);
  assert.equal(/<a\s/i.test(html), false, 'no anchors in the sample');
  assert.equal(/<form\b/i.test(html), false, 'no form in the sample');
});

test('V2-S7: public/preview-theme.css is a byte copy of the package theme (the defaults the frame needs)', () => {
  const copy = readFileSync(new URL('../public/preview-theme.css', import.meta.url), 'utf8');
  const source = readFileSync(new URL('../../../src/theme/theme.css', import.meta.url), 'utf8');
  assert.equal(copy, source, 'copy the package theme again when src/theme/theme.css changes');
});
