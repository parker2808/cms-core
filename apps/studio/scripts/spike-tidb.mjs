/**
 * S2h P2 owner TiDB CLI, `throwaway` mode only. Runs the P1 probes on a disposable
 * `spike_` database and prints checklist rows (id, observed, date). Raw `mariadb`
 * driver, not Prisma. Every guard runs before the first probe and fails closed: a
 * refusal or error prints one code and exits 1. Output never holds the URL, host,
 * user, password or a driver message. Agents never connect to any database.
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import mariadb from 'mariadb';

import {
  commitAndRollback,
  jsonRoundTrip,
  orphanChildInsert,
  transactionOf200Rows,
  txnMode,
} from './spike-tidb-probes.mjs';

const KIB = 1024;
const MIB = 1024 * KIB;
const DEFAULT_PORT = 4000;
const CONNECT_TIMEOUT_MS = 10000;
const CONFIRM_PATTERN = /^spike_[A-Za-z0-9_]{1,56}$/;
const CODE_PATTERN = /^[A-Z][A-Z0-9_:]{0,95}$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const USAGE = [
  'Usage: node scripts/spike-tidb.mjs throwaway --confirm-database <spike_name>',
  'Reads SPIKE_DATABASE_URL only (mysql:// URL, no query parameters).',
  'Runs the P1 probes on a spike_ database with no tables and no views.',
  'TLS with certificate verification for every host except localhost, 127.0.0.1 and [::1].',
  'Prints checklist rows: id, observed, date. Refusals and errors print one code.',
].join('\n');

/** A refusal or failure. `code` is the only content that may reach output. */
export class SpikeError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
SpikeError.prototype.name = 'SpikeError';

function codeOf(err) {
  const code = typeof err?.code === 'string' ? err.code : '';
  return CODE_PATTERN.test(code) ? code : 'UNKNOWN';
}

/** Runs one driver call; any driver error leaves as `${stage}:${code}` only. */
async function staged(stage, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SpikeError) throw err;
    throw new SpikeError(`${stage}:${codeOf(err)}`);
  }
}

/** Parses SPIKE_DATABASE_URL into explicit driver options. Any other shape is refused. */
export function connectionConfigFromUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new SpikeError('URL_INVALID');
  }
  if (parsed.protocol !== 'mysql:') throw new SpikeError('URL_PROTOCOL');
  if (parsed.search !== '' || parsed.hash !== '') throw new SpikeError('URL_QUERY_REJECTED');
  const path = parsed.pathname.replace(/^\//, '');
  if (!parsed.hostname || !parsed.username || !path || path.includes('/')) {
    throw new SpikeError('URL_INCOMPLETE');
  }
  let database;
  let user;
  let password;
  try {
    database = decodeURIComponent(path);
    user = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
  } catch {
    throw new SpikeError('URL_INVALID');
  }
  const host = parsed.hostname.toLowerCase();
  return {
    host,
    port: parsed.port === '' ? DEFAULT_PORT : Number(parsed.port),
    user,
    password,
    database,
    ssl: LOOPBACK_HOSTS.has(host) ? false : { rejectUnauthorized: true },
    connectTimeout: CONNECT_TIMEOUT_MS,
    multipleStatements: false,
    permitLocalInfile: false,
  };
}

async function scalar(conn, sql, params = []) {
  const rows = await staged('GUARD', () => conn.query(sql, params));
  return rows[0];
}

function toCount(value) {
  return typeof value === 'number' || typeof value === 'bigint' ? Number(value) : NaN;
}

/** Live checks before any probe: the connected database is the confirmed spike_ database and is empty. */
async function assertThrowawayDatabase(conn, confirmDatabase) {
  const current = await scalar(conn, 'SELECT DATABASE() AS db');
  if (current?.db !== confirmDatabase || !CONFIRM_PATTERN.test(current.db)) {
    throw new SpikeError('DATABASE_MISMATCH_LIVE');
  }
  const tables = toCount(
    (
      await scalar(
        conn,
        'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?',
        [confirmDatabase],
      )
    )?.n,
  );
  const views = toCount(
    (
      await scalar(
        conn,
        'SELECT COUNT(*) AS n FROM information_schema.views WHERE table_schema = ?',
        [confirmDatabase],
      )
    )?.n,
  );
  if (!Number.isInteger(tables) || !Number.isInteger(views)) throw new SpikeError('COUNT_INVALID');
  if (tables !== 0 || views !== 0) throw new SpikeError('DATABASE_NOT_EMPTY');
}

/** The P1 probes on the guarded database. Each row is one checklist observation. */
export async function runProbeRows(conn, observer) {
  const rows = [
    ['T4', await txnMode(conn)],
    ['T5', await transactionOf200Rows(conn, observer)],
    ['T6', await jsonRoundTrip(conn, 256 * KIB)],
    ['T7', await jsonRoundTrip(conn, MIB)],
    ['T8', await orphanChildInsert(conn)],
    ['P2', await commitAndRollback(conn, observer)],
  ];
  return rows.map(([id, observed]) => ({ id, observed }));
}

async function closeQuietly(conn) {
  if (!conn) return;
  try {
    await conn.end();
  } catch {
    // A close error carries nothing the owner needs; the rows already printed or the refusal stands.
  }
}

/**
 * `throwaway` mode. Guards run first: URL shape, confirmation, then the live database
 * name and an empty schema (tables and views). The probes run only after all pass.
 */
export async function runThrowaway({
  url,
  confirmDatabase,
  openConnection = (config) => mariadb.createConnection(config),
  runProbes = runProbeRows,
}) {
  if (typeof url !== 'string' || url === '') throw new SpikeError('URL_MISSING');
  if (typeof confirmDatabase !== 'string' || !CONFIRM_PATTERN.test(confirmDatabase)) {
    throw new SpikeError('CONFIRM_DATABASE_INVALID');
  }
  const config = connectionConfigFromUrl(url);
  if (config.database !== confirmDatabase) throw new SpikeError('DATABASE_MISMATCH_URL');
  const conn = await staged('CONNECT', () => openConnection(config));
  let observer = null;
  try {
    observer = await staged('CONNECT', () => openConnection(config));
    await assertThrowawayDatabase(conn, confirmDatabase);
    return await runProbes(conn, observer);
  } finally {
    await closeQuietly(observer);
    await closeQuietly(conn);
  }
}

/** Pure CLI core: returns the exit code and output lines. Dependencies are injectable for tests. */
export async function runCli(argv, env, deps = {}) {
  const out = [];
  const err = [];
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: { 'confirm-database': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    });
    if (values.help) {
      out.push(USAGE);
      return { exitCode: 0, out, err };
    }
    if (positionals.length !== 1 || positionals[0] !== 'throwaway') {
      throw new SpikeError('MODE_UNSUPPORTED');
    }
    const rows = await runThrowaway({
      url: env.SPIKE_DATABASE_URL,
      confirmDatabase: values['confirm-database'],
      ...deps,
    });
    const date = new Date().toISOString().slice(0, 10);
    out.push('id\tobserved\tdate');
    for (const row of rows) out.push(`${row.id}\t${JSON.stringify(row.observed)}\t${date}`);
    return { exitCode: 0, out, err };
  } catch (failure) {
    err.push(`FAILED: ${codeOf(failure)}`);
    return { exitCode: 1, out, err };
  }
}

function isCliMain(importMetaUrl) {
  if (!process.argv[1]) return false;
  const moduleHref = pathToFileURL(realpathSync(fileURLToPath(importMetaUrl))).href;
  const invokedHref = pathToFileURL(realpathSync(resolve(process.argv[1]))).href;
  return invokedHref === moduleHref;
}

if (isCliMain(import.meta.url)) {
  const result = await runCli(process.argv.slice(2), process.env);
  for (const line of result.out) process.stdout.write(`${line}\n`);
  for (const line of result.err) process.stderr.write(`${line}\n`);
  process.exitCode = result.exitCode;
}
