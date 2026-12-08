import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reduceBuilderCommand } from '../dist/core.js';
import { newNode } from '../dist/core.js';
import { emptyDocument, HOST_COMPONENT_KINDS, testCatalog, testRegistry } from './fixtures.mjs';

const empty = emptyDocument;

for (const kind of HOST_COMPONENT_KINDS) {
  test(`inserts host palette component ${kind} into a real builder section`, () => {
    const section = {
      schemaVersion: 1,
      root: {
        ...empty.root,
        sections: [{ id: 'section', type: 'section', responsive: { base: {} }, content: [] }],
      },
    };
    const result = reduceBuilderCommand(
      { document: section, selectedId: 'section' },
      {
        type: 'insert',
        node: newNode(kind, () => 'host', testCatalog),
        destination: { parentId: 'section', slot: 'content', index: 0 },
      },
      testRegistry,
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.selectedId, 'host');
  });
}

test('accepts a complete operation and returns the new selection without mutating input', () => {
  const state = { document: empty, selectedId: 'page' };
  const node = {
    id: 'section',
    type: 'section',
    responsive: { base: {} },
    content: [],
  };
  const result = reduceBuilderCommand(
    state,
    {
      type: 'insert',
      node,
      destination: { parentId: 'page', slot: 'sections', index: 0 },
    },
    testRegistry,
  );
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('Expected a valid insert');
  assert.equal(result.selectedId, 'section');
  assert.equal(state.document.root.sections.length, 0);
  const removed = reduceBuilderCommand(
    { document: result.document, selectedId: result.selectedId },
    { type: 'remove', id: 'section' },
    testRegistry,
  );
  assert.equal(removed.ok, true);
  if (removed.ok) {
    assert.equal(removed.selectedId, 'page');
    assert.deepEqual(removed.document, empty);
  }
});

test('rejects an illegal column delete and retains the document and selection', () => {
  const document = {
    schemaVersion: 1,
    root: {
      ...empty.root,
      sections: [
        {
          id: 'section',
          type: 'section',
          responsive: { base: {} },
          content: [
            {
              id: 'row',
              type: 'row',
              responsive: { base: {} },
              columns: [
                { id: 'left', type: 'column', responsive: { base: { span: 1 } }, content: [] },
                { id: 'right', type: 'column', responsive: { base: { span: 1 } }, content: [] },
              ],
            },
          ],
        },
      ],
    },
  };
  const state = { document, selectedId: 'left' };
  assert.deepEqual(reduceBuilderCommand(state, { type: 'remove', id: 'left' }, testRegistry), {
    ok: false,
    document,
    reason: 'REQUIRED_COLUMN',
  });
  assert.equal(state.selectedId, 'left');
});

test('validates selection and replacement before accepting a D5 property transaction', () => {
  const state = { document: empty, selectedId: 'page' };
  assert.deepEqual(reduceBuilderCommand(state, { type: 'select', id: 'missing' }, testRegistry), {
    ok: false,
    document: empty,
    reason: 'NOT_FOUND',
  });
  assert.deepEqual(
    reduceBuilderCommand(state, { type: 'replace', document: empty, selectedId: 'missing' }, testRegistry),
    { ok: false, document: empty, reason: 'INVALID_TREE' },
  );
});