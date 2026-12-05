import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { decryptArmored, encryptPlaintext } from './age-crypto.mjs';
import { assertRuntimeBlockTypes, assertTargetContent } from './content.mjs';
import { pageExportTables } from './inventory.mjs';
import { bundleVersion, pageColumns, payloadEncryption, sourcePageColumns, targetPageColumns } from './schema.mjs';
import { canonical, toImportTargetVersionRow, verifySnapshots } from './verify.mjs';

const format = 'cms-page-ndjson';
const schemaSha256 = sha256(canonical(pageColumns));

function encryptedTableFile(table) {
  return `${table}.ndjson.age`;
}

function expectedBundleFiles() {
  return ['manifest.json', ...pageExportTables.map((table) => encryptedTableFile(table))].sort();
}
const jsonColumns = new Set(['draftTree', 'snapshot', 'props']);
const dateColumns = new Set(['publishedAt', 'createdAt', 'updatedAt']);
const maximumRows = 100000;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function emptySnapshot() {
  return Object.fromEntries(pageExportTables.map((table) => [table, []]));
}

function normalize(rows) {
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key,
    value === null ? null : dateColumns.has(key) && value instanceof Date ? value.toISOString()
      : jsonColumns.has(key) && typeof value === 'string' ? JSON.parse(value)
        : key === 'draftTreeRevision' ? String(value)
          : key === 'isVisible' ? Boolean(value) : value,
  ])));
}

function publishedChecksum(snapshot) {
  const versions = new Map(snapshot.page_version.map((version) => [version.id, version]));
  return sha256(snapshot.page.filter((page) => page.publishedVersionId !== null)
    .map((page) => `${page.id}:${sha256(canonical(versions.get(page.publishedVersionId)?.snapshot))}\n`).join(''));
}

function assertColumns(table, columns, columnsByTable = sourcePageColumns) {
  const expected = columnsByTable[table];
  if (columns.length !== expected.length || expected.some((column) => !columns.includes(column))) {
    throw new TypeError(`Unexpected database schema: ${table}`);
  }
}

export function assertSelectStatement(statement) {
  if (!/^SELECT\s/i.test(statement) || /[;#]|--|\/\*|\*\/|\b(?:INTO|FOR\s+UPDATE|LOCK\s+IN\s+SHARE\s+MODE)\b/i.test(statement)) {
    throw new TypeError('Exporter allows SELECT only');
  }
}

async function sourceSelect(connection, statement, params = []) {
  assertSelectStatement(statement);
  const [rows] = await connection.execute(statement, params);
  return rows;
}

export async function assertDatabaseColumns(connection, columnsByTable = sourcePageColumns, select = sourceSelect) {
  for (const table of pageExportTables) {
    const rows = await select(connection,
      'SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION', [table]);
    assertColumns(table, rows.map((row) => row.COLUMN_NAME), columnsByTable);
  }
}

export async function readSourceSnapshot(connection) {
  const isolation = await sourceSelect(connection, 'SELECT @@transaction_isolation AS isolation');
  if (isolation.length !== 1 || isolation[0].isolation !== 'REPEATABLE-READ') {
    throw new TypeError('Repeatable-read isolation required');
  }
  await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
  try {
    const [{ snapshotMarker }] = await sourceSelect(connection, 'SELECT CURRENT_TIMESTAMP(3) AS snapshotMarker');
    if (!(snapshotMarker instanceof Date)) throw new TypeError('Missing snapshot marker');
    await assertDatabaseColumns(connection, sourcePageColumns);
    const snapshot = emptySnapshot();
    for (const table of pageExportTables) {
      const columnList = sourcePageColumns[table].map((key) => `\`${key}\``).join(', ');
      let lastId = 0;
      while (true) {
        const rows = normalize(await sourceSelect(connection,
          `SELECT ${columnList} FROM \`${table}\` WHERE id > ? ORDER BY id LIMIT ?`, [lastId, 500]));
        snapshot[table].push(...rows);
        if (snapshot[table].length > maximumRows) throw new TypeError('Snapshot row limit exceeded');
        if (rows.length < 500) break;
        if (!Number.isSafeInteger(rows.at(-1).id) || rows.at(-1).id <= lastId) {
          throw new TypeError('Non-monotonic source IDs');
        }
        lastId = rows.at(-1).id;
      }
    }
    if (!verifySnapshots(snapshot, snapshot).ok) throw new TypeError('Invalid source snapshot');
    assertTargetContent(snapshot);
    return { snapshot, snapshotMarker: snapshotMarker.toISOString() };
  } finally {
    await connection.query('ROLLBACK');
  }
}

async function assertOutsideRepos(destination) {
  let directory = await realpath(path.dirname(path.resolve(destination)));
  while (true) {
    try {
      await lstat(path.join(directory, '.git'));
      throw new TypeError('Bundle must stay outside a repository');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
}

export async function writeBundle(snapshot, destination, sourceCommit, snapshotMarker, ageIdentityFile) {
  if (typeof ageIdentityFile !== 'string' || !ageIdentityFile) {
    throw new TypeError('Missing age identity file');
  }
  if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new TypeError('Source commit must be a full SHA');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(snapshotMarker)) {
    throw new TypeError('Missing consistent snapshot timestamp');
  }
  if (path.basename(destination).startsWith('.')) throw new TypeError('Invalid bundle destination');
  await assertOutsideRepos(destination);
  try {
    await lstat(destination);
    throw new TypeError('Bundle destination already exists');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!verifySnapshots(snapshot, snapshot).ok) throw new TypeError('Invalid source snapshot');
  assertTargetContent(snapshot);
  const temporary = await mkdtemp(path.join(path.dirname(path.resolve(destination)), '.cms-page-'));
  try {
    await mkdir(temporary, { recursive: true, mode: 0o700 });
    const tables = {};
    for (const table of pageExportTables) {
      const rows = snapshot[table];
      const bytes = rows.map((row) => `${canonical(row)}\n`).join('');
      const file = encryptedTableFile(table);
      const armored = await encryptPlaintext(bytes, ageIdentityFile);
      await writeFile(path.join(temporary, file), armored, { mode: 0o600, flag: 'wx' });
      tables[table] = { file, count: rows.length, sha256: sha256(bytes) };
    }
    const manifest = { format, version: bundleVersion, payloadEncryption, sourceCommit, schemaSha256,
      snapshotMethod: 'repeatable-read-consistent-transaction', snapshotMarker,
      tables, publishedTreeSha256: publishedChecksum(snapshot) };
    await writeFile(path.join(temporary, 'manifest.json'), `${canonical(manifest)}\n`, { mode: 0o600, flag: 'wx' });
    await rename(temporary, destination);
    return { tables: Object.fromEntries(pageExportTables.map((table) => [table, tables[table].count])) };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

export async function readBundle(directory, ageIdentityFile) {
  if (typeof ageIdentityFile !== 'string' || !ageIdentityFile) {
    throw new TypeError('Missing age identity file');
  }
  await assertOutsideRepos(directory);
  const directoryStat = await lstat(directory);
  if (!directoryStat.isDirectory() || (directoryStat.mode & 0o077) !== 0) {
    throw new TypeError('Bundle must be a private directory');
  }
  const names = (await readdir(directory)).sort();
  if (canonical(names) !== canonical(expectedBundleFiles())) {
    throw new TypeError('Unexpected bundle files');
  }
  for (const name of names) {
    const stat = await lstat(path.join(directory, name));
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 64 * 1024 * 1024) {
      throw new TypeError('Bundle files must be private and bounded');
    }
  }
  const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'));
  if (manifest.format !== format || manifest.version !== bundleVersion || manifest.payloadEncryption !== payloadEncryption ||
    manifest.schemaSha256 !== schemaSha256 || manifest.snapshotMethod !== 'repeatable-read-consistent-transaction' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(manifest.snapshotMarker) ||
    !/^[a-f0-9]{40}$/.test(manifest.sourceCommit) || !/^[a-f0-9]{64}$/.test(manifest.publishedTreeSha256) ||
    canonical(Object.keys(manifest.tables).sort()) !== canonical([...pageExportTables].sort())) {
    throw new TypeError('Unsupported bundle manifest');
  }
  const snapshot = emptySnapshot();
  for (const table of pageExportTables) {
    const file = encryptedTableFile(table);
    const metadata = manifest.tables[table];
    if (metadata.file !== file || !Number.isSafeInteger(metadata.count) || metadata.count < 0 ||
      !/^[a-f0-9]{64}$/.test(metadata.sha256)) throw new TypeError('Invalid bundle table manifest');
    let bytes;
    try {
      bytes = await decryptArmored(await readFile(path.join(directory, file), 'utf8'), ageIdentityFile);
    } catch {
      throw new TypeError('Bundle decryption failed');
    }
    if (sha256(bytes) !== metadata.sha256) throw new TypeError('Bundle checksum mismatch');
    const lines = bytes === '' ? [] : bytes.endsWith('\n') ? bytes.slice(0, -1).split('\n') : [];
    if (lines.length !== metadata.count || lines.length > maximumRows) throw new TypeError('Bundle row count mismatch');
    snapshot[table] = lines.map((line) => JSON.parse(line));
    if (lines.some((line, index) => line !== canonical(snapshot[table][index]))) {
      throw new TypeError('Noncanonical bundle row');
    }
    if (snapshot[table].some((row, index) => index > 0 && snapshot[table][index - 1].id >= row.id)) {
      throw new TypeError('Bundle rows not ID-sorted');
    }
  }
  if (!verifySnapshots(snapshot, snapshot).ok || publishedChecksum(snapshot) !== manifest.publishedTreeSha256) {
    throw new TypeError('Invalid bundle integrity');
  }
  assertTargetContent(snapshot);
  return snapshot;
}

function importRow(table, row) {
  if (table === 'page_version') return toImportTargetVersionRow(row);
  return row;
}

export async function readTargetSnapshot(connection) {
  await assertDatabaseColumns(connection, targetPageColumns);
  const snapshot = emptySnapshot();
  for (const table of pageExportTables) {
    const [rows] = await connection.execute(`SELECT * FROM \`${table}\` ORDER BY id LIMIT ${maximumRows + 1}`);
    if (rows.length > maximumRows) throw new TypeError('Target row limit exceeded');
    snapshot[table] = normalize(rows);
  }
  return snapshot;
}

export async function verifyImportedBundle(connection, directory, ageIdentityFile) {
  const source = await readBundle(directory, ageIdentityFile);
  assertRuntimeBlockTypes(source);
  await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');
  try {
    const target = await readTargetSnapshot(connection);
    const report = verifySnapshots(source, target);
    const tableBytesMatch = pageExportTables.every((table) => {
      const expected = table === 'page_version'
        ? source[table].map((row) => `${canonical(toImportTargetVersionRow(row))}\n`).join('')
        : source[table].map((row) => `${canonical(row)}\n`).join('');
      const actual = target[table].map((row) => `${canonical(row)}\n`).join('');
      return sha256(actual) === sha256(expected);
    });
    if (!report.ok || !tableBytesMatch) {
      throw new TypeError('Target counts or checksums differ from bundle');
    }
    return report;
  } finally {
    await connection.query('ROLLBACK');
  }
}

function sqlValue(key, value) {
  if (value === null) return null;
  if (jsonColumns.has(key)) return JSON.stringify(value);
  if (dateColumns.has(key)) return new Date(value);
  return key === 'isVisible' ? Number(value) : value;
}

async function insertRows(connection, table, rows, omitPublishedPointer = false) {
  const columns = targetPageColumns[table];
  const sql = `INSERT INTO \`${table}\` (${columns.map((key) => `\`${key}\``).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  for (const row of rows) {
    const imported = importRow(table, row);
    await connection.execute(sql, columns.map((key) => sqlValue(key, omitPublishedPointer && key === 'publishedVersionId' ? null : imported[key])));
  }
}

export async function importSnapshot(connection, snapshot) {
  if (!verifySnapshots(snapshot, snapshot).ok) throw new TypeError('Invalid import snapshot');
  assertTargetContent(snapshot);
  assertRuntimeBlockTypes(snapshot);
  await connection.beginTransaction();
  try {
    await assertDatabaseColumns(connection, targetPageColumns);
    const existing = await readTargetSnapshot(connection);
    const existingCount = pageExportTables.reduce((sum, table) => sum + existing[table].length, 0);
    if (existingCount) {
      if (!verifySnapshots(snapshot, existing).ok) throw new TypeError('Target is not identical to bundle');
      await connection.commit();
      return { alreadyImported: true };
    }
    await insertRows(connection, 'page', snapshot.page, true);
    await insertRows(connection, 'page_version', snapshot.page_version);
    await insertRows(connection, 'page_block', snapshot.page_block);
    for (const row of snapshot.page) {
      if (row.publishedVersionId !== null) {
        await connection.execute('UPDATE page SET publishedVersionId = ? WHERE id = ?', [row.publishedVersionId, row.id]);
      }
    }
    const target = await readTargetSnapshot(connection);
    if (!verifySnapshots(snapshot, target).ok) throw new TypeError('Target import verification failed');
    await connection.commit();
    return { alreadyImported: false };
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}
