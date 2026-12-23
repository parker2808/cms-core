/**
 * S2h P1 probes (raw driver, not Prisma). Module only: no CLI entry.
 * Run by test/tidb-limits-integration.test.mjs against a throwaway TiDB container.
 * Scratch tables get a random suffix and are dropped in `finally`. Results are
 * observations; the caller asserts them. Errors are reported by code only.
 */
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';

export const PROBE_IDS = ['T4', 'T5', 'T6', 'T7', 'T8', 'P2'];

export function connectionConfigFromUrl(url) {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username || 'root'),
    password: decodeURIComponent(parsed.password || ''),
    database: parsed.pathname.replace(/^\//, '') || undefined,
  };
}

function suffix() {
  return randomBytes(6).toString('hex');
}

/** Returns the error code only, so no driver message or stack leaks into output. */
export async function errorCode(fn) {
  try {
    await fn();
    return null;
  } catch (err) {
    return err?.code ?? 'UNKNOWN';
  }
}

/** T6 / T7: store a JSON value of about `bytes` payload bytes and read it back. */
export async function jsonRoundTrip(conn, bytes) {
  const table = `spike_json_${suffix()}`;
  const payload = 'x'.repeat(bytes);
  const doc = JSON.stringify({ p: payload });
  try {
    await conn.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, doc JSON NOT NULL)`);
    await conn.query(`INSERT INTO ${table} (id, doc) VALUES (1, ?)`, [doc]);
    const rows = await conn.query(`SELECT CAST(doc AS CHAR) AS doc FROM ${table} WHERE id = 1`);
    const back = rows[0]?.doc;
    return {
      requestedBytes: bytes,
      docBytes: Buffer.byteLength(doc, 'utf8'),
      equal: typeof back === 'string' && JSON.parse(back).p === payload,
    };
  } finally {
    await conn.query(`DROP TABLE IF EXISTS ${table}`);
  }
}

/**
 * T5: 200 rows in one transaction. Reports payload bytes written (sum of row
 * payloads), NOT the engine transaction size, which this probe does not read.
 */
export async function transactionOf200Rows(conn) {
  const table = `spike_txn_${suffix()}`;
  const rowBytes = 1024;
  const payload = 'y'.repeat(rowBytes);
  try {
    await conn.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, payload VARCHAR(2048) NOT NULL)`);
    await conn.beginTransaction();
    for (let i = 1; i <= 200; i++) {
      await conn.query(`INSERT INTO ${table} (id, payload) VALUES (?, ?)`, [i, payload]);
    }
    await conn.commit();
    const rows = await conn.query(`SELECT COUNT(*) AS n FROM ${table}`);
    return { committedRows: Number(rows[0]?.n), payloadBytes: 200 * rowBytes };
  } finally {
    await conn.query(`DROP TABLE IF EXISTS ${table}`);
  }
}

/** T8: a child row with no parent. Returns the observed error code (null if the insert succeeded). */
export async function orphanChildInsert(conn) {
  const parent = `spike_fk_p_${suffix()}`;
  const child = `spike_fk_c_${suffix()}`;
  try {
    await conn.query(`CREATE TABLE ${parent} (id INT PRIMARY KEY)`);
    await conn.query(
      `CREATE TABLE ${child} (id INT PRIMARY KEY, parent_id INT NOT NULL, CONSTRAINT ${child}_fk FOREIGN KEY (parent_id) REFERENCES ${parent} (id))`,
    );
    return await errorCode(() =>
      conn.query(`INSERT INTO ${child} (id, parent_id) VALUES (1, 999)`),
    );
  } finally {
    await conn.query(`DROP TABLE IF EXISTS ${child}`);
    await conn.query(`DROP TABLE IF EXISTS ${parent}`);
  }
}

/** P2 (raw driver): one commit and one rollback. Returns row counts after each. */
export async function commitAndRollback(conn) {
  const table = `spike_cr_${suffix()}`;
  try {
    await conn.query(`CREATE TABLE ${table} (id INT PRIMARY KEY)`);
    await conn.beginTransaction();
    await conn.query(`INSERT INTO ${table} (id) VALUES (1)`);
    await conn.commit();
    const afterCommit = Number((await conn.query(`SELECT COUNT(*) AS n FROM ${table}`))[0]?.n);
    await conn.beginTransaction();
    await conn.query(`INSERT INTO ${table} (id) VALUES (2)`);
    await conn.rollback();
    const afterRollback = Number((await conn.query(`SELECT COUNT(*) AS n FROM ${table}`))[0]?.n);
    return { afterCommit, afterRollback };
  } finally {
    await conn.query(`DROP TABLE IF EXISTS ${table}`);
  }
}

/** T4: the session's transaction mode. */
export async function txnMode(conn) {
  const rows = await conn.query('SELECT @@tidb_txn_mode AS mode');
  return String(rows[0]?.mode ?? '');
}
