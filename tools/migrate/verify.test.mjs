import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pageExportTables } from './inventory.mjs';
import { verifySnapshots } from './verify.mjs';

function snapshot() {
  const tables = Object.fromEntries(pageExportTables.map((table) => [table, []]));
  tables.page = [{ id: 1, draftTree: { nodes: [{ kind: 'heading', width: 0.5 }] }, publishedVersionId: 4 }];
  tables.page_version = [{ id: 4, pageId: 1, snapshot: { nodes: [{ kind: 'heading' }] } }];
  return tables;
}

function cloneSnapshot(value) {
  return JSON.parse(JSON.stringify(value));
}

test('compares all approved page tables and published trees without exposing row contents', () => {
  const source = snapshot();
  const target = cloneSnapshot(source);
  target.page[0].draftTree = { nodes: [{ kind: 'paragraph' }] };
  target.page_version[0].snapshot = { nodes: [{ kind: 'paragraph' }] };
  const report = verifySnapshots(source, target);
  assert.equal(report.ok, false);
  assert.equal(report.tables.page.mismatches, 1);
  assert.equal(report.tables.page_version.mismatches, 1);
  assert.equal(report.publishedTrees.mismatches, 1);
  assert.doesNotMatch(JSON.stringify(report), /heading|paragraph/);
});

test('normalizes JSON object key order but not values', () => {
  const source = snapshot();
  const target = cloneSnapshot(source);
  target.page_version[0].snapshot = { nodes: [{ kind: 'heading' }] };
  target.page[0].draftTree = { nodes: [{ kind: 'heading', width: 0.5 }] };
  target.page_version[0] = {
    snapshot: target.page_version[0].snapshot,
    pageId: 1,
    id: 4,
  };
  assert.equal(verifySnapshots(source, target).ok, true);
});

test('fails closed for incomplete tables, invalid versions and lossy numbers', () => {
  const source = snapshot();
  const target = cloneSnapshot(source);
  delete target.page_block;
  assert.throws(() => verifySnapshots(source, target), /Missing snapshot table: page_block/);
  target.page_block = [];
  target.page[0].publishedVersionId = 99;
  assert.throws(() => verifySnapshots(source, target), /Invalid published version reference/);
  target.page[0].publishedVersionId = 4;
  target.page[0].draftTree = { counter: Number.MAX_SAFE_INTEGER + 1 };
  assert.throws(() => verifySnapshots(source, target), /unsupported value/);
});

test('rejects duplicated row identities', () => {
  const source = snapshot();
  source.page.push(cloneSnapshot(source.page[0]));
  assert.throws(() => verifySnapshots(source, snapshot()), /Duplicate row identity in page/);
});

test('rejects orphan blocks and unpublished versions', () => {
  const source = snapshot();
  source.page_block.push({ id: 8, pageId: 2, props: {} });
  assert.throws(() => verifySnapshots(source, snapshot()), /Invalid page reference in page_block/);
  source.page_block = [];
  source.page_version.push({ id: 9, pageId: 2, snapshot: {} });
  assert.throws(() => verifySnapshots(source, snapshot()), /Invalid page reference in page_version/);
});

test('fails closed if the export tries to include users or other unapproved data', () => {
  const source = snapshot();
  source.user = [{ id: 1, passwordHash: 'synthetic-only' }];
  assert.throws(() => verifySnapshots(source, snapshot()), /Unapproved export table/);
});
