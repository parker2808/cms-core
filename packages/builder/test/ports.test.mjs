import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import {
  mergeBuilderRegistry,
  readActiveBuilderDraft,
  reduceBuilderCommand,
} from '../dist/core.js';
import { newNode } from '../dist/core.js';

test('custom registry and catalog ports drive insert validation', () => {
  const catalog = {
    hostComponentKinds: ['banner'],
    hostDefaults: () => ({ headline: 'Hello' }),
  };
  const registry = mergeBuilderRegistry({
    banner: { props: z.strictObject({ headline: z.string().min(1) }) },
  });
  const sectionDoc = {
    schemaVersion: 1,
    root: {
      id: 'page',
      type: 'page',
      responsive: { base: {} },
      sections: [{ id: 's', type: 'section', responsive: { base: {} }, content: [] }],
    },
  };
  const result = reduceBuilderCommand(
    { document: sectionDoc, selectedId: 's' },
    {
      type: 'insert',
      node: newNode('banner', () => 'b1', catalog),
      destination: { parentId: 's', slot: 'content', index: 0 },
    },
    registry,
  );
  assert.equal(result.ok, true);
});

test('custom transport loader handles legacy null tree', async () => {
  const registry = mergeBuilderRegistry({});
  let calls = 0;
  const load = async (pageKey) => {
    calls += 1;
    assert.equal(pageKey, 'about');
    return { mode: 'legacy', revision: '2', tree: null };
  };
  const snapshot = await readActiveBuilderDraft('about', load, registry);
  assert.deepEqual(snapshot, { revision: '2', tree: null });
  assert.equal(calls, 1);
});