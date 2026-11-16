import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ConflictException, NotFoundException } from '@nestjs/common';

import type { Database } from '../src/database.js';
import { PagesService } from '../src/pages.js';

const tree = {
  schemaVersion: 1,
  root: {
    id: 'root', type: 'page', responsive: { base: {} },
    sections: [{
      id: 'section', type: 'section', responsive: { base: {} },
      content: [{ id: 'heading', type: 'component', componentType: 'heading',
        responsive: { base: { text: 'Home', level: 1 } } }],
    }],
  },
};

test('draft writes enforce the current revision and preserve validated trees', async () => {
  let revisions = 0;
  const database = {
    page: {
      findUnique: async () => ({ id: 9, key: 'HOME', draftTreeRevision: BigInt(revisions),
        draftTree: null, blocks: [], publishedVersion: null }),
      updateMany: async () => { revisions += 1; return { count: 1 }; },
    },
  } as unknown as Database;
  const pages = new PagesService(database);
  assert.deepEqual(await pages.saveTree('home', { expectedRevision: '0', tree }),
    { mode: 'tree', revision: '1', tree });
  await assert.rejects(pages.saveTree('home', { expectedRevision: '0', tree }),
    (error: unknown) => error instanceof ConflictException && error.getStatus() === 409);
  assert.equal(revisions, 1);
});

test('anonymous public reads never fall through to a private draft', async () => {
  const database = { page: { findUnique: async () => ({ id: 9, draftTree: tree,
    publishedVersion: null }) } } as unknown as Database;
  await assert.rejects(new PagesService(database).getPublic('home', 'en'), NotFoundException);
});

test('published tree returns the stored snapshot, not the current draft', async () => {
  const seo = { seoTitleEn: 'Published', seoTitleVi: 'Đã xuất bản',
    seoDescriptionEn: null, seoDescriptionVi: null };
  const database = { page: { findUnique: async () => ({ id: 9, draftTree: { invalid: true },
    publishedVersion: { pageId: 9, snapshot: { format: 'tree', snapshotVersion: 1,
      seo, tree } } }) } } as unknown as Database;
  assert.deepEqual(await new PagesService(database).getPublic('home', 'vi'), {
    key: 'home', seo: { title: 'Đã xuất bản', description: null, lang: 'vi' }, tree,
  });
});
