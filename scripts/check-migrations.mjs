#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const defaultMigrationsRoot = join(repoRoot, 'prisma', 'migrations');

const FK_CHECK_EMPTY_LINE = /^\s*--\s*fk-check:\s*empty\s*$/i;
const FK_CHECK_LINE_VALUE = /^\s*--\s*fk-check:\s*(\S+)\s*$/i;

function isMariaDbBlockComment(sql, i) {
  return (
    sql[i] === '/' &&
    sql[i + 1] === '*' &&
    sql[i + 2] === 'M' &&
    sql[i + 3] === '!'
  );
}

function isExecutableBlockComment(sql, i) {
  if (sql[i] !== '/' || sql[i + 1] !== '*') return false;
  if (isMariaDbBlockComment(sql, i)) return false;
  if (sql[i + 2] === '!') return true;
  return sql[i + 2] === 'T' && sql[i + 3] === '!';
}

/**
 * @returns {{ ok: true, bodyStart: number, end: number } | { ok: false, message: string }}
 */
function locateExecutableCommentBody(sql, i) {
  let pos = i + 2;
  if (sql[pos] === '!') {
    pos++;
    while (pos < sql.length && /\d/.test(sql[pos])) pos++;
  } else if (sql[pos] === 'T' && sql[pos + 1] === '!') {
    pos += 2;
    if (sql[pos] === '[') {
      pos++;
      while (pos < sql.length && sql[pos] !== ']') pos++;
      if (pos < sql.length) pos++;
    }
  } else {
    return { ok: false, message: 'not an executable block comment' };
  }
  const bodyStart = pos;
  while (pos < sql.length && !(sql[pos] === '*' && sql[pos + 1] === '/')) pos++;
  if (pos >= sql.length) {
    return { ok: false, message: 'unclosed block comment' };
  }
  return { ok: true, bodyStart, end: pos + 2 };
}

function scanDelimiter(sql, i, openChar, closeChar) {
  let pos = i + 1;
  while (pos < sql.length) {
    if (sql[pos] === openChar && sql[pos + 1] === openChar) {
      pos += 2;
      continue;
    }
    if (sql[pos] === closeChar) {
      return { closed: true, end: pos + 1 };
    }
    pos++;
  }
  return { closed: false, end: pos };
}

function hasUnclosedDelimiters(sql) {
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      const r = scanDelimiter(sql, i, "'", "'");
      if (!r.closed) return true;
      i = r.end;
      continue;
    }
    if (ch === '"') {
      const r = scanDelimiter(sql, i, '"', '"');
      if (!r.closed) return true;
      i = r.end;
      continue;
    }
    if (ch === '`') {
      const r = scanDelimiter(sql, i, '`', '`');
      if (!r.closed) return true;
      i = r.end;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '#') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      if (isExecutableBlockComment(sql, i)) {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        if (i >= sql.length) return true;
        i += 2;
        continue;
      }
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      if (i >= sql.length) return true;
      i += 2;
      continue;
    }
    i++;
  }
  return false;
}

/**
 * @returns {{ ok: true, sql: string } | { ok: false, message: string }}
 */
function stripSqlComments(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    if (sql[i] === "'") {
      out += sql[i];
      const r = scanDelimiter(sql, i, "'", "'");
      out += sql.slice(i + 1, r.end);
      if (!r.closed) {
        return { ok: false, message: 'unclosed single-quoted string' };
      }
      i = r.end;
      continue;
    }
    if (sql[i] === '"') {
      out += sql[i];
      const r = scanDelimiter(sql, i, '"', '"');
      out += sql.slice(i + 1, r.end);
      if (!r.closed) {
        return { ok: false, message: 'unclosed double-quoted string' };
      }
      i = r.end;
      continue;
    }
    if (sql[i] === '`') {
      out += sql[i];
      const r = scanDelimiter(sql, i, '`', '`');
      out += sql.slice(i + 1, r.end);
      if (!r.closed) {
        return { ok: false, message: 'unclosed backtick identifier' };
      }
      i = r.end;
      continue;
    }
    if (sql[i] === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (sql[i] === '#') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (sql[i] === '/' && sql[i + 1] === '*') {
      if (isMariaDbBlockComment(sql, i)) {
        return { ok: false, message: 'mariaDB executable comment' };
      }
      if (isExecutableBlockComment(sql, i)) {
        const located = locateExecutableCommentBody(sql, i);
        if (!located.ok) return located;
        out += ' ';
        const body = sql.slice(located.bodyStart, located.end - 2);
        const inner = stripSqlComments(body);
        if (!inner.ok) return inner;
        out += inner.sql;
        out += ' ';
        i = located.end;
        continue;
      }
      out += ' ';
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      if (i >= sql.length) {
        return { ok: false, message: 'unclosed block comment' };
      }
      i += 2;
      continue;
    }
    out += sql[i++];
  }
  return { ok: true, sql: out };
}

function splitStatements(sql) {
  const statements = [];
  let current = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      current += ch;
      const r = scanDelimiter(sql, i, "'", "'");
      current += sql.slice(i + 1, r.end);
      i = r.end;
      continue;
    }
    if (ch === '"') {
      current += ch;
      const r = scanDelimiter(sql, i, '"', '"');
      current += sql.slice(i + 1, r.end);
      i = r.end;
      continue;
    }
    if (ch === '`') {
      current += ch;
      const r = scanDelimiter(sql, i, '`', '`');
      current += sql.slice(i + 1, r.end);
      i = r.end;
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

function splitRawStatements(sql) {
  return splitStatements(sql);
}

function normalizeStatement(stmt) {
  return stmt.replace(/\s+/g, ' ').trim();
}

function containsForeignKey(stmt) {
  return /\bFOREIGN\s+KEY\b/i.test(stmt);
}

function splitTopLevelCommas(segment) {
  const parts = [];
  let current = '';
  let depth = 0;
  let i = 0;
  while (i < segment.length) {
    const ch = segment[i];
    if (ch === "'") {
      const r = scanDelimiter(segment, i, "'", "'");
      current += segment.slice(i, r.end);
      i = r.end;
      continue;
    }
    if (ch === '"') {
      const r = scanDelimiter(segment, i, '"', '"');
      current += segment.slice(i, r.end);
      i = r.end;
      continue;
    }
    if (ch === '`') {
      const r = scanDelimiter(segment, i, '`', '`');
      current += segment.slice(i, r.end);
      i = r.end;
      continue;
    }
    if (ch === '(') {
      depth++;
      current += ch;
      i++;
      continue;
    }
    if (ch === ')') {
      depth--;
      current += ch;
      i++;
      continue;
    }
    if (ch === ',' && depth === 0) {
      const t = current.trim();
      if (t) parts.push(t);
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function maskQuotedRegions(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const r = scanDelimiter(sql, i, ch, ch);
      out += ' '.repeat(r.end - i);
      i = r.end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function clauseHeadIsAddIndexOrKey(clause) {
  const masked = maskQuotedRegions(normalizeStatement(clause));
  if (
    /^\s*ADD\s+(CONSTRAINT\s+\S+\s+)?(UNIQUE\s+|FULLTEXT\s+|SPATIAL\s+)?(INDEX|KEY)\b/i.test(masked)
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
  const masked = maskQuotedRegions(normalizeStatement(spec));
  if (!/\bNOT\s+NULL\b/i.test(masked)) return false;
  if (hasDefaultKeyword(masked)) return false;
  return true;
}

function looksLikeColumnSpec(spec) {
  const masked = maskQuotedRegions(normalizeStatement(spec));
  return /^(?:`[^`]*`|"[^"]*"|'[^']*'|\w+)\b/i.test(masked.trim());
}

/**
 * @returns {string | null | undefined} inner list, null if not ADD (COLUMN)? (...), undefined if unclosed
 */
function tryAddParenthesizedColumnListInner(clause) {
  const normalized = normalizeStatement(clause);
  if (clauseHeadIsAddIndexOrKey(normalized)) {
    return null;
  }
  const masked = maskQuotedRegions(normalized);
  if (!/^\s*ADD\s+(?:COLUMN\s+)?\(/i.test(masked)) {
    return null;
  }
  const addPrefix = /^\s*ADD\s+(?:COLUMN\s+)?/i.exec(normalized);
  if (!addPrefix) return null;
  let i = addPrefix[0].length;
  while (i < normalized.length && /\s/.test(normalized[i])) i++;
  if (normalized[i] !== '(') return null;
  const start = i + 1;
  let depth = 1;
  i++;
  while (i < normalized.length && depth > 0) {
    const ch = normalized[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const r = scanDelimiter(normalized, i, ch, ch);
      i = r.end;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return normalized.slice(start, i);
      }
    }
    i++;
  }
  return undefined;
}

function addClauseHasIfNotExistsParenthesizedList(clause) {
  const masked = maskQuotedRegions(normalizeStatement(clause));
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
  if (!/\bADD\b/i.test(clause)) return false;
  if (containsForeignKey(clause)) return false;
  if (clauseHeadIsAddIndexOrKey(clause)) return false;
  if (tryAddParenthesizedColumnListInner(clause) !== null) return false;
  const masked = maskQuotedRegions(normalizeStatement(clause));
  if (!/\bNOT\s+NULL\b/i.test(masked)) return false;
  if (hasDefaultKeyword(masked)) return false;
  return true;
}

function classifyAlterClause(clause) {
  const normalized = normalizeStatement(clause);
  if (!normalized) return { kind: 'empty' };

  if (/\bDROP\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'DROP' };
  }
  if (/\bRENAME\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'RENAME' };
  }
  if (/\b(MODIFY|CHANGE)\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'MODIFY_OR_CHANGE' };
  }
  if (/\bALTER\s+COLUMN\b/i.test(normalized) && /\bNOT\s+NULL\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'SET_NOT_NULL' };
  }
  if (containsForeignKey(normalized)) {
    return { kind: 'foreign_key' };
  }
  if (clauseHeadIsAddIndexOrKey(normalized)) {
    return { kind: 'allowed' };
  }
  if (/\bADD\b/i.test(normalized)) {
    const parenList = classifyAddParenthesizedColumnList(clause);
    if (parenList !== null) {
      return parenList;
    }
    if (clauseIsAddNotNullWithoutDefault(normalized)) {
      return { kind: 'blocked', rule: 'SET_NOT_NULL' };
    }
    return { kind: 'allowed' };
  }
  return { kind: 'disallowed' };
}

function extractAlterTableBody(stmt) {
  const match = /^\s*ALTER\s+TABLE\s+(?:`[^`]*`|"[^"]*"|'[^']*'|\S+)\s+(.*)$/is.exec(stmt);
  if (!match) return null;
  return match[1];
}

function classifyStatement(stmt) {
  const normalized = normalizeStatement(stmt);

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
  if (/\b(MODIFY|CHANGE)\b/i.test(normalized) && !/^\s*ALTER\s+TABLE\b/i.test(normalized)) {
    return { kind: 'blocked', rule: 'MODIFY_OR_CHANGE' };
  }

  if (/^\s*CREATE\s+TABLE\b/i.test(normalized)) {
    return { kind: 'allowed' };
  }
  if (/^\s*CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(normalized)) {
    return { kind: 'allowed' };
  }

  if (/^\s*ALTER\s+TABLE\b/i.test(normalized)) {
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

  if (/^\s*(INSERT|REPLACE|GRANT|REVOKE|CALL|SET)\b/i.test(normalized)) {
    return { kind: 'disallowed' };
  }

  return { kind: 'unparseable' };
}

function walkSqlOutsideLiterals(sql, visitor) {
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      const r = scanDelimiter(sql, i, "'", "'");
      i = r.end;
      continue;
    }
    if (ch === '"') {
      const r = scanDelimiter(sql, i, '"', '"');
      i = r.end;
      continue;
    }
    if (ch === '`') {
      const r = scanDelimiter(sql, i, '`', '`');
      i = r.end;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      const lineStart = i;
      while (i < sql.length && sql[i] !== '\n') i++;
      const line = sql.slice(lineStart, i);
      visitor.onLineComment(line);
      continue;
    }
    if (ch === '#') {
      const lineStart = i;
      while (i < sql.length && sql[i] !== '\n') i++;
      const line = sql.slice(lineStart, i);
      visitor.onLineComment(line);
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const start = i;
      if (isExecutableBlockComment(sql, i)) {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        i += 2;
        visitor.onCode(sql.slice(start, i));
        continue;
      }
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    visitor.onCode(ch);
    i++;
  }
}

function statementHasFkCheckEmpty(rawStmt) {
  if (!containsForeignKey(rawStmt)) {
    return true;
  }

  let sawEmpty = false;
  let i = 0;
  const len = rawStmt.length;

  while (i < len) {
    while (i < len && /\s/.test(rawStmt[i])) i++;
    if (i >= len) break;

    if (rawStmt[i] === '-' && rawStmt[i + 1] === '-') {
      const lineStart = i;
      while (i < len && rawStmt[i] !== '\n') i++;
      const line = rawStmt.slice(lineStart, i);
      if (FK_CHECK_EMPTY_LINE.test(line)) sawEmpty = true;
      if (i < len) i++;
      continue;
    }

    if (rawStmt[i] === '#') {
      while (i < len && rawStmt[i] !== '\n') i++;
      if (i < len) i++;
      continue;
    }

    if (rawStmt[i] === '/' && rawStmt[i + 1] === '*') {
      if (isExecutableBlockComment(rawStmt, i)) {
        return false;
      }
      i += 2;
      while (i < len && !(rawStmt[i] === '*' && rawStmt[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    if (rawStmt[i] === "'" || rawStmt[i] === '"' || rawStmt[i] === '`') {
      const quote = rawStmt[i];
      const r = scanDelimiter(rawStmt, i, quote, quote);
      i = r.end;
      continue;
    }

    const rest = rawStmt.slice(i);
    if (/^ALTER\s+TABLE\b/i.test(rest)) {
      return sawEmpty;
    }
    return false;
  }

  return false;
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
  const withoutComments = stripResult.sql;

  if (!withoutComments.trim()) {
    return { ok: true };
  }

  const rawStatements = splitRawStatements(sql);

  for (const rawStmt of rawStatements) {
    const perStrip = stripSqlComments(rawStmt);
    if (!perStrip.ok) {
      if (perStrip.message === 'mariaDB executable comment') {
        return {
          ok: false,
          message: `${migrationLabel}: migration SQL is not parseable`,
          rule: 'UNPARSEABLE',
        };
      }
      return { ok: false, message: `${migrationLabel}: migration SQL is not parseable (unclosed delimiter)` };
    }
    const stmt = perStrip.sql.trim();
    if (!stmt) continue;
    const kind = classifyStatement(stmt);
    if (kind.kind === 'empty') continue;
    if (kind.kind === 'blocked') {
      return { ok: false, message: blockedMessage(migrationLabel, kind.rule), rule: kind.rule };
    }
    if (kind.kind === 'foreign_key') {
      if (!statementHasFkCheckEmpty(rawStmt)) {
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