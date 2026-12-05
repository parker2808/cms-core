export const bundleVersion = 1;

export const payloadEncryption = 'age-armor-v1';

const pageTableColumns = Object.freeze([
  'id', 'key', 'title', 'locale', 'seoTitleEn', 'seoTitleVi',
  'seoDescriptionEn', 'seoDescriptionVi', 'publishedVersionId',
  'publishedAt', 'createdAt', 'updatedAt', 'draftTree', 'draftTreeRevision',
]);

const pageBlockTableColumns = Object.freeze([
  'id', 'pageId', 'type', 'key', 'schemaVersion', 'props', 'layout',
  'surface', 'sortOrder', 'isVisible', 'createdAt', 'updatedAt',
]);

export const sourcePageColumns = Object.freeze({
  page: pageTableColumns,
  page_version: Object.freeze([
    'id', 'pageId', 'version', 'snapshot', 'note', 'createdById', 'createdAt',
  ]),
  page_block: pageBlockTableColumns,
});

export const targetPageColumns = Object.freeze({
  page: pageTableColumns,
  page_version: Object.freeze([
    'id', 'pageId', 'version', 'snapshot', 'note', 'createdById', 'importSourceCreatedById', 'createdAt',
  ]),
  page_block: pageBlockTableColumns,
});

/** Bundle manifest and source export shape (legacy alias). */
export const pageColumns = sourcePageColumns;