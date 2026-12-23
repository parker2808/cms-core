import assert from 'node:assert/strict';
import { test } from 'node:test';

import mariadb from 'mariadb';

import {
  commitAndRollback,
  connectionConfigFromUrl,
  jsonRoundTrip,
  orphanChildInsert,
  transactionOf200Rows,
  txnMode,
} from '../scripts/spike-tidb-probes.mjs';

// Container, not TiDB free: these probes run on the disposable v8.5.8 container only.
const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const KIB = 1024;
const MIB = 1024 * KIB;

async function withConnection(fn) {
  const conn = await mariadb.createConnection({ ...connectionConfigFromUrl(tidbUrl), connectTimeout: 5000 });
  try {
    return await fn(conn);
  } finally {
    await conn.end();
  }
}

function skipOrRequire(t) {
  if (tidbUrl) return false;
  if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
  t.skip('Set STUDIO_TIDB_TEST_URL to run S2h P1 probes against a throwaway container');
  return true;
}

test('S2h P1 T4: @@tidb_txn_mode is pessimistic on the container', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const mode = await withConnection(txnMode);
  assert.equal(mode, 'pessimistic');
});

test('S2h P1 T6: 256 KiB JSON value round-trips equal', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const result = await withConnection((conn) => jsonRoundTrip(conn, 256 * KIB));
  assert.equal(result.equal, true);
  assert.ok(result.docBytes > 256 * KIB);
});

test('S2h P1 T7: 1 MiB JSON value round-trips equal', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const result = await withConnection((conn) => jsonRoundTrip(conn, MIB));
  assert.equal(result.equal, true);
  assert.ok(result.docBytes > MIB);
});

test('S2h P1 T5: 200 rows in one transaction commit (payload bytes, not engine size)', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const result = await withConnection(transactionOf200Rows);
  assert.equal(result.committedRows, 200);
  assert.equal(result.payloadBytes, 200 * 1024);
});

test('S2h P1 T8: orphan child insert is rejected with the observed FK error code', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const code = await withConnection(orphanChildInsert);
  assert.equal(code, 'ER_NO_REFERENCED_ROW_2');
});

test('S2h P1 P2 (raw driver, not Prisma): commit and rollback both observed', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const result = await withConnection(commitAndRollback);
  assert.equal(result.afterCommit, 1);
  assert.equal(result.afterRollback, 1);
});
