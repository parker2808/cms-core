import { pageExportTables } from './inventory.mjs';

export function syntheticSnapshot() {
  const tables = Object.fromEntries(pageExportTables.map((table) => [table, []]));
  const seo = { seoTitleEn: 'Home', seoTitleVi: 'Trang chủ',
    seoDescriptionEn: null, seoDescriptionVi: null };
  const prose = { type: 'prose', key: 'body', schemaVersion: 1,
    props: { body: { en: 'English body', vi: 'Nội dung Việt' } },
    layout: 'ONE', surface: 'PLAIN', sortOrder: 0, isVisible: true };
  const tree = { schemaVersion: 1, root: { id: 'page', type: 'page', responsive: { base: {} },
    sections: [{ id: 'section', type: 'section', responsive: { base: {} }, content: [
      { id: 'hero', type: 'component', componentType: 'hero', responsive: { base: {
        primaryCta: { label: { en: 'Projects', vi: 'Dự án' }, href: '/projects' },
        showDiagram: true, showAvailability: true,
      } } },
      { id: 'prose', type: 'component', componentType: 'prose', responsive: { base: prose.props } },
    ] }] } };
  tables.page = [{ id: 1, key: 'HOME', title: null, locale: 'en', ...seo,
    publishedVersionId: 4, publishedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    draftTree: tree, draftTreeRevision: '1' }];
  tables.page_version = [{ id: 4, pageId: 1, version: 1, snapshot: { seo, blocks: [prose] },
    note: null, createdById: null, createdAt: '2026-01-01T00:00:00.000Z' }];
  tables.page_block = [{ id: 8, pageId: 1, ...prose,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }];
  return tables;
}
