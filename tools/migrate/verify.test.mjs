import assert from 'node:assert/strict';
import { test } from 'node:test';

import { syntheticSnapshot } from './fixture.mjs';
import { toImportTargetVersionRow, verifySnapshots } from './verify.mjs';

const snapshot = syntheticSnapshot;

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
  target.page_version[0].snapshot = Object.fromEntries(
    Object.entries(target.page_version[0].snapshot).reverse());
  target.page[0].draftTree = Object.fromEntries(
    Object.entries(target.page[0].draftTree).reverse());
  target.page_version[0] = Object.fromEntries(Object.entries(target.page_version[0]).reverse());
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
  source.page_block[0].pageId = 2;
  assert.throws(() => verifySnapshots(source, snapshot()), /Invalid page reference in page_block/);
  source.page_block[0].pageId = 1;
  source.page_version[0].pageId = 2;
  assert.throws(() => verifySnapshots(source, snapshot()), /Invalid page reference in page_version/);
});

test('rejects incomplete or extra columns and unresolved embedded media ids', () => {
  const source = snapshot();
  delete source.page[0].seoTitleVi;
  assert.throws(() => verifySnapshots(source, snapshot()), /Invalid column schema in page/);
  source.page[0].seoTitleVi = null;
  source.page[0].unknownColumn = 'synthetic';
  assert.throws(() => verifySnapshots(source, snapshot()), /Invalid column schema in page/);
  delete source.page[0].unknownColumn;
  source.page[0].key = null;
  assert.throws(() => verifySnapshots(source, snapshot()), /Missing required column in page/);
  source.page[0].key = 'synthetic';
  source.page[0].draftTreeRevision = 1;
  assert.throws(() => verifySnapshots(source, snapshot()), /Invalid draft tree revision/);
  source.page[0].draftTreeRevision = '1';
  source.page_block[0].props = { nested: [{ mediaId: 3 }] };
  assert.throws(() => verifySnapshots(source, snapshot()), /Unresolved embedded media reference/);
});

test('accepts non-null source createdById and maps it onto target audit column', () => {
  const source = snapshot();
  source.page_version[0].createdById = 7;
  assert.equal(verifySnapshots(source, cloneSnapshot(source)).ok, true);
  const target = cloneSnapshot(source);
  target.page_version[0] = toImportTargetVersionRow(target.page_version[0]);
  assert.equal(verifySnapshots(source, target).ok, true);
  target.page_version[0].importSourceCreatedById = 8;
  assert.equal(verifySnapshots(source, target).ok, false);
  target.page_version[0].importSourceCreatedById = 7;
  target.page_version[0].createdById = 9;
  assert.throws(() => verifySnapshots(source, target), /Imported target must leave createdById null/);
});

test('allows Cloudinary and lil.p media URL strings but rejects broken cloudinary links', () => {
  const cases = [
    (source) => {
      source.page[0].draftTree.root.sections[0].content[1].responsive.base.body.vi =
        '![ảnh](/api/public/media/synthetic.png)';
    },
    (source) => {
      source.page_version[0].snapshot.blocks[0].props.body.en =
        '[asset](https://example.test/api/public/media/synthetic.png?w=640)';
    },
    (source) => {
      source.page_block[0].props = { body: { en: 'See /api/public/media/synthetic.png for details' } };
    },
    (source) => {
      source.page_block[0].props = { nested: ['https://res.cloudinary.com/synthetic/image/upload/synthetic.png'] };
    },
  ];
  for (const putMediaInSnapshot of cases) {
    const source = snapshot();
    putMediaInSnapshot(source);
    assert.equal(verifySnapshots(source, cloneSnapshot(source)).ok, true);
  }

  const source = snapshot();
  source.page_block[0].props = { body: { en: '[ordinary link](https://example.test/about)' } };
  assert.equal(verifySnapshots(source, cloneSnapshot(source)).ok, true);

  source.page_block[0].props = { body: { en: 'https://res.cloudinary.com/synthetic/image/broken.png' } };
  assert.throws(() => verifySnapshots(source, cloneSnapshot(source)), /Broken embedded media reference/);
});

test('fails closed if the export tries to include users or other unapproved data', () => {
  const source = snapshot();
  source.user = [{ id: 1, passwordHash: 'synthetic-only' }];
  assert.throws(() => verifySnapshots(source, snapshot()), /Unapproved export table/);
});