/**
 * Shared MySQL/TiDB SQL tokenizer for migration classifier tooling.
 * Single source for comments, strings, identifiers, and executable comment unwrap.
 */

export function isMariaDbBlockComment(sql, i) {
  return (
    sql[i] === '/' &&
    sql[i + 1] === '*' &&
    sql[i + 2] === 'M' &&
    sql[i + 3] === '!'
  );
}

export function isExecutableBlockComment(sql, i) {
  if (sql[i] !== '/' || sql[i + 1] !== '*') return false;
  if (isMariaDbBlockComment(sql, i)) return false;
  if (sql[i + 2] === '!') return true;
  return sql[i + 2] === 'T' && sql[i + 3] === '!';
}

/**
 * @returns {{ ok: true, bodyStart: number, end: number } | { ok: false, message: string }}
 */
export function locateExecutableCommentBody(sql, i) {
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

export function isMysqlDoubleDashLineComment(sql, i) {
  if (sql[i] !== '-' || sql[i + 1] !== '-') return false;
  const next = sql[i + 2];
  if (next === undefined) return true;
  const code = next.charCodeAt(0);
  if (code <= 32) return true;
  return false;
}

/**
 * @param {string} sql
 * @param {number} i
 * @returns {{ closed: boolean, end: number }}
 */
export function scanQuotedLiteral(sql, i) {
  const openChar = sql[i];
  const useBackslashEscape = openChar === "'" || openChar === '"';
  let pos = i + 1;
  while (pos < sql.length) {
    const ch = sql[pos];
    if (useBackslashEscape && ch === '\\') {
      pos += 2;
      if (pos > sql.length) break;
      continue;
    }
    if (ch === openChar) {
      if (sql[pos + 1] === openChar) {
        pos += 2;
        continue;
      }
      return { closed: true, end: pos + 1 };
    }
    pos++;
  }
  return { closed: false, end: pos };
}

/**
 * @typedef {'code' | 'string' | 'identifier' | 'comment'} SqlTokenKind
 * @typedef {{
 *   kind: SqlTokenKind,
 *   start: number,
 *   end: number,
 *   text?: string,
 *   raw?: string,
 *   line?: boolean,
 *   executable?: boolean,
 *   mariaDb?: boolean,
 *   unclosed?: boolean,
 * }} SqlToken
 */

/**
 * @param {string} sql
 * @param {number} offset
 * @param {{ unwrapExecutable: boolean }} mode
 * @returns {Generator<SqlToken>}
 */
function* tokenizeSqlImpl(sql, offset, mode) {
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];

    if (ch === "'" || ch === '"') {
      const start = i;
      const r = scanQuotedLiteral(sql, i);
      yield {
        kind: 'string',
        start: offset + start,
        end: offset + r.end,
        raw: sql.slice(start, r.end),
        unclosed: !r.closed,
      };
      i = r.end;
      continue;
    }

    if (ch === '`') {
      const start = i;
      const r = scanQuotedLiteral(sql, i);
      yield {
        kind: 'identifier',
        start: offset + start,
        end: offset + r.end,
        raw: sql.slice(start, r.end),
        unclosed: !r.closed,
      };
      i = r.end;
      continue;
    }

    if (ch === '#') {
      const start = i;
      while (i < sql.length && sql[i] !== '\n') i++;
      yield {
        kind: 'comment',
        start: offset + start,
        end: offset + i,
        raw: sql.slice(start, i),
        line: true,
        executable: false,
        mariaDb: false,
      };
      continue;
    }

    if (isMysqlDoubleDashLineComment(sql, i)) {
      const start = i;
      while (i < sql.length && sql[i] !== '\n') i++;
      yield {
        kind: 'comment',
        start: offset + start,
        end: offset + i,
        raw: sql.slice(start, i),
        line: true,
        executable: false,
        mariaDb: false,
      };
      continue;
    }

    if (ch === '/' && sql[i + 1] === '*') {
      const start = i;
      if (isMariaDbBlockComment(sql, i)) {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        const unclosed = i >= sql.length;
        if (!unclosed) i += 2;
        yield {
          kind: 'comment',
          start: offset + start,
          end: offset + i,
          raw: sql.slice(start, i),
          line: false,
          executable: false,
          mariaDb: true,
          unclosed,
        };
        continue;
      }

      if (isExecutableBlockComment(sql, i)) {
        const located = locateExecutableCommentBody(sql, i);
        if (!located.ok) {
          yield {
            kind: 'comment',
            start: offset + start,
            end: offset + sql.length,
            raw: sql.slice(start),
            line: false,
            executable: true,
            mariaDb: false,
            unclosed: true,
          };
          return;
        }
        if (!mode.unwrapExecutable) {
          yield {
            kind: 'comment',
            start: offset + start,
            end: offset + located.end,
            raw: sql.slice(start, located.end),
            line: false,
            executable: true,
            mariaDb: false,
          };
          i = located.end;
          continue;
        }
        yield { kind: 'code', start: offset + start, end: offset + start + 1, text: ' ' };
        const body = sql.slice(located.bodyStart, located.end - 2);
        yield* tokenizeSqlImpl(body, offset + located.bodyStart, mode);
        yield { kind: 'code', start: offset + located.end - 1, end: offset + located.end, text: ' ' };
        i = located.end;
        continue;
      }

      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      const unclosed = i >= sql.length;
      if (!unclosed) i += 2;
      yield {
        kind: 'comment',
        start: offset + start,
        end: offset + i,
        raw: sql.slice(start, i),
        line: false,
        executable: false,
        mariaDb: false,
        unclosed,
      };
      continue;
    }

    const codeStart = i;
    i++;
    while (i < sql.length) {
      const c = sql[i];
      if (
        c === "'" ||
        c === '"' ||
        c === '`' ||
        c === '#' ||
        (c === '/' && sql[i + 1] === '*') ||
        isMysqlDoubleDashLineComment(sql, i)
      ) {
        break;
      }
      i++;
    }
    yield {
      kind: 'code',
      start: offset + codeStart,
      end: offset + i,
      text: sql.slice(codeStart, i),
    };
  }
}

/**
 * @param {string} sql
 * @param {number} [offset]
 * @returns {Generator<SqlToken>}
 */
export function* tokenizeSql(sql, offset = 0) {
  yield* tokenizeSqlImpl(sql, offset, { unwrapExecutable: true });
}

/**
 * Surface tokenization without unwrapping MySQL/TiDB executable comments.
 * @param {string} sql
 * @param {number} [offset]
 * @returns {Generator<SqlToken>}
 */
export function* tokenizeSqlSurface(sql, offset = 0) {
  yield* tokenizeSqlImpl(sql, offset, { unwrapExecutable: false });
}

export function hasUnclosedDelimiters(sql) {
  for (const token of tokenizeSql(sql)) {
    if (token.unclosed) return true;
  }
  return false;
}

/**
 * Fail closed when a MySQL/TiDB executable comment body may contain line-comment openers.
 * @param {string} sql
 */
export function executableCommentBodiesContainLineCommentOpener(sql) {
  for (const token of tokenizeSqlSurface(sql)) {
    if (!token.executable) continue;
    const raw = token.raw ?? '';
    if (raw.length < 4 || raw[0] !== '/' || raw[1] !== '*') continue;
    const located = locateExecutableCommentBody(raw, 0);
    if (!located.ok) continue;
    const body = raw.slice(located.bodyStart, located.end - 2);
    if (body.includes('--') || body.includes('#')) {
      return true;
    }
  }
  return false;
}

/**
 * Collapse whitespace in code tokens only; preserve string and identifier literals.
 * @param {string} sql
 */
export function normalizeStatementText(sql) {
  let out = '';
  let needSpace = false;
  for (const token of tokenizeSql(sql)) {
    if (token.kind === 'comment') {
      continue;
    }
    if (token.kind === 'code') {
      const collapsed = (token.text ?? '').replace(/\s+/g, ' ').trim();
      if (!collapsed) continue;
      if (needSpace) out += ' ';
      out += collapsed;
      needSpace = true;
      continue;
    }
    if (token.kind === 'string' || token.kind === 'identifier') {
      if (needSpace) out += ' ';
      out += token.raw ?? '';
      needSpace = true;
    }
  }
  return out.trim();
}

/**
 * @returns {{ ok: true, sql: string } | { ok: false, message: string }}
 */
export function stripSqlComments(sql) {
  let out = '';
  for (const token of tokenizeSql(sql)) {
    if (token.kind === 'code') {
      out += token.text ?? '';
      continue;
    }
    if (token.kind === 'string' || token.kind === 'identifier') {
      out += token.raw ?? '';
      if (token.unclosed) {
        const quote = token.kind === 'identifier' ? '`' : token.raw?.[0] ?? "'";
        const label =
          quote === "'"
            ? 'unclosed single-quoted string'
            : quote === '"'
              ? 'unclosed double-quoted string'
              : 'unclosed backtick identifier';
        return { ok: false, message: label };
      }
      continue;
    }
    if (token.kind === 'comment') {
      if (token.mariaDb) {
        return { ok: false, message: 'mariaDB executable comment' };
      }
      if (token.unclosed) {
        return { ok: false, message: 'unclosed block comment' };
      }
      if (!token.line && !token.executable) {
        out += ' ';
      }
    }
  }
  return { ok: true, sql: out };
}

/**
 * Split on semicolons that appear only in code tokens (comments and literals ignored).
 * @param {string} sql
 * @returns {string[]}
 */
export function splitStatements(sql) {
  const statements = [];
  let current = '';
  for (const token of tokenizeSql(sql)) {
    if (token.kind === 'code') {
      const text = token.text ?? '';
      let from = 0;
      for (let j = 0; j < text.length; j++) {
        if (text[j] === ';') {
          current += text.slice(from, j);
          const trimmed = current.trim();
          if (trimmed) statements.push(trimmed);
          current = '';
          from = j + 1;
        }
      }
      current += text.slice(from);
      continue;
    }
    if (token.kind === 'string' || token.kind === 'identifier') {
      current += token.raw ?? '';
      continue;
    }
    if (token.kind === 'comment') {
      if (!token.line && !token.executable && !token.mariaDb) {
        current += ' ';
      }
    }
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

export function splitRawStatements(sql) {
  const parts = [];
  let current = '';
  for (const token of tokenizeSql(sql)) {
    if (token.kind === 'code') {
      const text = token.text ?? '';
      let from = 0;
      for (let j = 0; j < text.length; j++) {
        if (text[j] === ';') {
          current += text.slice(from, j + 1);
          const trimmed = current.trim();
          if (trimmed) parts.push(trimmed);
          current = '';
          from = j + 1;
        }
      }
      current += text.slice(from);
      continue;
    }
    if (token.kind === 'string' || token.kind === 'identifier') {
      current += token.raw ?? '';
    } else if (token.kind === 'comment') {
      current += token.raw ?? '';
    }
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * @param {string} sql
 * @param {{ onLineComment?: (line: string) => void, onCode?: (ch: string) => void }} visitor
 */
export function walkSqlOutsideLiterals(sql, visitor) {
  for (const token of tokenizeSqlSurface(sql)) {
    if (token.kind === 'comment' && token.line) {
      visitor.onLineComment?.(token.raw ?? '');
      continue;
    }
    if (token.kind === 'comment' && token.executable) {
      const raw = token.raw ?? '';
      for (const ch of raw) visitor.onCode?.(ch);
      continue;
    }
    if (token.kind === 'string' || token.kind === 'identifier') {
      continue;
    }
    if (token.kind === 'code') {
      const text = token.text ?? '';
      for (const ch of text) visitor.onCode?.(ch);
    }
  }
}

/**
 * Mask string and identifier tokens with spaces; leave code and comments as-is.
 * @param {string} sql
 */
export function maskQuotedRegions(sql) {
  let out = '';
  let cursor = 0;
  for (const token of tokenizeSql(sql)) {
    if (token.start > cursor) {
      out += sql.slice(cursor, token.start);
    }
    if (token.kind === 'string' || token.kind === 'identifier') {
      out += ' '.repeat(token.end - token.start);
    } else if (token.kind === 'code') {
      out += token.text ?? '';
    } else if (token.kind === 'comment') {
      out += token.raw ?? '';
    }
    cursor = token.end;
  }
  if (cursor < sql.length) {
    out += sql.slice(cursor);
  }
  return out;
}

/**
 * Split segment on top-level commas outside quotes and identifiers.
 * @param {string} segment
 */
export function splitTopLevelCommas(segment) {
  const parts = [];
  let current = '';
  let depth = 0;
  for (const token of tokenizeSql(segment)) {
    if (token.kind === 'string' || token.kind === 'identifier') {
      current += token.raw ?? '';
      continue;
    }
    if (token.kind === 'comment') {
      current += token.raw ?? '';
      continue;
    }
    const text = token.text ?? '';
    for (let j = 0; j < text.length; j++) {
      const ch = text[j];
      if (ch === '(') {
        depth++;
        current += ch;
      } else if (ch === ')') {
        depth--;
        current += ch;
      } else if (ch === ',' && depth === 0) {
        const t = current.trim();
        if (t) parts.push(t);
        current = '';
      } else {
        current += ch;
      }
    }
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * Advance index i through a quoted literal starting at i (for normalized clause walks).
 * @param {string} sql
 * @param {number} i
 */
export function skipQuotedAt(sql, i) {
  if (sql[i] !== "'" && sql[i] !== '"' && sql[i] !== '`') return i;
  return scanQuotedLiteral(sql, i).end;
}

/**
 * Statement-level fk-check: empty line must precede ALTER when FK present.
 * @param {string} rawStmt
 * @param {(stmt: string) => boolean} containsForeignKey
 * @param {RegExp} fkCheckEmptyLine
 */
export function statementHasFkCheckEmpty(rawStmt, hasAddForeignKeyClause, fkCheckEmptyLine) {
  if (!hasAddForeignKeyClause(rawStmt)) {
    return true;
  }

  let sawEmpty = false;

  for (const token of tokenizeSqlSurface(rawStmt)) {
    if (token.kind === 'comment' && token.line) {
      if (fkCheckEmptyLine.test(token.raw ?? '')) sawEmpty = true;
      continue;
    }
    if (token.kind === 'comment' && token.executable) {
      return false;
    }
    if (token.kind === 'comment') {
      continue;
    }
    if (token.kind === 'string' || token.kind === 'identifier') {
      continue;
    }
    if (token.kind === 'code') {
      const text = (token.text ?? '').replace(/^\s+/, '');
      if (!text) continue;
      if (/^ALTER\s+TABLE\b/i.test(text)) {
        return sawEmpty;
      }
      return false;
    }
  }

  return false;
}