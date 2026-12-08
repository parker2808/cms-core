import assert from 'node:assert/strict';
import { test } from 'node:test';

import { newNode, paletteKinds } from '../dist/core.js';
import { HOST_COMPONENT_KINDS, testCatalog } from './fixtures.mjs';

test('paletteKinds lists builtins then host catalog kinds', () => {
  const kinds = paletteKinds(testCatalog);
  assert.ok(kinds.includes('section'));
  assert.ok(kinds.includes('hero'));
  assert.equal(
    kinds.filter((kind) => HOST_COMPONENT_KINDS.includes(kind)).length,
    HOST_COMPONENT_KINDS.length,
  );
});

test('newNode uses catalog defaults for host components', () => {
  const node = newNode('hero', () => 'hero-1', testCatalog);
  assert.equal(node.id, 'hero-1');
  assert.equal(node.type, 'component');
  assert.equal(node.componentType, 'hero');
  assert.deepEqual(node.responsive.base, { title: 'Fixture hero' });
});

test('newNode throws when host kind is absent from catalog', () => {
  assert.throws(() => newNode('unknown-block', () => 'x', testCatalog), /Unknown palette kind/);
});