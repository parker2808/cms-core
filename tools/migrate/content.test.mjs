import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assertRuntimeBlockTypes, assertTargetContent } from './content.mjs';
import { syntheticSnapshot } from './fixture.mjs';

test('maps the source fixture to host tree and legacy Page formats without changing bytes', () => {
  const snapshot = syntheticSnapshot();
  assert.equal(assertTargetContent(snapshot), snapshot);
});

test('rejects starter tree components and unrenderable published versions', () => {
  const starter = syntheticSnapshot();
  starter.page[0].draftTree.root.sections[0].content[0].componentType = 'heading';
  assert.throws(() => assertTargetContent(starter), /public host/);

  const published = syntheticSnapshot();
  published.page_version[0].snapshot = {
    format: 'tree', snapshotVersion: 1, seo: published.page_version[0].snapshot.seo,
    tree: { schemaVersion: 1, root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [] } },
  };
  assert.throws(() => assertTargetContent(published), /Tree is not valid/);
});

test('rejects legacy blocks outside the host registry', () => {
  const snapshot = syntheticSnapshot();
  snapshot.page_version[0].snapshot.blocks[0].type = 'heading';
  assert.throws(() => assertTargetContent(snapshot), /Legacy block is not valid/);
});

test('rejects legacy block keys the public API reader would reject', () => {
  const reject = /Legacy block is not valid|Unsupported Page version snapshot/;
  for (const key of ['heroMain', 'body_1']) {
    const versionSnapshot = syntheticSnapshot();
    versionSnapshot.page_version[0].snapshot.blocks[0].key = key;
    assert.throws(() => assertTargetContent(versionSnapshot), reject);
    const blockRow = syntheticSnapshot();
    blockRow.page_block[0].key = key;
    assert.throws(() => assertTargetContent(blockRow), /Legacy block is not valid/);
  }
});

test('rejects legacy props that the host cannot render and disabled runtime types', () => {
  for (const table of ['page_version', 'page_block']) {
    const snapshot = syntheticSnapshot();
    const value = table === 'page_version' ? snapshot.page_version[0].snapshot.blocks[0]
      : snapshot.page_block[0];
    value.props = { bad: true };
    assert.throws(() => assertTargetContent(snapshot), /Legacy block is not valid/);
  }
  const snapshot = syntheticSnapshot();
  assert.throws(() => assertRuntimeBlockTypes(snapshot, 'hero'), /disabled by CMS_BLOCK_TYPES/);
  assert.throws(() => assertRuntimeBlockTypes(snapshot, ''), /disabled by CMS_BLOCK_TYPES/);
  assert.doesNotThrow(() => assertRuntimeBlockTypes(snapshot, 'prose'));
  assert.doesNotThrow(() => assertRuntimeBlockTypes(snapshot, ' prose , hero '));
  snapshot.page_block[0].layout = 'THREE';
  assert.throws(() => assertTargetContent(snapshot), /Legacy block is not valid/);
});
