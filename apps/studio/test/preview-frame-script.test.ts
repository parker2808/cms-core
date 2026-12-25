import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import {
  PREVIEW_MAX_CSS_LENGTH,
  PREVIEW_MESSAGE_CHANNEL,
  PREVIEW_NONCE_PATTERN,
  previewFromFrameSchema,
  previewRenderSchema,
} from '../src/client/preview-message.ts';

/**
 * Runs the shipped frame (public/preview-frame.js) in a fresh vm context with a fake window, document and
 * CSSStyleSheet. Its message checks are hand-written, so the parity table at the end runs the same inputs through
 * the zod schema and the frame and requires the same decision for each.
 */
const SCRIPT = readFileSync(new URL('../public/preview-frame.js', import.meta.url), 'utf8');
const STUDIO = 'https://studio.example';
const NONCE = 'abcdefghijklmnop';

test('V2-F1: a framed frame loads exactly the package theme and the sample stylesheet, same origin, no inline style', () => {
  const frame = startFrame();
  assert.deepEqual(
    frame.document.links.map((link) => [link.rel, link.href]),
    [
      ['stylesheet', '/preview-theme.css'],
      ['stylesheet', '/preview-sample.css'],
    ],
  );
  assert.equal(/\bstyle\s*=|innerHTML|cssText/.test(SCRIPT), false, 'no style attribute, innerHTML or cssText');
});

type Post = { message: unknown; target: unknown };

function startFrame(options: { framed?: boolean; href?: string; sheetThrows?: boolean; hasStage?: boolean } = {}) {
  const parent = {
    posts: [] as Post[],
    postMessage(message: unknown, target: unknown) {
      parent.posts.push({ message, target });
    },
  };
  const listeners: ((event: unknown) => void)[] = [];
  const stageAttributes: Record<string, string> = {};
  const stage = {
    setAttribute(name: string, value: string) {
      stageAttributes[name] = value;
    },
  };
  const document = {
    adoptedStyleSheets: [] as { css: string }[],
    documentElement: {},
    // The package defaults and the sample rules are inserted as stylesheet links (S5 V2); the fake records them.
    links: [] as { rel: string; href: string }[],
    head: {
      appendChild(element: { rel: string; href: string }) {
        document.links.push(element);
        return element;
      },
    },
    createElement(tag: string) {
      return { tagName: tag, rel: '', href: '' };
    },
    getElementById(id: string) {
      return options.hasStage === false ? null : id === 'sample' ? stage : null;
    },
  };
  const win: { parent: unknown; addEventListener: (type: string, fn: (event: unknown) => void) => void } = {
    parent,
    addEventListener(type, fn) {
      if (type === 'message') listeners.push(fn);
    },
  };
  if (options.framed === false) win.parent = win;

  class FakeSheet {
    css = '';
    replaceSync(css: string) {
      if (options.sheetThrows) throw new Error('constructable stylesheets unsupported');
      this.css = css;
    }
  }

  const sandbox = {
    window: win,
    document,
    location: { href: options.href ?? `${STUDIO}/preview` },
    URL,
    CSSStyleSheet: FakeSheet,
  };
  vm.runInNewContext(SCRIPT, sandbox, { filename: 'preview-frame.js' });

  return {
    parent,
    stageAttributes,
    document,
    deliver(source: unknown, origin: string, data: unknown) {
      for (const fn of listeners) fn({ source, origin, data });
    },
  };
}

/** Copies a value out of the vm context, so assert.deepEqual compares plain data and not the context's prototypes. */
function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function applied(parent: { posts: Post[] }): Post[] {
  return parent.posts.filter((post) => (post.message as { type?: string }).type === 'applied');
}

function renderMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { channel: PREVIEW_MESSAGE_CHANNEL, type: 'render', nonce: NONCE, mode: 'light', css: '.a{color:red}', ...overrides };
}

test('V1-F1: a framed frame posts ready to the Studio origin only, never to "*"', () => {
  const frame = startFrame();
  assert.equal(frame.parent.posts.length, 1);
  const [ready] = frame.parent.posts;
  assert.deepEqual(plain(ready?.message), { channel: PREVIEW_MESSAGE_CHANNEL, type: 'ready' });
  assert.equal(ready?.target, STUDIO);
});

test('V1-F2: a top-level frame (not framed) does nothing', () => {
  const frame = startFrame({ framed: false });
  assert.equal(frame.parent.posts.length, 0);
});

test('V1-F3: an opaque or unknown location does nothing (no origin to pin)', () => {
  const frame = startFrame({ href: 'about:blank' });
  assert.equal(frame.parent.posts.length, 0);
});

test('V1-F4: a valid render from the parent at the Studio origin is applied and acknowledged with its nonce', () => {
  const frame = startFrame();
  const source = frame.parent;
  frame.deliver(source, STUDIO, renderMessage({ mode: 'dark', css: '.cms-core{--x:1}' }));
  assert.equal(frame.document.adoptedStyleSheets.length, 1);
  assert.equal(frame.document.adoptedStyleSheets[0]?.css, '.cms-core{--x:1}');
  assert.equal(frame.stageAttributes['data-theme'], 'dark');
  const acks = applied(frame.parent);
  assert.equal(acks.length, 1);
  assert.deepEqual(plain(acks[0]?.message), { channel: PREVIEW_MESSAGE_CHANNEL, type: 'applied', nonce: NONCE });
  assert.equal(acks[0]?.target, STUDIO);
});

test('V1-F5: a message from another window (not window.parent) is ignored', () => {
  const frame = startFrame();
  frame.deliver({ postMessage() {} }, STUDIO, renderMessage());
  assert.equal(frame.document.adoptedStyleSheets.length, 0);
  assert.equal(applied(frame.parent).length, 0);
});

test('V1-F6: a message from a wrong origin, or from an opaque origin, is ignored', () => {
  const frame = startFrame();
  frame.deliver(frame.parent, 'https://evil.example', renderMessage());
  frame.deliver(frame.parent, 'null', renderMessage());
  assert.equal(frame.document.adoptedStyleSheets.length, 0);
  assert.equal(applied(frame.parent).length, 0);
});

test('V1-F7: a render with no stage element is not applied and not acknowledged', () => {
  const frame = startFrame({ hasStage: false });
  frame.deliver(frame.parent, STUDIO, renderMessage());
  assert.equal(frame.document.adoptedStyleSheets.length, 0);
  assert.equal(applied(frame.parent).length, 0);
});

test('V1-F8: when constructable stylesheets are unsupported, nothing is applied and no ack is sent (fail closed)', () => {
  const frame = startFrame({ sheetThrows: true });
  frame.deliver(frame.parent, STUDIO, renderMessage());
  assert.equal(frame.document.adoptedStyleSheets.length, 0);
  assert.equal(frame.stageAttributes['data-theme'], undefined);
  assert.equal(applied(frame.parent).length, 0);
});

test('V1-F9: the frame does not contain code that writes HTML, evaluates strings, or posts to "*"', () => {
  for (const banned of ['eval(', 'new Function', 'innerHTML', 'outerHTML', 'document.write', 'insertAdjacentHTML', "'*'", '"*"']) {
    assert.equal(SCRIPT.includes(banned), false, banned);
  }
  assert.equal(/^\s*(import|export)\b/m.test(SCRIPT), false, 'classic script, no module syntax');
  assert.equal(/cms-core\/release|['"]\.\/release/.test(SCRIPT), false, 'no ./release import');
});

test('V1-F10: the frame and the schema share the channel, the CSS limit and the nonce pattern', () => {
  assert.ok(SCRIPT.includes(`CHANNEL = '${PREVIEW_MESSAGE_CHANNEL}'`));
  assert.ok(SCRIPT.includes(`MAX_CSS_LENGTH = ${PREVIEW_MAX_CSS_LENGTH};`));
  assert.ok(SCRIPT.includes(`NONCE_PATTERN = /${PREVIEW_NONCE_PATTERN.source}/;`));
});

// Each sample is run through the zod schema and through the frame. A decision that differs is a parity failure.
function samples(): { name: string; data: unknown }[] {
  const big = 'x'.repeat(PREVIEW_MAX_CSS_LENGTH);
  const astral = '\u{1F600}'.repeat(PREVIEW_MAX_CSS_LENGTH / 2);
  const noCss = renderMessage();
  delete noCss.css;
  const noMode = renderMessage();
  delete noMode.mode;
  return [
    { name: 'valid', data: renderMessage() },
    { name: 'empty css', data: renderMessage({ css: '' }) },
    { name: 'css at the limit', data: renderMessage({ css: big }) },
    { name: 'css one over the limit', data: renderMessage({ css: `${big}x` }) },
    { name: 'astral css at the limit (code units)', data: renderMessage({ css: astral }) },
    { name: 'astral css one code unit over', data: renderMessage({ css: `${astral}x` }) },
    { name: 'css number', data: renderMessage({ css: 5 }) },
    { name: 'css missing', data: noCss },
    { name: 'nonce 15 chars', data: renderMessage({ nonce: 'a'.repeat(15) }) },
    { name: 'nonce 16 chars', data: renderMessage({ nonce: 'a'.repeat(16) }) },
    { name: 'nonce 64 chars', data: renderMessage({ nonce: 'a'.repeat(64) }) },
    { name: 'nonce 65 chars', data: renderMessage({ nonce: 'a'.repeat(65) }) },
    { name: 'nonce with a space', data: renderMessage({ nonce: 'abc def ghi jklm' }) },
    { name: 'nonce with a dot', data: renderMessage({ nonce: 'abcdefghijklmno.' }) },
    { name: 'mode dark', data: renderMessage({ mode: 'dark' }) },
    { name: 'mode auto', data: renderMessage({ mode: 'auto' }) },
    { name: 'mode constructor', data: renderMessage({ mode: 'constructor' }) },
    { name: 'mode missing', data: noMode },
    { name: 'wrong channel', data: renderMessage({ channel: 'other' }) },
    { name: 'wrong type', data: renderMessage({ type: 'ready' }) },
    { name: 'extra key', data: renderMessage({ extra: 1 }) },
    { name: 'own __proto__ key', data: JSON.parse(JSON.stringify(renderMessage()).replace('{', '{"__proto__":1,')) },
    { name: 'null', data: null },
    { name: 'array', data: [renderMessage()] },
    { name: 'string', data: 'render' },
  ];
}

test('V1-F11: the frame and the zod render schema make the same decision for every sample', () => {
  let accepted = 0;
  let refused = 0;
  for (const { name, data } of samples()) {
    const schemaAccepts = previewRenderSchema.safeParse(data).success;
    const frame = startFrame();
    frame.deliver(frame.parent, STUDIO, data);
    const frameAccepts = applied(frame.parent).length === 1;
    assert.equal(frameAccepts, schemaAccepts, `parity: ${name}`);
    if (schemaAccepts) accepted += 1;
    else refused += 1;
  }
  assert.ok(accepted >= 4, 'the table must include accepted samples');
  assert.ok(refused >= 10, 'the table must include refused samples');
});

test('V1-F12: every message the frame posts passes the frame-to-parent schema', () => {
  const frame = startFrame();
  frame.deliver(frame.parent, STUDIO, renderMessage());
  assert.ok(frame.parent.posts.length >= 2);
  for (const post of frame.parent.posts) {
    assert.equal(previewFromFrameSchema.safeParse(post.message).success, true);
  }
});
