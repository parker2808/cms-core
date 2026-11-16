import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { assertSelectStatement, readBundle, readSourceSnapshot, writeBundle } from './bundle.mjs';
import { syntheticSnapshot } from './fixture.mjs';

const sourceCommit = 'a'.repeat(40);
const marker = '2026-01-01T00:00:00.000Z';

test('writes only approved sorted tables with matching manifest and rejects corruption', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'cms-page-fixture-'));
  const destination = path.join(parent, 'bundle');
  try {
    const fixture = syntheticSnapshot();
    const report = await writeBundle(fixture, destination, sourceCommit, marker);
    assert.deepEqual(report.tables, { page: 1, page_version: 1, page_block: 1 });
    assert.deepEqual(await readBundle(destination), fixture);
    await assert.rejects(writeBundle(fixture, destination, sourceCommit, marker), /already exists/);
    await writeFile(path.join(destination, 'page.ndjson'), `${await readFile(path.join(destination, 'page.ndjson'), 'utf8')} `);
    await assert.rejects(readBundle(destination), /checksum mismatch/);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('fails closed on unresolved author and media before writing any bundle', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'cms-page-fixture-'));
  try {
    const fixture = syntheticSnapshot();
    fixture.page_version[0].createdById = 7;
    await assert.rejects(writeBundle(fixture, path.join(parent, 'bundle'), sourceCommit, marker), /Unresolved author/);
    fixture.page_version[0].createdById = null;
    fixture.page_block[0].props.mediaId = 8;
    await assert.rejects(writeBundle(fixture, path.join(parent, 'bundle'), sourceCommit, marker), /Unresolved embedded media/);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('blocks all non-SELECT and mutation-capable SELECT statements', () => {
  for (const statement of ['UPDATE page SET key = ?', 'WITH c AS (DELETE FROM page)',
    'SELECT * FROM page INTO OUTFILE ?', 'SELECT * FROM page; DELETE FROM page',
    'SELECT * FROM page FOR UPDATE', 'SELECT * FROM page -- bypass']) {
    assert.throws(() => assertSelectStatement(statement), /SELECT only/);
  }
  assert.doesNotThrow(() => assertSelectStatement('SELECT * FROM `page` WHERE id > ? ORDER BY id LIMIT ?'));
});

test('source snapshot uses one consistent transaction and always rolls it back', async () => {
  const calls = [];
  const fixture = syntheticSnapshot();
  const connection = {
    async query(statement) { calls.push(statement); },
    async execute(statement, params) {
      calls.push(statement);
      if (statement.startsWith('SELECT @@')) return [[{ isolation: 'REPEATABLE-READ' }]];
      if (statement.startsWith('SELECT CURRENT_TIMESTAMP')) return [[{ snapshotMarker: new Date(marker) }]];
      if (statement.includes('INFORMATION_SCHEMA')) {
        const { pageColumns } = await import('./schema.mjs');
        return [pageColumns[params[0]].map((COLUMN_NAME) => ({ COLUMN_NAME }))];
      }
      const table = statement.match(/FROM `([^`]+)`/)[1];
      return [fixture[table]];
    },
  };
  assert.deepEqual(await readSourceSnapshot(connection), { snapshot: fixture, snapshotMarker: marker });
  assert.equal(calls[1], 'START TRANSACTION WITH CONSISTENT SNAPSHOT');
  assert.equal(calls.at(-1), 'ROLLBACK');
  assert.equal(calls.filter((statement) => statement.startsWith('SELECT *')).length, 3);
  connection.execute = async () => { throw new TypeError('source unavailable'); };
  await assert.rejects(readSourceSnapshot(connection), /source unavailable/);
  assert.equal(calls.at(-1), 'ROLLBACK');
});
