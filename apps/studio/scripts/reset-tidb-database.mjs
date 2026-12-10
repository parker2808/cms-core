#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'tidb-admin.mjs');
const databaseName = process.env.STUDIO_TIDB_DATABASE?.trim() ?? 'studio_gate';
const databaseUrl = process.env.DATABASE_URL?.trim() ?? '';

if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const sql = `DROP DATABASE IF EXISTS \`${databaseName}\`; CREATE DATABASE \`${databaseName}\`;`;
const result = spawnSync('node', [script, 'exec'], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: databaseUrl, TIDB_ADMIN_SQL: sql },
});
process.exit(result.status ?? 1);