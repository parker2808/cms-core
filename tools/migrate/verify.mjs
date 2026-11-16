import { createHash } from 'node:crypto';

import { pageExportTables } from './inventory.mjs';

function canonical(value) {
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

function indexRows(table, rows) {
  if (!Array.isArray(rows)) throw new TypeError(`Missing snapshot table: ${table}`);
  const indexed = new Map();
  for (const row of rows) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new TypeError(`Invalid snapshot row in ${table}`);
    }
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
  const sourceIndexes = new Map();
  const targetIndexes = new Map();
  const tables = {};
  let ok = true;

  for (const table of pageExportTables) {
    const sourceRows = indexRows(table, source[table]);
    const targetRows = indexRows(table, target[table]);
    sourceIndexes.set(table, sourceRows);
    targetIndexes.set(table, targetRows);
    const identities = new Set([...sourceRows.keys(), ...targetRows.keys()]);
    let mismatches = 0;
    for (const identity of identities) {
      if (sourceRows.get(identity)?.hash !== targetRows.get(identity)?.hash) mismatches++;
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
