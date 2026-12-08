import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createTreeHistory, redoTreeHistory, undoTreeHistory } from '@parker2808/cms-core/tree';

import { commitComposition, commitProperty } from '../dist/core.js';
import { emptyDocument, testRegistry } from './fixtures.mjs';

const empty = emptyDocument;

test('commits a whole insertion and restores the exact selection on undo and redo', () => {
  const initial = createTreeHistory(empty, 'page');
  const inserted = commitComposition(
    initial,
    {
      type: 'insert',
      node: { id: 'section', type: 'section', responsive: { base: {} }, content: [] },
      destination: { parentId: 'page', slot: 'sections', index: 0 },
    },
    testRegistry,
  );
  assert.equal(inserted.result.ok, true);
  assert.equal(inserted.history.past.length, 1);
  const undone = undoTreeHistory(inserted.history);
  assert.deepEqual(undone.document, empty);
  assert.equal(undone.selectedId, 'page');
  assert.equal(redoTreeHistory(undoTreeHistory(inserted.history)).selectedId, 'section');
  assert.equal(initial.document.root.sections.length, 0);
});

test('maps reorder, same-parent move, delete and selection into single validated commits', () => {
  let history = createTreeHistory(empty, 'page');
  for (const id of ['first', 'second', 'third']) {
    const inserted = commitComposition(
      history,
      {
        type: 'insert',
        node: { id, type: 'section', responsive: { base: {} }, content: [] },
        destination: {
          parentId: 'page',
          slot: 'sections',
          index: history.document.root.sections.length,
        },
      },
      testRegistry,
    );
    assert.equal(inserted.result.ok, true);
    history = inserted.history;
  }
  const reordered = commitComposition(history, { type: 'reorder', id: 'first', direction: 1 }, testRegistry);
  assert.equal(reordered.result.ok, true);
  assert.deepEqual(
    reordered.history.document.root.sections.map((section) => section.id),
    ['second', 'first', 'third'],
  );
  assert.equal(reordered.history.past.length, 4);
  const moved = commitComposition(
    reordered.history,
    {
      type: 'move',
      id: 'second',
      destination: { parentId: 'page', slot: 'sections', index: 3 },
    },
    testRegistry,
  );
  assert.deepEqual(
    moved.history.document.root.sections.map((section) => section.id),
    ['first', 'third', 'second'],
  );
  assert.equal(moved.history.past.length, 5);
  const selected = commitComposition(moved.history, { type: 'select', id: 'third' }, testRegistry);
  assert.equal(selected.history.past.length, 5);
  const removed = commitComposition(selected.history, { type: 'remove', id: 'third' }, testRegistry);
  assert.equal(removed.result.ok, true);
  if (removed.result.ok) assert.equal(removed.result.selectedId, 'page');
  assert.equal(removed.history.past.length, 6);
  assert.deepEqual(
    undoTreeHistory(removed.history).document.root.sections.map((section) => section.id),
    ['first', 'third', 'second'],
  );
  const rejected = commitComposition(removed.history, { type: 'remove', id: 'missing' }, testRegistry);
  assert.deepEqual(rejected.result, { ok: false, reason: 'NOT_FOUND', document: rejected.result.document });
  assert.equal(rejected.history, removed.history);
});

test('records a validated whole-document replacement once without translating it to a tree operation', () => {
  const history = createTreeHistory(empty, 'page');
  const replacement = {
    ...empty,
    root: {
      ...empty.root,
      sections: [{ id: 'section', type: 'section', responsive: { base: {} }, content: [] }],
    },
  };
  const changed = commitComposition(
    history,
    {
      type: 'replace',
      document: replacement,
      selectedId: 'section',
    },
    testRegistry,
  );
  assert.equal(changed.result.ok, true);
  assert.equal(changed.history.past.length, 1);
  assert.deepEqual(undoTreeHistory(changed.history).document, empty);
});

test('records one validated responsive property edit without changing its source on rejection', () => {
  const inserted = commitComposition(
    createTreeHistory(empty, 'page'),
    {
      type: 'insert',
      node: { id: 'section', type: 'section', responsive: { base: {} }, content: [] },
      destination: { parentId: 'page', slot: 'sections', index: 0 },
    },
    testRegistry,
  ).history;
  const changed = commitProperty(
    inserted,
    {
      kind: 'property',
      nodeId: 'section',
      breakpoint: 'mobile',
      key: '__proto__',
      value: 'bad',
    },
    testRegistry,
  );
  assert.equal(changed.error, 'INVALID_SLOT');
  assert.equal(changed.history, inserted);
});

test('duplicates nested nodes with fresh stable IDs as one undoable operation', () => {
  const initial = createTreeHistory(
    {
      ...empty,
      root: {
        ...empty.root,
        sections: [
          {
            id: 'section',
            type: 'section',
            responsive: { base: {} },
            content: [
              {
                id: 'heading',
                type: 'component',
                componentType: 'heading',
                responsive: { base: { text: 'Original', level: 1 } },
              },
            ],
          },
        ],
      },
    },
    'section',
  );
  const copied = commitComposition(
    initial,
    {
      type: 'duplicate',
      id: 'section',
      ids: ['section-copy', 'heading-copy'],
    },
    testRegistry,
  );
  assert.equal(copied.result.ok, true);
  assert.equal(copied.history.past.length, 1);
  assert.deepEqual(
    copied.history.document.root.sections.map((section) => section.id),
    ['section', 'section-copy'],
  );
  assert.equal(copied.history.document.root.sections[1]?.content[0]?.id, 'heading-copy');
  assert.deepEqual(undoTreeHistory(copied.history).document, initial.document);
  assert.deepEqual(redoTreeHistory(undoTreeHistory(copied.history)).document, copied.history.document);
  const rejected = commitComposition(
    copied.history,
    {
      type: 'duplicate',
      id: 'section-copy',
      ids: ['section', 'new-heading'],
    },
    testRegistry,
  );
  assert.equal(rejected.result.ok, false);
  assert.equal(rejected.history, copied.history);
});

test('rejects duplicate operations at the row slot and tree node limits without changing history', () => {
  const rowHistory = createTreeHistory({
    ...empty,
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
              columns: Array.from({ length: 4 }, (_, index) => ({
                id: `column-${index}`,
                type: 'column',
                responsive: { base: { span: 1 } },
                content: [],
              })),
            },
          ],
        },
      ],
    },
  });
  const rowRejected = commitComposition(
    rowHistory,
    {
      type: 'duplicate',
      id: 'column-0',
      ids: ['column-overflow'],
    },
    testRegistry,
  );
  assert.equal(rowRejected.result.ok, false);
  assert.equal(rowRejected.history, rowHistory);

  const fullHistory = createTreeHistory({
    ...empty,
    root: {
      ...empty.root,
      sections: Array.from({ length: 499 }, (_, index) => ({
        id: `section-${index}`,
        type: 'section',
        responsive: { base: {} },
        content: [],
      })),
    },
  });
  const sizeRejected = commitComposition(
    fullHistory,
    {
      type: 'duplicate',
      id: 'section-0',
      ids: ['section-overflow'],
    },
    testRegistry,
  );
  assert.equal(sizeRejected.result.ok, false);
  assert.equal(sizeRejected.history, fullHistory);
});

test('caps the actual adapter undo stack at 50 commits and never undoes the retained baseline', () => {
  let history = createTreeHistory(empty, 'page');
  for (let index = 0; index < 51; index++) {
    const inserted = commitComposition(
      history,
      {
        type: 'insert',
        node: {
          id: `section-${index}`,
          type: 'section',
          responsive: { base: {} },
          content: [],
        },
        destination: { parentId: 'page', slot: 'sections', index },
      },
      testRegistry,
    );
    assert.equal(inserted.result.ok, true);
    history = inserted.history;
  }
  assert.equal(history.past.length, 50);
  for (let index = 0; index < 50; index++) history = undoTreeHistory(history);
  assert.deepEqual(history.document.root.sections.map((section) => section.id), ['section-0']);
  assert.equal(undoTreeHistory(history), history);
  for (let index = 0; index < 50; index++) history = redoTreeHistory(history);
  assert.equal(history.document.root.sections.length, 51);
  assert.equal(redoTreeHistory(history), history);
});