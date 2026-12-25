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

test('V2-M5: a mode, side or stage change restarts the frame instead of posting into the loaded document', () => {
  assert.match(SOURCE, /onMode: \(next\) => \{[\s\S]*?restartFrame\(\);\s*\}/);
  assert.match(SOURCE, /onSide: \(next\) => \{[\s\S]*?restartFrame\(\);\s*\}/);
  assert.match(SOURCE, /onStage: \(next\) => \{[\s\S]*?restartFrame\(\);\s*\}/);
  assert.match(SOURCE, /dataRef\.current = data;\s*\n\s*restartFrame\(\);/);
});
