export const bundleVersion = 1;

export const payloadEncryption = 'age-armor-v1';

export const pageColumns = Object.freeze({
  page: Object.freeze([
    'id', 'key', 'title', 'locale', 'seoTitleEn', 'seoTitleVi',
    'seoDescriptionEn', 'seoDescriptionVi', 'publishedVersionId',
    'publishedAt', 'createdAt', 'updatedAt', 'draftTree', 'draftTreeRevision',
  ]),
  page_version: Object.freeze([
    'id', 'pageId', 'version', 'snapshot', 'note', 'createdById', 'createdAt',
  ]),
  page_block: Object.freeze([
    'id', 'pageId', 'type', 'key', 'schemaVersion', 'props', 'layout',
    'surface', 'sortOrder', 'isVisible', 'createdAt', 'updatedAt',
  ]),
});
