/**
 * S2h P1 probes (raw driver, not Prisma). Module only: no CLI entry.
 * Run by test/tidb-limits-integration.test.mjs against a throwaway TiDB container.
 * Scratch tables get a random suffix and are dropped in `finally`. Results are
 * observations; the caller asserts them. Every error that leaves this module is a
 * ProbeError whose only content is a code: no driver message, user, host, SQL or URL.
 */
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';

import mariadb from 'mariadb';

import { loopbackHostOf, LoopbackUrlError } from './loopback-db-url.mjs';

export const PROBE_IDS = ['T4', 'T5', 'T6', 'T7', 'T8', 'P2'];

const CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Carries a code only. `message` equals the code, so nothing else reaches output. */
export class ProbeError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
ProbeError.prototype.name = 'ProbeError';

function codeOf(err) {
  const code = typeof err?.code === 'string' ? err.code : '';
  return CODE_PATTERN.test(code) ? code : 'UNKNOWN';
}

/** Runs one driver call; any error leaves as a ProbeError `${stage}:${driver code}`. */
async function staged(stage, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ProbeError) throw err;
    throw new ProbeError(`${stage}:${codeOf(err)}`);
  }
}

/**
 * Probe connections carry no TLS, so only a loopback host is accepted (exactly localhost,
 * 127.0.0.1 or [::1]). Any other host is refused before a connection is attempted.
 */
export function connectionConfigFromUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new ProbeError('URL_INVALID');
  }
  let host;
  try {
    host = loopbackHostOf(url);
  } catch (err) {
    throw new ProbeError(err instanceof LoopbackUrlError ? err.code : 'DB_URL_INVALID');
  }
  try {
    return {
      host,
      port: parsed.port ? Number(parsed.port) : 3306,
      user: decodeURIComponent(parsed.username || 'root'),
      password: decodeURIComponent(parsed.password || ''),
      database: parsed.pathname.replace(/^\//, '') || undefined,
    };
  } catch {
    throw new ProbeError('URL_INVALID');
  }
}

/** Opens a raw connection. Connect errors leave as `CONNECT:<driver code>` only. */
export async function openProbeConnection(url) {
  const config = connectionConfigFromUrl(url);
  return staged('CONNECT', () => mariadb.createConnection({ ...config, connectTimeout: 5000 }));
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
    return codeOf(err);
  }
}

/** Parses stored JSON text; a parse failure leaves as a code-only ProbeError, never the parser message. */
function parsesToPayload(text, payload) {
  try {
    return JSON.parse(text).p === payload;
  } catch {
    throw new ProbeError('JSON_PARSE');
  }
}

/** T6 / T7: store a JSON value of about `bytes` payload bytes and read the stored value back. */
export async function jsonRoundTrip(conn, bytes) {
  const table = `spike_json_${suffix()}`;
  const payload = 'x'.repeat(bytes);
  // Pretty-printed on purpose: TiDB stores JSON in binary form, so the read-back text
  // is shorter than this input. That difference shows storedBytes is not the input length.
  const doc = JSON.stringify({ p: payload }, null, 2);
  try {
    await staged('DDL', () => conn.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, doc JSON NOT NULL)`));
    await staged('INSERT', () => conn.query(`INSERT INTO ${table} (id, doc) VALUES (1, ?)`, [doc]));
    const rows = await staged('SELECT', () =>
      conn.query(`SELECT CAST(doc AS CHAR) AS doc FROM ${table} WHERE id = 1`),
    );
    const back = rows[0]?.doc;
    return {
      requestedBytes: bytes,
      inputBytes: Buffer.byteLength(doc, 'utf8'),
      storedBytes: typeof back === 'string' ? Buffer.byteLength(back, 'utf8') : 0,
      equal: typeof back === 'string' && parsesToPayload(back, payload),
    };
  } finally {
    await staged('CLEANUP', () => conn.query(`DROP TABLE IF EXISTS ${table}`));
  }
}

/** Row count of a table, read through a connection of the caller's choice. */
async function countRows(conn, table) {
  const rows = await staged('SELECT', () => conn.query(`SELECT COUNT(*) AS n FROM ${table}`));
  return Number(rows[0]?.n);
}

/** Row count and SUM(LENGTH(payload)) of a table, read through a connection of the caller's choice. */
async function readTotals(conn, table) {
  const rows = await staged('SELECT', () =>
    conn.query(`SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload)), 0) AS bytes FROM ${table}`),
  );
  return { rows: Number(rows[0]?.n), payloadBytes: Number(rows[0]?.bytes) };
}

/**
 * T5: 200 rows in one transaction on `conn`. `observer` is a second connection:
 * it must see 0 rows before the commit (proof the rows are transactional) and all
 * 200 after it. Payload bytes are read back with SUM(LENGTH(payload)).
 */
export async function transactionOf200Rows(conn, observer) {
  const table = `spike_txn_${suffix()}`;
  const rowBytes = 1024;
  const payload = 'y'.repeat(rowBytes);
  try {
    await staged('DDL', () =>
      conn.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, payload VARCHAR(2048) NOT NULL)`),
    );
    await staged('TXN', () => conn.beginTransaction());
    for (let i = 1; i <= 200; i++) {
      await staged('INSERT', () =>
        conn.query(`INSERT INTO ${table} (id, payload) VALUES (?, ?)`, [i, payload]),
      );
    }
    const before = await readTotals(observer, table);
    await staged('TXN', () => conn.commit());
    const after = await readTotals(observer, table);
    return {
      visibleBeforeCommit: before.rows,
      committedRows: after.rows,
      payloadBytes: after.payloadBytes,
    };
  } finally {
    await staged('CLEANUP', () => conn.query(`DROP TABLE IF EXISTS ${table}`));
  }
}

/** T8: a child row with no parent. Returns the observed error code (null if the insert succeeded). */
export async function orphanChildInsert(conn) {
  const parent = `spike_fk_p_${suffix()}`;
  const child = `spike_fk_c_${suffix()}`;
  try {
    await staged('DDL', () => conn.query(`CREATE TABLE ${parent} (id INT PRIMARY KEY)`));
    await staged('DDL', () =>
      conn.query(
        `CREATE TABLE ${child} (id INT PRIMARY KEY, parent_id INT NOT NULL, CONSTRAINT ${child}_fk FOREIGN KEY (parent_id) REFERENCES ${parent} (id))`,
      ),
    );
    return await errorCode(() =>
      conn.query(`INSERT INTO ${child} (id, parent_id) VALUES (1, 999)`),
    );
  } finally {
    try {
      await staged('CLEANUP', () => conn.query(`DROP TABLE IF EXISTS ${child}`));
    } finally {
      await staged('CLEANUP', () => conn.query(`DROP TABLE IF EXISTS ${parent}`));
    }
  }
}

/**
 * P2 (raw driver): one commit and one rollback on `conn`. Both counts are read
 * from `observer`, a second connection, so only committed rows are counted.
 */
export async function commitAndRollback(conn, observer) {
  const table = `spike_cr_${suffix()}`;
  try {
    await staged('DDL', () => conn.query(`CREATE TABLE ${table} (id INT PRIMARY KEY)`));
    await staged('TXN', () => conn.beginTransaction());
    await staged('INSERT', () => conn.query(`INSERT INTO ${table} (id) VALUES (1)`));
    await staged('TXN', () => conn.commit());
    const afterCommit = await countRows(observer, table);
    await staged('TXN', () => conn.beginTransaction());
    await staged('INSERT', () => conn.query(`INSERT INTO ${table} (id) VALUES (2)`));
    await staged('TXN', () => conn.rollback());
    // Without a rollback, this commit would persist row 2 and the count would be 2.
    await staged('TXN', () => conn.commit());
    const afterRollback = await countRows(observer, table);
    return { afterCommit, afterRollback };
  } finally {
    await staged('CLEANUP', () => conn.query(`DROP TABLE IF EXISTS ${table}`));
  }
}

/** T4: the session's transaction mode. */
export async function txnMode(conn) {
  const rows = await staged('SELECT', () => conn.query('SELECT @@tidb_txn_mode AS mode'));
  return String(rows[0]?.mode ?? '');
}
