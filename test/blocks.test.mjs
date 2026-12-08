import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { URL } from 'node:url';

import {
  assertSafeSlotsMap,
  ctaBandPropsSchema,
  genericComponentRegistry,
  mergeComponentRegistry,
  pageHeaderPropsSchema,
  renderTree as prepareRenderTree,
  slotNameSchema,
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
const pageHeader = {
  id: 'ph',
  type: 'component',
  componentType: 'page-header',
  responsive: responsive({
    eyebrow: { en: '', vi: '' },
    title: { en: 'Page title', vi: 'Page title' },
    intro: { en: '', vi: '' },
  }),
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

test('P5-T3 slotNameSchema rejects forbidden map keys', () => {
  for (const name of ['constructor', 'prototype', '__proto__']) {
    assert.equal(slotNameSchema.safeParse(name).success, false, name);
  }
});

test('P7-R4 slot name validation and P7-E3 duplicate slot names', () => {
  const badName = slotNode('Bad_Name');
  failCode(() => readTree(page([heading, badName]), registry), 'INVALID_PROPS');
  const dup = page([heading, slotNode('projects'), { ...slotNode('projects'), id: 'slot-2' }]);
  assert.equal(readTree(dup, registry).ok, true);
  failCode(() => validateTreeForPublish(dup, registry), 'DUPLICATE_SLOT');
});

test('readTree rejects responsive overrides of slot identity fields', () => {
  const mobileA = slotNode('slot-a');
  mobileA.responsive.tablet = { name: 'shared-name' };
  const mobileB = { ...slotNode('slot-b'), id: 'slot-b' };
  mobileB.responsive.tablet = { name: 'shared-name' };
  failCode(() => readTree(page([heading, mobileA]), registry), 'INVALID_PROPS');
  failCode(() => readTree(page([heading, mobileA, mobileB]), registry), 'INVALID_PROPS');
  const requiredRename = slotNode('hero', { required: true });
  requiredRename.responsive.tablet = { required: false };
  failCode(() => readTree(page([heading, requiredRename]), registry), 'INVALID_PROPS');
});

test('P7-R7 providesH1 counts toward exactly one h1 including nested slot in layout', () => {
  const empty = { ...page(), root: { ...page().root, sections: [] } };
  failCode(() => validateTreeForPublish(empty, registry), 'HEADING_RULE');
  assert.equal(validateTreeForPublish(page([heading]), registry).ok, true);
  const slotH1 = page([slotNode('hero', { providesH1: true })]);
  assert.equal(validateTreeForPublish(slotH1, registry).ok, true);
  const nestedSlotH1 = {
    schemaVersion: 1,
    root: {
      id: 'page',
      type: 'page',
      responsive: responsive(),
      sections: [
        {
          id: 'section',
          type: 'section',
          responsive: responsive(),
          content: [
            {
              id: 'row',
              type: 'row',
              responsive: responsive(),
              columns: [
                {
                  id: 'col',
                  type: 'column',
                  responsive: responsive({ span: 1 }),
                  content: [slotNode('hero', { providesH1: true })],
                },
                {
                  id: 'col2',
                  type: 'column',
                  responsive: responsive({ span: 1 }),
                  content: [],
                },
              ],
            },
          ],
        },
      ],
    },
  };
  assert.equal(validateTreeForPublish(nestedSlotH1, registry).ok, true);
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

test('page-header registry role h1 aligns publish checks with schema-only block', () => {
  assert.equal(registry['page-header'].role, 'h1');
  assert.equal(validateTreeForPublish(page([pageHeader]), registry).ok, true);
  failCode(() => validateTreeForPublish(page([pageHeader, heading]), registry), 'HEADING_RULE');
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
  failCode(
    () => prepareRenderTree(needsSlot, { registry, slots: { contact: null } }),
    'MISSING_REQUIRED_SLOT',
  );
  failCode(
    () => prepareRenderTree(needsSlot, { registry, slots: { contact: undefined } }),
    'MISSING_REQUIRED_SLOT',
  );
  assert.equal(
    prepareRenderTree(needsSlot, { registry, slots: { contact: 'filled', footer: null } }).ok,
    true,
  );
  failCode(() => prepareRenderTree(needsSlot, { registry, slots: null }), 'INVALID_SLOTS_MAP');
});

test('react renderTree resolves slot placeholders without dangerouslySetInnerHTML', () => {
  const tree = page([heading, slotNode('body', { required: true })]);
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
  assert.doesNotMatch(html, /dangerouslySetInnerHTML/);
});

test('react renderTree fails closed on slot map errors with warning content', () => {
  const tree = page([
    heading,
    slotNode('contact', { required: true }),
    slotNode('footer'),
  ]);
  const labels = { unsupported: 'Tree unsupported' };
  const base = { input: tree, createElement, labels };

  const missing = renderTree({ ...base });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'MISSING_REQUIRED_SLOT');
  assert.equal(renderToStaticMarkup(missing.content), '<aside role="status" class="cms-tree__warning">Tree unsupported</aside>');

  const invalidMap = renderTree({ ...base, slots: null });
  assert.equal(invalidMap.ok, false);
  assert.equal(invalidMap.code, 'INVALID_SLOTS_MAP');

  const dup = page([heading, slotNode('dup'), { ...slotNode('dup'), id: 'slot-2' }]);
  const duplicate = renderTree({ ...base, input: dup, slots: { dup: 'x' } });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'DUPLICATE_SLOT');
});

test('react renderTree renders each slot once when minHeight has breakpoint overrides', () => {
  const body = slotNode('body', { minHeight: 'md' });
  body.responsive.tablet = { minHeight: 'lg' };
  const tree = page([heading, body]);
  const result = renderTree({
    input: tree,
    createElement,
    labels: { unsupported: 'Unsupported' },
    slots: { body: createElement('span', null, 'Once') },
  });
  assert.equal(result.ok, true);
  const html = renderToStaticMarkup(result.content);
  assert.equal((html.match(/data-slot-name="body"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /cms-tree__variant--tablet/);
});

test('P5-R9 ctaBandPropsSchema has no email or social URL fields', () => {
  const keys = Object.keys(ctaBandPropsSchema.shape);
  assert.deepEqual(keys.sort(), ['intro', 'showEmail', 'showSocial', 'title']);
  assert.equal(
    ctaBandPropsSchema.safeParse({
      title: { en: 'T', vi: 'T' },
      intro: { en: '', vi: '' },
      showEmail: true,
      showSocial: false,
      email: 'a@b.c',
    }).success,
    false,
  );
  assert.equal(
    ctaBandPropsSchema.safeParse({
      title: { en: 'T', vi: 'T' },
      intro: { en: '', vi: '' },
      showEmail: false,
      showSocial: true,
      socialUrl: 'https://example.com',
    }).success,
    false,
  );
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