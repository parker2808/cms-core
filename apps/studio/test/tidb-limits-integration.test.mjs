import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  commitAndRollback,
  connectionConfigFromUrl,
  jsonRoundTrip,
  openProbeConnection,
  orphanChildInsert,
  ProbeError,
  transactionOf200Rows,
  txnMode,
} from '../scripts/spike-tidb-probes.mjs';

// Container, not TiDB free: these probes run on the disposable v8.5.8 container only.
const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const KIB = 1024;
const MIB = 1024 * KIB;

async function withConnection(fn) {
  const conn = await openProbeConnection(tidbUrl);
  try {
    return await fn(conn);
  } finally {
    await conn.end();
  }
}

/** Writer and observer are two sessions, so a visibility check cannot see the writer's uncommitted rows. */
async function withTwoConnections(fn) {
  const writer = await openProbeConnection(tidbUrl);
  let observer;
  try {
    observer = await openProbeConnection(tidbUrl);
    return await fn(writer, observer);
  } finally {
    await observer?.end();
    await writer.end();
  }
}

function skipOrRequire(t) {
  if (tidbUrl) return false;
  if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
  t.skip('Set STUDIO_TIDB_TEST_URL to run S2h P1 probes against a throwaway container');
  return true;
}

/** An error that left the module must be a ProbeError whose only content is its code. */
function assertCodeOnly(err, codePattern) {
  assert.ok(err instanceof ProbeError, `expected ProbeError, got ${err?.constructor?.name}`);
  assert.deepEqual(Object.keys(err), ['code']);
  assert.match(err.code, codePattern);
  assert.equal(err.message, err.code);
  return true;
}

test('S2h P1 errors: only a code leaves the module (URL, driver, connect)', async () => {
  assert.throws(
    () => connectionConfigFromUrl('not a url, secret-pw@host'),
    (err) => assertCodeOnly(err, /^URL_INVALID$/),
  );

  // Driver error on the first DDL. The driver message contains SQL and a host; none may leave.
  const failingDdl = {
    query: async (sql) => {
      if (sql.startsWith('CREATE')) {
        throw Object.assign(new Error('syntax near secret_sql on root@db.internal'), { code: 'ER_PARSE_ERROR' });
      }
      return [];
    },
    beginTransaction: async () => {},
    commit: async () => {},
  };
  await assert.rejects(
    transactionOf200Rows(failingDdl, failingDdl),
    (err) => assertCodeOnly(err, /^DDL:ER_PARSE_ERROR$/),
  );

  // Connect failure to a closed loopback port. The driver message must not leave the module.
  await assert.rejects(
    openProbeConnection('mysql://root:secret-pw@127.0.0.1:1/studio'),
    (err) => assertCodeOnly(err, /^CONNECT:[A-Z0-9_]+$/),
  );
});

test('S2h P1 T4: @@tidb_txn_mode is pessimistic on the container', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const mode = await withConnection(txnMode);
  assert.equal(mode, 'pessimistic');
});

test('S2h P1 T6: 256 KiB JSON value round-trips equal; stored length is read back', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const result = await withConnection((conn) => jsonRoundTrip(conn, 256 * KIB));
  assert.equal(result.equal, true);
  assert.ok(result.storedBytes > 256 * KIB);
  // TiDB stores JSON in binary form, so the read-back text is shorter than the pretty-printed input.
  // If storedBytes were the input length (a mutant), this would fail.
  assert.ok(result.storedBytes < result.inputBytes);
});

test('S2h P1 T7: 1 MiB JSON value round-trips equal; stored length is read back', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const result = await withConnection((conn) => jsonRoundTrip(conn, MIB));
  assert.equal(result.equal, true);
  assert.ok(result.storedBytes > MIB);
  assert.ok(result.storedBytes < result.inputBytes);
});

test('S2h P1 T5: 200 rows in one transaction are invisible before commit and all visible after', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const result = await withTwoConnections(transactionOf200Rows);
  assert.equal(result.visibleBeforeCommit, 0);
  assert.equal(result.committedRows, 200);
  assert.equal(result.payloadBytes, 200 * 1024);
});

test('S2h P1 T8: orphan child insert is rejected with the observed FK error code', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const code = await withConnection(orphanChildInsert);
  assert.equal(code, 'ER_NO_REFERENCED_ROW_2');
});

test('S2h P1 P2 (raw driver, not Prisma): commit and rollback both observed from a second connection', { timeout: 60_000 }, async (t) => {
  if (skipOrRequire(t)) return;
  const result = await withTwoConnections(commitAndRollback);
  assert.equal(result.afterCommit, 1);
  assert.equal(result.afterRollback, 1);
});
