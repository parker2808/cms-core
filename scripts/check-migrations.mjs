#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  executableCommentBodiesContainLineCommentOpener,
  hasUnclosedDelimiters,
  maskQuotedRegions,
  normalizeStatementText,
  scanQuotedLiteral,
  splitRawStatements,
  splitStatements,
  splitTopLevelCommas,
  statementHasFkCheckEmpty as tokenizerStatementHasFkCheckEmpty,
  stripSqlComments,
  tokenizeSql,
  walkSqlOutsideLiterals,
} from './sql-tokenizer.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const defaultMigrationsRoot = join(repoRoot, 'prisma', 'migrations');

const FK_CHECK_EMPTY_LINE = /^\s*--\s*fk-check:\s*empty\s*$/i;
const FK_CHECK_LINE_VALUE = /^\s*--\s*fk-check:\s*(\S+)\s*$/i;

export { splitRawStatements, splitStatements } from './sql-tokenizer.mjs';

function normalizeStatement(stmt) {
  return normalizeStatementText(stmt);
}

function maskedClause(clause) {
  return maskQuotedRegions(normalizeStatement(clause));
}

function maskedClauseHeadIsAddForeignKey(clause) {
  const masked = maskedClause(clause).trim();
  return /^\s*ADD\s+(?:CONSTRAINT\s+)?FOREIGN\s+KEY\b/i.test(masked);
}

function clauseHeadIsAddIndexOrKey(clause) {
  const masked = maskedClause(clause);
  if (
    /^\s*ADD\s+(?:CONSTRAINT\s+\S+\s+)?(UNIQUE\s+|FULLTEXT\s+|SPATIAL\s+)?(INDEX|KEY)\b/i.test(masked)
  ) {
    return true;
  }
  if (/^\s*ADD\s+PRIMARY\s+KEY\b/i.test(masked)) {
    return true;
  }
  if (/^\s*ADD\s+CONSTRAINT\s+\S+\s+UNIQUE\b/i.test(masked)) {
    return true;
  }
  return false;
}

function hasDefaultKeyword(masked) {
  return /\bDEFAULT\s/i.test(masked);
}

function columnSpecIsNotNullWithoutDefault(spec) {
  const masked = maskedClause(spec);
  if (!/\bNOT\s+NULL\b/i.test(masked)) return false;
  if (hasDefaultKeyword(masked)) return false;
  return true;
}

function looksLikeColumnSpec(spec) {
  const masked = maskedClause(spec).trim();
  if (!masked) return false;
  return /^(?:\s{2,}|\w|`)/i.test(masked);
}

/**
 * @returns {string | null | undefined} inner list, null if not ADD (COLUMN)? (...), undefined if unclosed
 */
function tryAddParenthesizedColumnListInner(clause) {
  const masked = maskedClause(clause);
  if (clauseHeadIsAddIndexOrKey(clause)) {
    return null;
  }
  if (!/^\s*ADD\s+(?:COLUMN\s+)?\(/i.test(masked)) {
    return null;
  }

  let depth = 0;
  let started = false;
  let inner = '';
  for (const token of tokenizeSql(clause)) {
    if (token.kind === 'comment') continue;
    const text = token.kind === 'code' ? (token.text ?? '') : (token.raw ?? '');
    for (let j = 0; j < text.length; j++) {
      const ch = text[j];
      if (ch === '(') {
        if (!started) {
          started = true;
          depth = 1;
          continue;
        }
        depth++;
        if (depth > 1) inner += ch;
      } else if (ch === ')') {
        depth--;
        if (depth === 0 && started) {
          return inner;
        }
        if (started && depth >= 1) {
          inner += ch;
        }
      } else if (started && depth >= 1) {
        inner += ch;
      }
    }
  }
  return started ? undefined : null;
}

function addClauseHasIfNotExistsParenthesizedList(clause) {
  const masked = maskedClause(clause);
  return /^\s*ADD\s+(?:COLUMN\s+)?IF\s+NOT\s+EXISTS\s+\(/i.test(masked);
}

function classifyAddParenthesizedColumnList(clause) {
  if (addClauseHasIfNotExistsParenthesizedList(clause)) {
    return { kind: 'disallowed' };
  }
  const inner = tryAddParenthesizedColumnListInner(clause);
  if (inner === null) return null;
  if (inner === undefined) {
    return { kind: 'disallowed' };
  }
  const parts = splitTopLevelCommas(inner);
  if (parts.length === 0) {
    return { kind: 'disallowed' };
  }
  for (const part of parts) {
    if (!looksLikeColumnSpec(part)) {
      return { kind: 'disallowed' };
    }
    if (columnSpecIsNotNullWithoutDefault(part)) {
      return { kind: 'blocked', rule: 'SET_NOT_NULL' };
    }
  }
  return { kind: 'allowed' };
}

function clauseIsAddNotNullWithoutDefault(clause) {
  const masked = maskedClause(clause);
  if (!/^\s*ADD\b/i.test(masked)) return false;
  if (maskedClauseHeadIsAddForeignKey(clause)) return false;
  if (clauseHeadIsAddIndexOrKey(clause)) return false;
  if (tryAddParenthesizedColumnListInner(clause) !== null) return false;
  if (!/\bNOT\s+NULL\b/i.test(masked)) return false;
  if (hasDefaultKeyword(masked)) return false;
  return true;
}

/**
 * @returns {'paren_add' | 'add_column' | 'allowed_add' | 'foreign_key' | 'not_add' | 'disallowed'}
 */
function classifyAlterAddHead(clause) {
  const masked = maskedClause(clause).trim();
  if (!/^\s*ADD\b/i.test(masked)) {
    return 'not_add';
  }
  if (/^\s*ADD\s+(?:COLUMN\s+)?IF\s+NOT\s+EXISTS\b/i.test(masked)) {
    return 'disallowed';
  }
  if (/^\s*ADD\s+(?:COLUMN\s+)?\(/i.test(masked)) {
    return 'paren_add';
  }
  if (/^\s*ADD\s+(?:CONSTRAINT\s+)?FOREIGN\s+KEY\b/i.test(masked)) {
    return 'foreign_key';
  }
  if (/^\s*ADD\s+CONSTRAINT\s+\S+\s+(UNIQUE|CHECK)\b/i.test(masked)) {
    return 'allowed_add';
  }
  if (/^\s*ADD\s+CHECK\b/i.test(masked)) {
    return 'allowed_add';
  }
  if (clauseHeadIsAddIndexOrKey(clause)) {
    return 'allowed_add';
  }
  if (/^\s*ADD\s+(?:COLUMN\s+)?(?:`|\w)/i.test(masked)) {
    return 'add_column';
  }
  return 'disallowed';
}

function classifyAlterClause(clause) {
  const normalized = normalizeStatement(clause);
  if (!normalized) return { kind: 'empty' };

  const masked = maskedClause(clause);

  if (/\bDROP\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'DROP' };
  }
  if (/\bRENAME\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'RENAME' };
  }
  if (/\b(MODIFY|CHANGE)\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'MODIFY_OR_CHANGE' };
  }
  if (/\bALTER\s+COLUMN\b/i.test(masked) && /\bNOT\s+NULL\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'SET_NOT_NULL' };
  }

  const head = classifyAlterAddHead(clause);
  if (head === 'not_add') {
    return { kind: 'disallowed' };
  }
  if (head === 'foreign_key') {
    return { kind: 'foreign_key' };
  }
  if (head === 'disallowed') {
    return { kind: 'disallowed' };
  }
  if (head === 'paren_add') {
    const parenList = classifyAddParenthesizedColumnList(clause);
    if (parenList !== null) {
      return parenList;
    }
    return { kind: 'disallowed' };
  }
  if (clauseIsAddNotNullWithoutDefault(clause)) {
    return { kind: 'blocked', rule: 'SET_NOT_NULL' };
  }
  if (head === 'add_column' || head === 'allowed_add') {
    return { kind: 'allowed' };
  }
  return { kind: 'disallowed' };
}

function skipTableReference(sql, i) {
  if (i >= sql.length) return i;
  const ch = sql[i];
  if (ch === '`' || ch === '"' || ch === "'") {
    return scanQuotedLiteral(sql, i).end;
  }
  while (i < sql.length && !/\s/.test(sql[i])) {
    i++;
  }
  return i;
}

function extractAlterTableBody(stmt) {
  let pieces = '';
  for (const token of tokenizeSql(stmt)) {
    if (token.kind === 'comment') continue;
    if (token.kind === 'code') {
      pieces += token.text ?? '';
    } else if (token.kind === 'string' || token.kind === 'identifier') {
      pieces += token.raw ?? '';
    }
  }
  const masked = maskQuotedRegions(pieces);
  if (!/^\s*ALTER\s+TABLE\b/i.test(masked.replace(/\s+/g, ' '))) {
    return null;
  }
  const prefix = /^\s*ALTER\s+TABLE\s+/i.exec(pieces);
  if (!prefix) return null;
  let idx = prefix[0].length;
  idx = skipTableReference(pieces, idx);
  while (idx < pieces.length && /\s/.test(pieces[idx])) idx++;
  if (idx >= pieces.length) return null;
  return pieces.slice(idx);
}

function statementMaskedHasAddForeignKey(stmt) {
  const normalized = normalizeStatement(stmt);
  const masked = maskQuotedRegions(normalized);
  if (!/^\s*ALTER\s+TABLE\b/i.test(masked.replace(/\s+/g, ' '))) {
    return false;
  }
  const body = extractAlterTableBody(stmt);
  if (body === null) {
    return false;
  }
  for (const clause of splitTopLevelCommas(body)) {
    if (maskedClauseHeadIsAddForeignKey(clause)) {
      return true;
    }
  }
  return false;
}

function classifyStatement(stmt) {
  const normalized = normalizeStatement(stmt);
  const masked = maskQuotedRegions(normalized);

  if (!normalized) return { kind: 'empty' };

  if (/\bDROP\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'DROP' };
  }
  if (/\bRENAME\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'RENAME' };
  }
  if (/\bTRUNCATE\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'TRUNCATE' };
  }
  if (/^\s*DELETE\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'DELETE' };
  }
  if (/^\s*UPDATE\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'UPDATE' };
  }
  if (/\b(MODIFY|CHANGE)\b/i.test(masked) && !/^\s*ALTER\s+TABLE\b/i.test(masked)) {
    return { kind: 'blocked', rule: 'MODIFY_OR_CHANGE' };
  }

  if (/^\s*CREATE\s+TABLE\b/i.test(masked)) {
    return { kind: 'allowed' };
  }
  if (/^\s*CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(masked)) {
    return { kind: 'allowed' };
  }

  if (/^\s*ALTER\s+TABLE\b/i.test(masked)) {
    const body = extractAlterTableBody(stmt);
    if (body === null) {
      return { kind: 'unparseable' };
    }
    const clauses = splitTopLevelCommas(body);
    if (clauses.length === 0) {
      return { kind: 'disallowed' };
    }
    let hasFk = false;
    for (const clause of clauses) {
      const kind = classifyAlterClause(clause);
      if (kind.kind === 'empty') continue;
      if (kind.kind === 'blocked') {
        return kind;
      }
      if (kind.kind === 'foreign_key') {
        hasFk = true;
        continue;
      }
      if (kind.kind === 'disallowed') {
        return { kind: 'disallowed' };
      }
    }
    if (hasFk) {
      return { kind: 'foreign_key' };
    }
    return { kind: 'allowed' };
  }

  if (/^\s*(INSERT|REPLACE|GRANT|REVOKE|CALL|SET)\b/i.test(masked)) {
    return { kind: 'disallowed' };
  }

  return { kind: 'unparseable' };
}

function validateFkCheckComments(sql, migrationLabel) {
  const badValues = [];
  walkSqlOutsideLiterals(sql, {
    onLineComment(line) {
      const match = FK_CHECK_LINE_VALUE.exec(line);
      if (match && match[1].toLowerCase() !== 'empty') {
        badValues.push(match[1]);
      }
    },
    onCode() {},
  });
  if (badValues.length > 0) {
    return {
      ok: false,
      message: `${migrationLabel}: -- fk-check must be "empty" when present (expand classifier)`,
    };
  }
  return { ok: true };
}

function blockedMessage(migrationLabel, rule) {
  switch (rule) {
    case 'DROP':
      return `${migrationLabel}: blocked DROP (P10-R3 expand then contract)`;
    case 'MODIFY_OR_CHANGE':
      return `${migrationLabel}: blocked column type change MODIFY/CHANGE (P10-R3)`;
    case 'RENAME':
      return `${migrationLabel}: blocked RENAME (expand classifier)`;
    case 'SET_NOT_NULL':
      return `${migrationLabel}: blocked NOT NULL without DEFAULT (expand classifier)`;
    case 'TRUNCATE':
      return `${migrationLabel}: blocked TRUNCATE (expand classifier)`;
    case 'DELETE':
      return `${migrationLabel}: blocked DELETE data migration (expand classifier)`;
    case 'UPDATE':
      return `${migrationLabel}: blocked UPDATE data migration (expand classifier)`;
    default:
      return `${migrationLabel}: blocked (${rule})`;
  }
}

export function checkMigrationSql(sql, migrationLabel = 'migration') {
  if (hasUnclosedDelimiters(sql)) {
    return { ok: false, message: `${migrationLabel}: migration SQL is not parseable (unclosed delimiter)` };
  }

  if (executableCommentBodiesContainLineCommentOpener(sql)) {
    return {
      ok: false,
      message: `${migrationLabel}: migration SQL is not parseable`,
      rule: 'UNPARSEABLE',
    };
  }

  const fkCheckResult = validateFkCheckComments(sql, migrationLabel);
  if (!fkCheckResult.ok) return fkCheckResult;

  const stripResult = stripSqlComments(sql);
  if (!stripResult.ok) {
    if (stripResult.message === 'mariaDB executable comment') {
      return {
        ok: false,
        message: `${migrationLabel}: migration SQL is not parseable`,
        rule: 'UNPARSEABLE',
      };
    }
    return { ok: false, message: `${migrationLabel}: migration SQL is not parseable (unclosed delimiter)` };
  }

  if (!stripResult.sql.trim()) {
    return { ok: true };
  }

  const rawStatements = splitRawStatements(sql);
  const statements = splitStatements(sql);

  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i].trim();
    if (!stmt) continue;
    const rawStmt = rawStatements[i] ?? stmt;
    const kind = classifyStatement(stmt);
    if (kind.kind === 'empty') continue;
    if (kind.kind === 'blocked') {
      return { ok: false, message: blockedMessage(migrationLabel, kind.rule), rule: kind.rule };
    }
    if (kind.kind === 'foreign_key') {
      if (!tokenizerStatementHasFkCheckEmpty(rawStmt, statementMaskedHasAddForeignKey, FK_CHECK_EMPTY_LINE)) {
        return {
          ok: false,
          message: `${migrationLabel}: ADD FOREIGN KEY requires -- fk-check: empty (P10-R4)`,
          rule: 'FK_CHECK_MISSING',
        };
      }
      continue;
    }
    if (kind.kind === 'unparseable') {
      return { ok: false, message: `${migrationLabel}: migration SQL is not parseable`, rule: 'UNPARSEABLE' };
    }
    if (kind.kind === 'disallowed') {
      return {
        ok: false,
        message: `${migrationLabel}: statement not in the expand allow list (no allow-by-default)`,
        rule: 'DISALLOWED',
      };
    }
  }

  return { ok: true };
}

function listMigrationDirs(migrationsRoot) {
  if (!existsSync(migrationsRoot)) {
    return { ok: true, entries: [] };
  }
  const entries = readdirSync(migrationsRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
  return { ok: true, entries };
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
  const { entries } = listMigrationDirs(root);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const sqlPath = join(root, entry.name, 'migration.sql');
    const label = `${entry.name}/migration.sql`;
    if (!existsSync(sqlPath)) {
      failures.push(`${label}: missing migration.sql in migration directory`);
      continue;
    }
    let sql;
    try {
      sql = readFileSync(sqlPath, 'utf8');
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