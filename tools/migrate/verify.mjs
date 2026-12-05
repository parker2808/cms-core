import { createHash } from 'node:crypto';

import { pageExportTables } from './inventory.mjs';
import { sourcePageColumns, targetPageColumns } from './schema.mjs';

const mediaReference = /^(?:mediaId|mediaIds|imageId|imageIds|assetId|assetIds|coverId|avatarId|resume(?:En|Vi)?Id|imageUrl|mediaUrl|assetUrl|publicId)$/i;
const lilpPublicMediaPath = /\/api\/public\/media\//i;
const cloudinaryUploadUrl =
  /https?:\/\/res\.cloudinary\.com\/[^/\s<>"'`)\]]+\/(?:image|video|raw)\/upload\//i;
const cloudinaryHostMention = /\bres\.cloudinary\.com\b/i;
const requiredColumns = Object.freeze({
  page: ['key', 'locale', 'createdAt', 'updatedAt', 'draftTreeRevision'],
  page_version: ['pageId', 'version', 'snapshot', 'createdAt'],
  page_block: ['pageId', 'type', 'key', 'schemaVersion', 'props', 'layout', 'surface', 'sortOrder', 'isVisible', 'createdAt', 'updatedAt'],
});

export function toImportTargetVersionRow(sourceRow) {
  return {
    ...sourceRow,
    createdById: null,
    importSourceCreatedById: sourceRow.createdById,
  };
}

export function isTargetPageVersionSnapshot(rows) {
  return rows.some((row) => Object.hasOwn(row, 'importSourceCreatedById'));
}

function isAllowedEmbeddedMediaString(value) {
  return lilpPublicMediaPath.test(value) || cloudinaryUploadUrl.test(value);
}

function assertEmbeddedMediaString(value) {
  if (isAllowedEmbeddedMediaString(value)) return;
  if (cloudinaryHostMention.test(value)) {
    throw new TypeError('Broken embedded media reference');
  }
}

function assertNoUnresolvedMedia(value) {
  if (typeof value === 'string') {
    assertEmbeddedMediaString(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) assertNoUnresolvedMedia(item);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (mediaReference.test(key) && item !== null && item !== '' && (!Array.isArray(item) || item.length)) {
        throw new TypeError('Unresolved embedded media reference');
      }
      assertNoUnresolvedMedia(item);
    }
  }
}

function assertRowContract(table, row, shape) {
  const expected = shape === 'target' ? targetPageColumns[table] : sourcePageColumns[table];
  if (Object.keys(row).length !== expected.length || expected.some((column) => !Object.hasOwn(row, column))) {
    throw new TypeError(`Invalid column schema in ${table}`);
  }
  if (requiredColumns[table].some((column) => row[column] === null || row[column] === undefined)) {
    throw new TypeError(`Missing required column in ${table}`);
  }
  if (!Number.isSafeInteger(row.id) || row.id <= 0) throw new TypeError(`Invalid row identity in ${table}`);
  if (table === 'page' && (typeof row.draftTreeRevision !== 'string' || !/^(0|[1-9]\d*)$/.test(row.draftTreeRevision))) {
    throw new TypeError('Invalid draft tree revision');
  }
  if (table === 'page_version' && shape === 'source' && Object.hasOwn(row, 'importSourceCreatedById')) {
    throw new TypeError('Invalid column schema in page_version');
  }
  if (table === 'page_version' && shape === 'target') {
    if (row.createdById !== null) throw new TypeError('Imported target must leave createdById null');
    const auditId = row.importSourceCreatedById;
    if (auditId !== null && (!Number.isSafeInteger(auditId) || auditId <= 0)) {
      throw new TypeError('Invalid import provenance column in page_version');
    }
  }
  for (const column of table === 'page' ? ['draftTree'] : table === 'page_version' ? ['snapshot'] : ['props']) {
    assertNoUnresolvedMedia(row[column]);
  }
}

export function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value))
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  throw new TypeError('Snapshot contains an unsupported value; encode dates, decimals and BIGINTs as strings');
}

function digest(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function indexRows(table, rows, shape) {
  if (!Array.isArray(rows)) throw new TypeError(`Missing snapshot table: ${table}`);
  const indexed = new Map();
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new TypeError(`Invalid snapshot row in ${table}`);
    }
    assertRowContract(table, row, shape);
    const keys = ['id'];
    if (keys.some((key) => row[key] === null || row[key] === undefined)) {
      throw new TypeError(`Missing row identity in ${table}`);
    }
    const identity = canonical(keys.map((key) => row[key]));
    if (indexed.has(identity)) throw new TypeError(`Duplicate row identity in ${table}`);
    indexed.set(identity, { row, hash: digest(row) });
  }
  return indexed;
}

function publishedTrees(pages, versions) {
  const trees = new Map();
  for (const [identity, { row }] of pages) {
    if (row.publishedVersionId === null) continue;
    if (row.publishedVersionId === undefined) throw new TypeError('Missing published version pointer');
    const version = versions.get(canonical([row.publishedVersionId]))?.row;
    if (!version || canonical(version.pageId) !== canonical(row.id)) {
      throw new TypeError('Invalid published version reference');
    }
    trees.set(identity, digest(version.snapshot));
  }
  return trees;
}

function assertPageReferences(indexes) {
  const pages = indexes.get('page');
  for (const table of ['page_version', 'page_block']) {
    for (const { row } of indexes.get(table).values()) {
      if (!pages.has(canonical([row.pageId]))) {
        throw new TypeError(`Invalid page reference in ${table}`);
      }
    }
  }
}

export function verifySnapshots(source, target) {
  for (const snapshot of [source, target]) {
    if (Object.keys(snapshot).some((table) => !pageExportTables.includes(table))) {
      throw new TypeError('Unapproved export table');
    }
  }
  const targetImportedVersions = isTargetPageVersionSnapshot(target.page_version);
  const sourceIndexes = new Map();
  const targetIndexes = new Map();
  const tables = {};
  let ok = true;

  for (const table of pageExportTables) {
    const sourceShape = 'source';
    const targetShape = table === 'page_version' && targetImportedVersions ? 'target' : 'source';
    const sourceRows = indexRows(table, source[table], sourceShape);
    const targetRows = indexRows(table, target[table], targetShape);
    sourceIndexes.set(table, sourceRows);
    targetIndexes.set(table, targetRows);
    const identities = new Set([...sourceRows.keys(), ...targetRows.keys()]);
    let mismatches = 0;
    for (const identity of identities) {
      const sourceEntry = sourceRows.get(identity);
      const targetEntry = targetRows.get(identity);
      let sourceHash = sourceEntry?.hash;
      let targetHash = targetEntry?.hash;
      if (table === 'page_version' && targetImportedVersions && sourceEntry?.row) {
        sourceHash = digest(toImportTargetVersionRow(sourceEntry.row));
      }
      if (sourceHash !== targetHash) mismatches++;
    }
    tables[table] = { sourceCount: sourceRows.size, targetCount: targetRows.size, mismatches };
    if (mismatches) ok = false;
  }

  assertPageReferences(sourceIndexes);
  assertPageReferences(targetIndexes);
  const sourceTrees = publishedTrees(sourceIndexes.get('page'), sourceIndexes.get('page_version'));
  const targetTrees = publishedTrees(targetIndexes.get('page'), targetIndexes.get('page_version'));
  let publishedTreeMismatches = 0;
  for (const identity of new Set([...sourceTrees.keys(), ...targetTrees.keys()])) {
    if (sourceTrees.get(identity) !== targetTrees.get(identity)) publishedTreeMismatches++;
  }
  if (publishedTreeMismatches) ok = false;
  return {
    ok,
    tables,
    publishedTrees: {
      sourceCount: sourceTrees.size,
      targetCount: targetTrees.size,
      mismatches: publishedTreeMismatches,
    },
  };
}