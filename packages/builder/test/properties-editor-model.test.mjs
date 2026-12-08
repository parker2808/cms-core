import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import {
  candidateProperty,
  initialValue,
  propertyFields,
  propertyJson,
  propertyLabel,
  propertySchema,
  setAt,
  valueAt,
} from '../dist/core.js';
import { mergeBuilderRegistry } from '../dist/core.js';
import { testRegistry } from './fixtures.mjs';

test('propertySchema reads component props from injected registry', () => {
  const node = {
    id: 'h',
    type: 'component',
    componentType: 'heading',
    responsive: { base: { text: 'Hi', level: 1 } },
  };
  assert.ok(propertySchema(node, testRegistry));
  const custom = mergeBuilderRegistry({
    custom: { props: z.strictObject({ note: z.string() }) },
  });
  assert.ok(propertySchema({ ...node, componentType: 'custom' }, custom));
});

test('propertyLabel and propertyFields resolve EN labels', () => {
  assert.equal(propertyLabel('text', 'en'), 'Text');
  const fields = propertyFields(z.strictObject({ text: z.string() }), 'en');
  assert.ok(fields.some((field) => field.path === 'text'));
});

test('valueAt, setAt, initialValue, and candidateProperty update nested paths', () => {
  const json = propertyJson(z.strictObject({ text: z.string(), meta: z.strictObject({ tag: z.string() }) }));
  assert.equal(initialValue(json.properties.text), '');
  assert.equal(valueAt({ text: 'a', meta: { tag: 'x' } }, 'meta.tag'), 'x');
  const next = setAt({ meta: { tag: 'x' } }, 'meta.tag', 'y');
  assert.deepEqual(next, { tag: 'y' });
  const node = {
    id: 'c',
    type: 'component',
    componentType: 'heading',
    responsive: { base: { text: 'Hi', level: 1 }, mobile: { text: 'Mob' } },
  };
  const candidate = candidateProperty(node, 'mobile', 'text', 'Next');
  assert.deepEqual(candidate, { key: 'text', value: 'Next' });
});