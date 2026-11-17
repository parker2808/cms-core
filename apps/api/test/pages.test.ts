import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import type { Database } from '../src/database.js';
import { PagesService } from '../src/pages.js';

const tree = {
  schemaVersion: 1,
  root: {
    id: 'root', type: 'page', responsive: { base: {} },
    sections: [{
      id: 'section', type: 'section', responsive: { base: {} },
      content: [{ id: 'hero', type: 'component', componentType: 'hero',
        responsive: { base: { primaryCta: { label: { en: 'Projects', vi: 'Dự án' }, href: '/projects' },
          showDiagram: true, showAvailability: true } } }],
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
  const starterTree = structuredClone(tree);
  starterTree.root.sections[0]!.content[0]!.componentType = 'heading';
  await assert.rejects(pages.saveTree('home', { expectedRevision: '1', tree: starterTree }),
    BadRequestException);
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
    publishedVersion: { pageId: 9, version: 1, snapshot: { format: 'tree', snapshotVersion: 1,
      seo, tree } } }) } } as unknown as Database;
  assert.deepEqual(await new PagesService(database).getPublic('home', 'vi'), {
    contractVersion: 1, publishedVersion: 1,
    page: { key: 'home', seo: { title: 'Đã xuất bản', description: null, lang: 'vi' }, tree },
  });
});

test('EN/VI tree and legacy published DTOs match shared consumer fixtures', async () => {
  const seo = { seoTitleEn: 'Home', seoTitleVi: 'Trang chủ',
    seoDescriptionEn: null, seoDescriptionVi: null };
  const legacy = { seo, blocks: [{ type: 'prose', key: 'body', schemaVersion: 1,
    props: { body: { en: 'English body', vi: 'Nội dung Việt' } },
    layout: 'ONE', surface: 'PLAIN', sortOrder: 0, isVisible: true }] };
  const fullTree = JSON.parse(readFileSync(new URL('../../../fixtures/public-pages/tree-en.json',
    import.meta.url), 'utf8')) as { page: { tree: unknown } };
  const oldAllowed = process.env.CMS_BLOCK_TYPES;
  process.env.CMS_BLOCK_TYPES = 'prose';
  try {
    for (const format of ['tree', 'legacy'] as const) {
      const snapshot = format === 'tree'
        ? { format: 'tree', snapshotVersion: 1, seo, tree: fullTree.page.tree } : legacy;
      const database = { page: { findUnique: async () => ({ id: 9,
        publishedVersion: { pageId: 9, version: 1, snapshot } }) } } as unknown as Database;
      for (const lang of ['en', 'vi'] as const) {
        const expected = JSON.parse(readFileSync(new URL(
          `../../../fixtures/public-pages/${format}-${lang}.json`, import.meta.url), 'utf8'));
        assert.deepEqual(await new PagesService(database).getPublic('home', lang), expected);
      }
    }
  } finally {
    if (oldAllowed === undefined) delete process.env.CMS_BLOCK_TYPES;
    else process.env.CMS_BLOCK_TYPES = oldAllowed;
  }
});
