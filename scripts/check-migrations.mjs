#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const defaultMigrationsRoot = join(repoRoot, 'prisma', 'migrations');

const FK_CHECK_EMPTY = /--\s*fk-check:\s*empty\b/i;
const FK_CHECK_OTHER = /--\s*fk-check:\s*(\S+)/gi;

function stripSqlComments(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    if (sql[i] === "'") {
      out += sql[i++];
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += sql[i + 1];
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (sql[i] === '"') {
      out += sql[i++];
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === '"' && sql[i + 1] === '"') {
          out += sql[i + 1];
          i += 2;
          continue;
        }
        if (sql[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (sql[i] === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (sql[i] === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += sql[i++];
  }
  return out;
}

function splitStatements(sqlWithoutComments) {
  const statements = [];
  let current = '';
  let i = 0;
  while (i < sqlWithoutComments.length) {
    const ch = sqlWithoutComments[i];
    if (ch === "'") {
      current += ch;
      i++;
      while (i < sqlWithoutComments.length) {
        current += sqlWithoutComments[i];
        if (sqlWithoutComments[i] === "'" && sqlWithoutComments[i + 1] === "'") {
          current += sqlWithoutComments[i + 1];
          i += 2;
          continue;
        }
        if (sqlWithoutComments[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '"') {
      current += ch;
      i++;
      while (i < sqlWithoutComments.length) {
        current += sqlWithoutComments[i];
        if (sqlWithoutComments[i] === '"' && sqlWithoutComments[i + 1] === '"') {
          current += sqlWithoutComments[i + 1];
          i += 2;
          continue;
        }
        if (sqlWithoutComments[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function hasUnclosedQuotes(sql) {
  let i = 0;
  while (i < sql.length) {
    if (sql[i] === "'") {
      i++;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          closed = true;
          i++;
          break;
        }
        i++;
      }
      if (!closed) return true;
      continue;
    }
    if (sql[i] === '"') {
      i++;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (sql[i] === '"') {
          closed = true;
          i++;
          break;
        }
        i++;
      }
      if (!closed) return true;
      continue;
    }
    i++;
  }
  return false;
}

function normalizeStatement(stmt) {
  return stmt.replace(/\s+/g, ' ').trim();
}

function containsForeignKey(stmt) {
  return /\bFOREIGN\s+KEY\b/i.test(stmt);
}

function validateFkCheckComments(sql, migrationLabel) {
  const notes = [];
  let match;
  FK_CHECK_OTHER.lastIndex = 0;
  while ((match = FK_CHECK_OTHER.exec(sql)) !== null) {
    notes.push(match[1].toLowerCase());
  }
  if (notes.some((note) => note !== 'empty')) {
    return {
      ok: false,
      message: `${migrationLabel}: -- fk-check must be "empty" when present (expand classifier)`,
    };
  }
  return { ok: true };
}

function isAddNotNullWithoutDefault(stmt) {
  if (!/^\s*ALTER\s+TABLE\b/i.test(stmt)) return false;
  if (containsForeignKey(stmt)) return false;
  if (!/\bADD\b/i.test(stmt)) return false;
  if (!/\bNOT\s+NULL\b/i.test(stmt)) return false;
  if (/\bDEFAULT\b/i.test(stmt)) return false;
  return true;
}

function classifyStatement(stmt) {
  const normalized = normalizeStatement(stmt);
  const upper = normalized.toUpperCase();

  if (!normalized) return { kind: 'empty' };

  if (/\bDROP\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'DROP' };
  }
  if (/\bRENAME\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'RENAME' };
  }
  if (/\bTRUNCATE\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'TRUNCATE' };
  }
  if (/^\s*DELETE\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'DELETE' };
  }
  if (/^\s*UPDATE\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'UPDATE' };
  }
  if (/\b(MODIFY|CHANGE)\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'MODIFY_OR_CHANGE' };
  }

  if (/^\s*CREATE\s+TABLE\b/i.test(normalized)) {
    return { kind: 'allowed' };
  }
  if (/^\s*CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(normalized)) {
    return { kind: 'allowed' };
  }

  if (/^\s*ALTER\s+TABLE\b/i.test(normalized)) {
    if (/\bALTER\s+COLUMN\b/i.test(normalized) && /\bNOT\s+NULL\b/i.test(normalized)) {
      return { kind: 'blocked', rule: 'SET_NOT_NULL' };
    }
    if (containsForeignKey(normalized)) {
      return { kind: 'foreign_key' };
    }
    if (/\bADD\b/i.test(normalized) && (/\bINDEX\b/i.test(normalized) || /\bKEY\b/i.test(normalized))) {
      return { kind: 'allowed' };
    }
    if (/\bADD\b/i.test(normalized)) {
      if (isAddNotNullWithoutDefault(normalized)) return { kind: 'blocked', rule: 'SET_NOT_NULL' };
      return { kind: 'allowed' };
    }
    return { kind: 'disallowed' };
  }

  if (/^\s*(INSERT|REPLACE|GRANT|REVOKE|CALL|SET)\b/i.test(normalized)) {
    return { kind: 'disallowed' };
  }

  return { kind: 'unparseable' };
}

export function checkMigrationSql(sql, migrationLabel = 'migration') {
  if (hasUnclosedQuotes(sql)) {
    return { ok: false, message: `${migrationLabel}: migration SQL is not parseable (unclosed quote)` };
  }

  const fkCheckResult = validateFkCheckComments(sql, migrationLabel);
  if (!fkCheckResult.ok) return fkCheckResult;

  const withoutComments = stripSqlComments(sql);
  if (!withoutComments.trim()) {
    return { ok: true };
  }

  const statements = splitStatements(withoutComments);
  let needsFkCheck = false;

  for (const stmt of statements) {
    const kind = classifyStatement(stmt);
    if (kind.kind === 'empty') continue;
    if (kind.kind === 'blocked') {
      if (kind.rule === 'DROP') {
        return {
          ok: false,
          message: `${migrationLabel}: blocked DROP (P10-R3 expand then contract)`,
        };
      }
      if (kind.rule === 'MODIFY_OR_CHANGE') {
        return {
          ok: false,
          message: `${migrationLabel}: blocked column type change MODIFY/CHANGE (P10-R3)`,
        };
      }
      if (kind.rule === 'RENAME') {
        return { ok: false, message: `${migrationLabel}: blocked RENAME (expand classifier)` };
      }
      if (kind.rule === 'SET_NOT_NULL') {
        return {
          ok: false,
          message: `${migrationLabel}: blocked NOT NULL without DEFAULT (expand classifier)`,
        };
      }
      if (kind.rule === 'TRUNCATE') {
        return { ok: false, message: `${migrationLabel}: blocked TRUNCATE (expand classifier)` };
      }
      if (kind.rule === 'DELETE') {
        return { ok: false, message: `${migrationLabel}: blocked DELETE data migration (expand classifier)` };
      }
      if (kind.rule === 'UPDATE') {
        return { ok: false, message: `${migrationLabel}: blocked UPDATE data migration (expand classifier)` };
      }
    }
    if (kind.kind === 'foreign_key') {
      needsFkCheck = true;
      continue;
    }
    if (kind.kind === 'unparseable') {
      return { ok: false, message: `${migrationLabel}: migration SQL is not parseable` };
    }
    if (kind.kind === 'disallowed') {
      return {
        ok: false,
        message: `${migrationLabel}: statement not in the expand allow list (no allow-by-default)`,
      };
    }
  }

  if (needsFkCheck && !FK_CHECK_EMPTY.test(sql)) {
    return {
      ok: false,
      message: `${migrationLabel}: ADD FOREIGN KEY requires -- fk-check: empty (P10-R4)`,
    };
  }

  return { ok: true };
}

function listMigrationSqlFiles(migrationsRoot) {
  if (!existsSync(migrationsRoot)) {
    return [];
  }
  const entries = readdirSync(migrationsRoot, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const sqlPath = join(migrationsRoot, entry.name, 'migration.sql');
    if (!existsSync(sqlPath)) continue;
    files.push({ dir: entry.name, path: sqlPath });
  }
  files.sort((a, b) => a.dir.localeCompare(b.dir));
  return files;
}

export function checkMigrationsRoot(migrationsRoot) {
  const root = resolve(migrationsRoot);
  if (!existsSync(root)) {
    return { ok: true, failures: [] };
  }
  if (!statSync(root).isDirectory()) {
    return {
      ok: false,
      failures: [`${root}: migrations root is not a directory`],
    };
  }

  const failures = [];
  for (const { dir, path } of listMigrationSqlFiles(root)) {
    const label = `${dir}/migration.sql`;
    let sql;
    try {
      sql = readFileSync(path, 'utf8');
    } catch (error) {
      failures.push(`${label}: could not read migration (${error.message})`);
      continue;
    }
    const result = checkMigrationSql(sql, label);
    if (!result.ok) failures.push(result.message);
  }
  return { ok: failures.length === 0, failures };
}

export function runCheckMigrationsCli(migrationsRoot = defaultMigrationsRoot) {
  const { ok, failures } = checkMigrationsRoot(migrationsRoot);
  if (!ok) {
    console.error('Migration classifier failed:\n' + failures.join('\n'));
    return 1;
  }
  console.log('Migration classifier passed');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argRoot = process.argv[2] ? resolve(process.argv[2]) : defaultMigrationsRoot;
  process.exitCode = runCheckMigrationsCli(argRoot);
}