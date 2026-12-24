import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  PREVIEW_MAX_CSS_LENGTH,
  PREVIEW_MESSAGE_CHANNEL,
  previewAppliedSchema,
  previewFromFrameSchema,
  previewReadySchema,
  previewRenderSchema,
} from '../src/client/preview-message.ts';

const NONCE = 'abcdefghijklmnop';

function render(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { channel: PREVIEW_MESSAGE_CHANNEL, type: 'render', nonce: NONCE, mode: 'light', css: '.a{}', ...overrides };
}

test('V1-M1: a valid render, a ready and an applied are accepted', () => {
  assert.equal(previewRenderSchema.safeParse(render()).success, true);
  assert.equal(previewReadySchema.safeParse({ channel: PREVIEW_MESSAGE_CHANNEL, type: 'ready' }).success, true);
  assert.equal(
    previewAppliedSchema.safeParse({ channel: PREVIEW_MESSAGE_CHANNEL, type: 'applied', nonce: NONCE }).success,
    true,
  );
});

test('V1-M2: render rejects a wrong channel, a wrong type, an unknown key and a missing key', () => {
  assert.equal(previewRenderSchema.safeParse(render({ channel: 'other' })).success, false);
  assert.equal(previewRenderSchema.safeParse(render({ type: 'ready' })).success, false);
  assert.equal(previewRenderSchema.safeParse(render({ extra: 1 })).success, false);
  const withoutCss = render();
  delete withoutCss.css;
  assert.equal(previewRenderSchema.safeParse(withoutCss).success, false);
});

test('V1-M3: the nonce must be 16 to 64 characters of [A-Za-z0-9_-]', () => {
  assert.equal(previewRenderSchema.safeParse(render({ nonce: 'a'.repeat(15) })).success, false);
  assert.equal(previewRenderSchema.safeParse(render({ nonce: 'a'.repeat(16) })).success, true);
  assert.equal(previewRenderSchema.safeParse(render({ nonce: 'a'.repeat(64) })).success, true);
  assert.equal(previewRenderSchema.safeParse(render({ nonce: 'a'.repeat(65) })).success, false);
  assert.equal(previewRenderSchema.safeParse(render({ nonce: 'abc def ghi jklm' })).success, false);
});

test('V1-M4: mode is light or dark only', () => {
  assert.equal(previewRenderSchema.safeParse(render({ mode: 'dark' })).success, true);
  assert.equal(previewRenderSchema.safeParse(render({ mode: 'auto' })).success, false);
  assert.equal(previewRenderSchema.safeParse(render({ mode: 'constructor' })).success, false);
});

test('V1-M5: css is a string of at most PREVIEW_MAX_CSS_LENGTH code units', () => {
  assert.equal(previewRenderSchema.safeParse(render({ css: 'x'.repeat(PREVIEW_MAX_CSS_LENGTH) })).success, true);
  assert.equal(previewRenderSchema.safeParse(render({ css: 'x'.repeat(PREVIEW_MAX_CSS_LENGTH + 1) })).success, false);
  assert.equal(previewRenderSchema.safeParse(render({ css: 5 })).success, false);
});

test('V1-M6: the frame-to-parent union accepts ready and applied and nothing else', () => {
  assert.equal(previewFromFrameSchema.safeParse({ channel: PREVIEW_MESSAGE_CHANNEL, type: 'ready' }).success, true);
  assert.equal(previewFromFrameSchema.safeParse(render()).success, false);
  assert.equal(
    previewFromFrameSchema.safeParse({ channel: PREVIEW_MESSAGE_CHANNEL, type: 'applied', nonce: 'short' }).success,
    false,
  );
});

test('V1-M7: preview-message.ts does not import the package ./release entry', () => {
  const source = readFileSync(new URL('../src/client/preview-message.ts', import.meta.url), 'utf8');
  assert.equal(/cms-core\/release|['"]\.\/release/.test(source), false);
});
