#!/usr/bin/env node
/**
 * Run admin SQL against a throwaway TiDB instance from the host (no mysql binary in the image).
 */
import mariadb from 'mariadb';

import { loopbackHostOf, loopbackRefusalMessage, LoopbackUrlError } from './loopback-db-url.mjs';

function parseMysqlUrl(url) {
  const parsed = new URL(url);
  const database = parsed.pathname.replace(/^\//, '');
  return {
    // Only a loopback host reaches here: the host is the one loopbackHostOf validated.
    host: loopbackHostOf(url),
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username || 'root'),
    password: decodeURIComponent(parsed.password || ''),
    database: database || undefined,
  };
}

async function connect(config) {
  return mariadb.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    connectTimeout: 5000,
  });
}

function waitBudgetMs() {
  const raw = process.env.TIDB_WAIT_TIMEOUT_MS?.trim() ?? '';
  if (raw === '') {
    return 120_000;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return 120_000;
  }
  return Math.min(parsed, 120_000);
}

async function waitForDatabase(url) {
  const config = parseMysqlUrl(url);
  const deadline = Date.now() + waitBudgetMs();
  while (Date.now() < deadline) {
    try {
      const connection = await connect({ ...config, database: undefined });
      await connection.query('SELECT 1');
      await connection.end();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  throw new Error('TiDB did not become reachable before the timeout');
}

async function execSql(url, sql) {
  const config = parseMysqlUrl(url);
  const connection = await connect({ ...config, database: undefined });
  try {
    await connection.query(sql);
  } finally {
    await connection.end();
  }
}

const command = process.argv[2] ?? '';
const databaseUrl = process.env.DATABASE_URL?.trim() ?? '';

if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

// Refuse before any connection: this script has no TLS, so it connects to loopback only.
try {
  loopbackHostOf(databaseUrl);
} catch (err) {
  console.error(loopbackRefusalMessage(err instanceof LoopbackUrlError ? err.code : 'DB_URL_INVALID'));
  process.exit(1);
}

if (command === 'wait') {
  await waitForDatabase(databaseUrl);
  process.exit(0);
}

if (command === 'exec') {
  const sql = process.env.TIDB_ADMIN_SQL?.trim() ?? '';
  if (!sql) {
    console.error('TIDB_ADMIN_SQL is required');
    process.exit(1);
  }
  await execSql(databaseUrl, sql);
  process.exit(0);
}

console.error('Usage: tidb-admin.mjs <wait|exec>');
process.exit(1);