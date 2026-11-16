import { pageExportTables } from './inventory.mjs';

export function syntheticSnapshot() {
  const tables = Object.fromEntries(pageExportTables.map((table) => [table, []]));
  tables.page = [{ id: 1, key: 'synthetic', title: null, locale: 'en', seoTitleEn: null, seoTitleVi: null,
    seoDescriptionEn: null, seoDescriptionVi: null, publishedVersionId: 4, publishedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    draftTree: { nodes: [{ kind: 'heading', width: 0.5 }] }, draftTreeRevision: '1' }];
  tables.page_version = [{ id: 4, pageId: 1, version: 1, snapshot: { nodes: [{ kind: 'heading' }] },
    note: null, createdById: null, createdAt: '2026-01-01T00:00:00.000Z' }];
  tables.page_block = [{ id: 8, pageId: 1, type: 'heading', key: 'heading', schemaVersion: 1,
    props: { text: 'synthetic' }, layout: 'ONE', surface: 'PLAIN', sortOrder: 0, isVisible: true,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }];
  return tables;
}
