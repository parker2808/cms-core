import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { PreviewParent, PreviewScreen, type PreviewViewData } from '../src/client/preview-parent.ts';

// S5 V2 (review of #212): the frame must not exist before the parent's message listener is installed. Server markup
// has no frame, and a frame is rendered only once the client has mounted. The harness cannot run effects, so the
// order is checked by rendering the server markup and the screen, and by the order of the calls in the source.

const SOURCE = readFileSync(new URL('../src/client/preview-parent.ts', import.meta.url), 'utf8');

const DATA: PreviewViewData = {
  projectKey: 'demo',
  projectName: 'Demo',
  sharedOnly: false,
  draftRevision: 1,
  draftCss: '',
  release: null,
};

function screen(mounted: boolean) {
  return PreviewScreen({
    data: DATA,
    stage: 'draft',
    side: 'after',
    mode: 'light',
    width: 390,
    frameKey: 0,
    failed: false,
    mounted,
    onStage: () => undefined,
    onSide: () => undefined,
    onMode: () => undefined,
    onWidth: () => undefined,
    onReload: () => undefined,
    onLoad: () => undefined,
    frameRef: { current: null },
    headingId: 'preview-heading',
  });
}

test('V2-M1: server markup has no frame and no sandbox: the frame can only come after mount', () => {
  const html = renderToStaticMarkup(createElement(PreviewParent, { data: DATA }));
  assert.equal(/<iframe\b/.test(html), false, 'no iframe in server markup');
  assert.equal(/sandbox=/.test(html), false, 'no sandbox attribute in server markup');
  assert.match(html, /Loading preview\./);
});

test('V2-M2: once mounted, the frame is the sandboxed /preview document', () => {
  const html = renderToStaticMarkup(screen(true));
  assert.match(html, /<iframe\b[^>]*src="\/preview"/);
  assert.match(html, /<iframe\b[^>]*sandbox="allow-scripts"/);
  assert.equal(/Loading preview\./.test(html), false);
});

test('V2-M7: the frame keeps its width and the focusable region around it scrolls, so the page does not', () => {
  const html = renderToStaticMarkup(screen(true));
  const iframe = html.match(/<iframe\b[^>]*>/)?.[0] ?? '';
  assert.match(iframe, /width:390px/);
  assert.equal(/max-width/.test(iframe), false, 'no max-width clamp on the frame');
  assert.match(html, /role="region"[^>]*tabindex="0"|tabindex="0"[^>]*role="region"/);
  assert.match(html, /overflow-x:auto/);
  assert.match(html, /<h2[^>]*overflow-wrap:anywhere/);
});

test('V2-M3: the source installs the message listener before it marks the parent mounted', () => {
  const listener = SOURCE.indexOf("window.addEventListener('message', onMessage);");
  const mounted = SOURCE.indexOf('setMounted(true);');
  assert.ok(listener > 0, 'listener installed');
  assert.ok(mounted > listener, 'setMounted(true) comes after the listener');
});

test('V2-M4: the frame is rendered only while mounted, and the 3 s timer starts only once mounted', () => {
  assert.match(SOURCE, /props\.mounted\s*\n?\s*\?\s*createElement\('iframe'/);
  assert.match(SOURCE, /if \(!mounted\) return;\s*\n\s*const timer = window\.setTimeout/);
});

/**
 * The source of one handler of the returned props, from its `name: (next) => {` line up to the next property of the
 * same object (a line indented exactly four spaces). Bounded this way, a check cannot match a neighbouring handler.
 */
function handlerBody(name: string): string {
  const start = SOURCE.indexOf(`${name}: (next) => {`);
  assert.ok(start > 0, `${name} handler exists`);
  const next = SOURCE.slice(start + 1).search(/\n {4}\w+: /);
  assert.ok(next > 0, `${name} is followed by another property`);
  return SOURCE.slice(start, start + 1 + next);
}

test('V2-M5: a mode, side or stage change restarts the frame instead of posting into the loaded document', () => {
  for (const name of ['onStage', 'onSide', 'onMode']) {
    const body = handlerBody(name);
    assert.match(body, /\bif \(next === /, `${name} ignores an unchanged value`);
    assert.match(body, /\brestartFrame\(\);/, `${name} restarts the frame`);
  }
  assert.match(SOURCE, /\n {4}onWidth: setWidth,\n/, 'width is a style change: it sets state and does not restart');
  assert.match(SOURCE, /dataRef\.current = data;\s*\n\s*restartFrame\(\);/);
});

test('V2-M6: each handler body is bounded to itself (the extraction stops at the next property)', () => {
  const stage = handlerBody('onStage');
  assert.equal(stage.includes('onSide'), false, 'onStage does not run into onSide');
  assert.equal(stage.includes('setStage(next)'), true);
  assert.equal(handlerBody('onMode').includes('setMode(next)'), true);
  assert.equal(handlerBody('onSide').includes('setSide(next)'), true);
});
