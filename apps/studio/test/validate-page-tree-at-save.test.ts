import assert from 'node:assert/strict';
import { test } from 'node:test';

import { genericComponentRegistry } from '@parker2808/cms-core/blocks';

import { validatePageTreeAtSave } from '../src/server/validate-page-tree-at-save.ts';

const responsive = (base: Record<string, unknown> = {}) => ({ base });
const registry = genericComponentRegistry;
const heading = {
  id: 'heading',
  type: 'component',
  componentType: 'heading',
  responsive: responsive({ text: 'Hello', level: 1 }),
};
const slotNode = (name: string, id: string) => ({
  id,
  type: 'component',
  componentType: 'slot',
  responsive: responsive({
    name,
    required: false,
    providesH1: false,
    minHeight: 'md',
  }),
});
const page = (content: unknown[]) => ({
  schemaVersion: 1,
  root: {
    id: 'page',
    type: 'page',
    responsive: responsive(),
    sections: [{ id: 'section', type: 'section', responsive: responsive(), content }],
  },
});

test('P7-E3 blocks duplicate slot names at save via prepareSlotsForRender', () => {
  const dup = page([
    heading,
    slotNode('projects', 'slot-1'),
    slotNode('projects', 'slot-2'),
  ]);
  const blocked = validatePageTreeAtSave(dup, registry);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.code, 'DUPLICATE_SLOT');
  }
  const unique = page([heading, slotNode('hero', 'slot-1')]);
  assert.deepEqual(validatePageTreeAtSave(unique, registry), { ok: true });
});

test('P7-E3 returns DUPLICATE_SLOT when heading rule would also fail', () => {
  const unstableHeading = {
    id: 'heading',
    type: 'component',
    componentType: 'heading',
    responsive: {
      base: { text: 'Hello', level: 1 },
      tablet: { level: 2 },
    },
  };
  const dup = page([
    unstableHeading,
    slotNode('projects', 'slot-1'),
    slotNode('projects', 'slot-2'),
  ]);
  const blocked = validatePageTreeAtSave(dup, registry);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.code, 'DUPLICATE_SLOT');
  }
});

test('P7-E3 fails closed on malformed tree input', () => {
  const malformed = { schemaVersion: 1 };
  const blocked = validatePageTreeAtSave(malformed, registry);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.code, 'INVALID_TREE');
  }
});
