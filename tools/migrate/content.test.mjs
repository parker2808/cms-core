import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assertTargetContent } from './content.mjs';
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
