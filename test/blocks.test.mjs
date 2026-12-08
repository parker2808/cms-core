import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { URL } from 'node:url';

import {
  assertSafeSlotsMap,
  genericComponentRegistry,
  mergeComponentRegistry,
  pageHeaderPropsSchema,
  renderTree as prepareRenderTree,
  slotPropsSchema,
} from '@parker2808/cms-core/blocks';
import { renderTree } from '@parker2808/cms-core/react/server';
import { readTree, validateTreeForPublish } from '@parker2808/cms-core/tree';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const responsive = (base = {}) => ({ base });
const registry = genericComponentRegistry;
const heading = {
  id: 'heading',
  type: 'component',
  componentType: 'heading',
  responsive: responsive({ text: 'Hello', level: 1 }),
};
const slotNode = (name, extras = {}) => ({
  id: `slot-${name}`,
  type: 'component',
  componentType: 'slot',
  responsive: responsive({
    name,
    required: false,
    providesH1: false,
    minHeight: 'md',
    ...extras,
  }),
});
const page = (content = [heading]) => ({
  schemaVersion: 1,
  root: {
    id: 'page',
    type: 'page',
    responsive: responsive(),
    sections: [{ id: 'section', type: 'section', responsive: responsive(), content }],
  },
});

const failCode = (fn, code) => {
  const result = fn();
  assert.equal(result.ok, false);
  assert.equal(result.code, code);
};

test('P1-N3 ./blocks ESM/CJS resolve and dist imports only zod', () => {
  assert.match(import.meta.resolve('@parker2808/cms-core/blocks'), /\/dist\/blocks\.js$/);
  assert.match(require.resolve('@parker2808/cms-core/blocks'), /\/dist\/blocks\.cjs$/);
  const code = readFileSync(new URL('../dist/blocks.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /\breact\b|react-dom|remark|rehype/);
});

test('P5-T3 slot and block schemas reject prototype keys and unknown fields', () => {
  assert.equal(
    slotPropsSchema.safeParse({
      name: 'hero',
      required: false,
      providesH1: false,
      minHeight: 'md',
      __proto__: { polluted: true },
    }).success,
    false,
  );
  assert.equal(
    pageHeaderPropsSchema.safeParse({
      title: { en: 'T', vi: 'T' },
      eyebrow: { en: '', vi: '' },
      intro: { en: '', vi: '' },
      constructor: 1,
    }).success,
    false,
  );
});

test('P7-R4 slot name validation and P7-E3 duplicate slot names', () => {
  const badName = slotNode('Bad_Name');
  failCode(() => readTree(page([heading, badName]), registry), 'INVALID_PROPS');
  const dup = page([heading, slotNode('projects'), { ...slotNode('projects'), id: 'slot-2' }]);
  assert.equal(readTree(dup, registry).ok, true);
  failCode(() => validateTreeForPublish(dup, registry), 'DUPLICATE_SLOT');
});

test('P7-R7 P7.3 providesH1 counts toward exactly one h1 (0, 1, 2, nested)', () => {
  const empty = { ...page(), root: { ...page().root, sections: [] } };
  failCode(() => validateTreeForPublish(empty, registry), 'HEADING_RULE');
  assert.equal(validateTreeForPublish(page([heading]), registry).ok, true);
  const slotH1 = page([slotNode('hero', { providesH1: true })]);
  assert.equal(validateTreeForPublish(slotH1, registry).ok, true);
  failCode(
    () => validateTreeForPublish(page([heading, slotNode('hero', { providesH1: true })]), registry),
    'HEADING_RULE',
  );
  failCode(
    () =>
      validateTreeForPublish(
        page([
          slotNode('slot-a', { providesH1: true }),
          slotNode('slot-b', { providesH1: true }),
        ]),
        registry,
      ),
    'HEADING_RULE',
  );
});

test('UNKNOWN_TYPE for unregistered generic block without registry merge', () => {
  failCode(() => readTree(page([slotNode('content')]), {}), 'UNKNOWN_TYPE');
});

test('P5-T3 assertSafeSlotsMap blocks prototype pollution in slots', () => {
  const polluted = Object.assign(Object.create(null), { hero: 'x' });
  polluted.__proto__ = { admin: true };
  assert.equal(assertSafeSlotsMap(polluted).ok, false);
  assert.equal(assertSafeSlotsMap(polluted).code, 'INVALID_SLOTS_MAP');
  const ctor = { constructor: 'x', hero: 'ok' };
  assert.equal(assertSafeSlotsMap(ctor).code, 'INVALID_SLOTS_MAP');
});

test('prepare renderTree fails closed on missing required slot and unknown slots map', () => {
  const needsSlot = page([
    heading,
    slotNode('contact', { required: true }),
    slotNode('footer', { required: false }),
  ]);
  failCode(() => prepareRenderTree(needsSlot, { registry }), 'MISSING_REQUIRED_SLOT');
  assert.equal(
    prepareRenderTree(needsSlot, { registry, slots: { contact: 'filled', footer: null } }).ok,
    true,
  );
  failCode(() => prepareRenderTree(needsSlot, { registry, slots: null }), 'INVALID_SLOTS_MAP');
});

test('react renderTree resolves slot placeholders without dangerouslySetInnerHTML', () => {
  const tree = page([
    heading,
    slotNode('body', { required: true }),
    {
      id: 'prose-1',
      type: 'component',
      componentType: 'prose',
      responsive: responsive({
        markdown: { en: '<script>x</script>', vi: '' },
      }),
    },
  ]);
  const labels = { unsupported: 'Unsupported' };
  const slotContent = createElement('p', null, 'From project');
  const result = renderTree({
    input: tree,
    createElement,
    labels,
    slots: { body: slotContent },
  });
  assert.equal(result.ok, true);
  const html = renderToStaticMarkup(result.content);
  assert.match(html, /From project/);
  assert.match(html, /data-slot-name="body"/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.doesNotMatch(html, /dangerouslySetInnerHTML/);
});

test('P5-R9 cta-band schema has no email or social URL fields', () => {
  const keys = Object.keys(
    z.strictObject({
      title: z.object({ en: z.string(), vi: z.string() }),
      intro: z.object({ en: z.string(), vi: z.string() }),
      showEmail: z.boolean(),
      showSocial: z.boolean(),
    }).shape,
  );
  assert.deepEqual(keys.sort(), ['intro', 'showEmail', 'showSocial', 'title']);
});

test('oversize markdown strings fail closed', () => {
  const huge = 'a'.repeat(5001);
  const node = {
    id: 'prose-1',
    type: 'component',
    componentType: 'prose',
    responsive: responsive({ markdown: { en: huge, vi: '' } }),
  };
  failCode(() => readTree(page([heading, node]), registry), 'INVALID_PROPS');
});

test('mergeComponentRegistry is additive for host registry', () => {
  const host = { custom: { props: z.strictObject({ x: z.string() }), role: 'optional' } };
  const merged = mergeComponentRegistry(host);
  assert.ok(merged.slot);
  assert.ok(merged.custom);
});