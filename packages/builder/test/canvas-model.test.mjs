import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  insertNode,
  moveNode,
  outline,
  removeNode,
  reorderNode,
  validDestinations,
} from '../dist/core.js';
import { emptyDocument, testRegistry } from './fixtures.mjs';

const empty = emptyDocument;

const section = (id) => ({
  id,
  type: 'section',
  responsive: { base: {} },
  content: [],
});

const heading = (id) => ({
  id,
  type: 'component',
  componentType: 'heading',
  responsive: { base: { text: 'Hello', level: 1 } },
});

test('builds H1-less drafts without mutating the original', () => {
  const added = insertNode(empty, section('s1'), {
    parentId: 'page',
    slot: 'sections',
    index: 0,
  });
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.equal(empty.root.sections.length, 0);
  assert.deepEqual(
    outline(added.document).map((item) => item.id),
    ['page', 's1'],
  );
  const headingAdded = insertNode(added.document, heading('h1'), {
    parentId: 's1',
    slot: 'content',
    index: 0,
  });
  assert.equal(headingAdded.ok, true);
});

test('rejects illegal slots, duplicate IDs, and illegal IDs without dropping nodes', () => {
  const result = insertNode(empty, heading('h'), {
    parentId: 'page',
    slot: 'sections',
    index: 0,
  });
  assert.deepEqual(result, { ok: false, document: empty, reason: 'INVALID_TARGET' });
  const added = insertNode(empty, section('s'), { parentId: 'page', slot: 'sections', index: 0 });
  assert.equal(added.ok, true);
  if (!added.ok) throw new Error('Expected section insertion');
  assert.deepEqual(
    insertNode(added.document, section('s'), { parentId: 'page', slot: 'sections', index: 1 }),
    { ok: false, reason: 'INVALID_ID', document: added.document },
  );
  assert.equal(
    insertNode(empty, section('bad id'), { parentId: 'page', slot: 'sections', index: 0 }).ok,
    false,
  );
});

test('reorders and moves across sections while protecting cyclic moves', () => {
  const document = {
    schemaVersion: 1,
    root: {
      ...empty.root,
      sections: [
        { ...section('first'), type: 'section', content: [heading('a'), heading('b')] },
        { ...section('second'), type: 'section', content: [] },
      ],
    },
  };
  const reordered = reorderNode(document, 'a', 1);
  assert.equal(reordered.ok, true);
  if (!reordered.ok) throw new Error('Expected reorder');
  assert.equal(reordered.document.root.sections[0]?.content[0]?.id, 'b');
  const moved = moveNode(reordered.document, 'a', {
    parentId: 'second',
    slot: 'content',
    index: 0,
  });
  assert.equal(moved.ok, true);
  if (!moved.ok) throw new Error('Expected move');
  assert.equal(moved.document.root.sections[1]?.content[0]?.id, 'a');
  assert.equal(
    moveNode(moved.document, 'first', { parentId: 'first', slot: 'content', index: 0 }).ok,
    false,
  );
  assert.equal(
    validDestinations(document, 'a', testRegistry).some((item) => item.parentId === 'second'),
    true,
  );
});

test('keeps the mandatory row columns together', () => {
  const row = {
    id: 'row',
    type: 'row',
    responsive: { base: {} },
    columns: [
      { id: 'left', type: 'column', responsive: { base: { span: 1 } }, content: [] },
      { id: 'right', type: 'column', responsive: { base: { span: 1 } }, content: [] },
    ],
  };
  const document = {
    schemaVersion: 1,
    root: {
      ...empty.root,
      sections: [{ id: 's', type: 'section', responsive: { base: {} }, content: [row] }],
    },
  };
  assert.deepEqual(removeNode(document, 'left'), {
    ok: false,
    document,
    reason: 'REQUIRED_COLUMN',
  });
  assert.equal(removeNode(document, 'row').ok, true);
});

test('uses grid.items for content and preserves one-column mobile overrides', () => {
  const grid = {
    id: 'grid',
    type: 'grid',
    responsive: {
      base: { columns: 2 },
      mobile: { columns: 1 },
    },
    items: [],
  };
  const document = {
    schemaVersion: 1,
    root: { ...empty.root, sections: [{ ...section('s'), content: [grid] }] },
  };
  const result = insertNode(document, heading('h'), {
    parentId: 'grid',
    slot: 'items',
    index: 0,
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('Expected grid insertion');
  assert.deepEqual(result.document.root.sections[0]?.content[0]?.responsive.mobile, { columns: 1 });
  assert.deepEqual(
    insertNode(document, heading('h'), { parentId: 'grid', slot: 'content', index: 0 }),
    { ok: false, reason: 'INVALID_TARGET', document },
  );
});

test('rejects oversized drafts and never mutates original references', () => {
  const document = {
    schemaVersion: 1,
    root: { ...empty.root, sections: [section('s')] },
  };
  const huge = { ...heading('h'), responsive: { base: { text: 'a'.repeat(260_000), level: 1 } } };
  assert.deepEqual(insertNode(document, huge, { parentId: 's', slot: 'content', index: 0 }), {
    ok: false,
    reason: 'INVALID_TREE',
    document,
  });
  assert.equal(document.root.sections[0]?.content.length, 0);
});