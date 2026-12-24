import {
  TOKEN_SCHEMA,
  type TokenType,
  type TokenValue,
  validatorForEntry,
} from '@parker2808/cms-core/release';

// S4 P10: pure parser for pasted theme CSS. No DB, no route, no I/O.
// Untrusted input: a linear hand-written scanner (no nested quantifiers) that is aware of
// quoted strings, names only from TOKEN_SCHEMA (Object.hasOwn), values only through the
// package validators. Within one mode, a later valid declaration in source order replaces an
// earlier one. Specificity, !important, media queries and layers are not modelled.

export const IMPORT_CSS_MAX_LENGTH = 60000;
const MAX_VALUE_LENGTH = 200;
const MAX_LISTED = 100;
const MAX_LISTED_CHARS = 80;

export type ImportedToken = { name: string; light?: TokenValue; dark?: TokenValue };

export type ImportCssResult =
  | { ok: true; tokens: ImportedToken[]; ignored: string[]; ignoredCount: number }
  | { ok: false; reason: 'too_long' };

type Mode = 'light' | 'dark';

const LIGHT_SELECTORS = new Set([':root', '.cms-core', '.cms-core.cms-core']);
const DARK_SELECTORS = new Set([
  '[data-theme=dark]',
  '.dark',
  ':where([data-theme=dark]) .cms-core',
  '.dark .cms-core:not([data-theme])',
  '.cms-core[data-theme=dark]',
  ':where([data-theme=dark]) .cms-core.cms-core',
  '.dark .cms-core.cms-core:not([data-theme])',
  '.cms-core.cms-core[data-theme=dark]',
]);

// Copied from FONT_STACK_CSS in src/release/tokens.ts (not exported there). Keys are the
// rendered stacks with whitespace normalised and single quotes; a drift test checks them.
const FONT_STACKS = new Map<string, string>([
  ["ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif", 'system-sans'],
  ["ui-serif,Georgia,Cambria,'Times New Roman',serif", 'system-serif'],
  ['ui-monospace,SFMono-Regular,Menlo,monospace', 'system-mono'],
]);

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function normaliseStack(text: string): string {
  return collapse(text).replaceAll('"', "'").replace(/\s*,\s*/g, ',');
}

function normaliseSelector(text: string): string {
  return collapse(text)
    .split("[data-theme='dark']")
    .join('[data-theme=dark]')
    .split('[data-theme="dark"]')
    .join('[data-theme=dark]');
}

function selectorMode(prelude: string): Mode | null {
  let mode: Mode | null = null;
  for (const raw of prelude.split(',')) {
    const selector = normaliseSelector(raw);
    const next: Mode | null = LIGHT_SELECTORS.has(selector)
      ? 'light'
      : DARK_SELECTORS.has(selector)
        ? 'dark'
        : null;
    if (next === null || (mode !== null && mode !== next)) return null;
    mode = next;
  }
  return mode;
}

function expandHex(value: string): string {
  const digits = value.slice(1).toLowerCase();
  return `#${[...digits].map((digit) => digit + digit).join('')}`;
}

// Turns a CSS value into the raw shape the schema validator expects; undefined = not importable.
function toCandidate(type: TokenType, value: string): unknown {
  switch (type) {
    case 'color':
      if (/^#[0-9a-f]{3}$/i.test(value)) return expandHex(value);
      if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
      return value;
    case 'length': {
      const match = /^(-?\d+(?:\.\d+)?)(px|rem)$/.exec(value);
      return match ? { value: Number(match[1]), unit: match[2] } : undefined;
    }
    case 'duration': {
      const match = /^(\d+)ms$/.exec(value);
      return match ? Number(match[1]) : undefined;
    }
    case 'fontStack':
      return FONT_STACKS.get(normaliseStack(value));
    case 'shadow':
      return undefined;
  }
}

// Index just past the quoted string that opens at `start`. A backslash escapes the next
// character. An unterminated string ends before its newline, or at the end of the input.
function stringEnd(text: string, start: number): number {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === '\\') index += 2;
    else if (char === quote) return index + 1;
    else if (char === '\n') return index;
    else index += 1;
  }
  return text.length;
}

function isQuote(char: string | undefined): boolean {
  return char === '"' || char === "'";
}

// Index of the brace closing the block opened at `open`, or -1 if it never closes.
function closingBrace(css: string, open: number): number {
  let depth = 0;
  let index = open;
  while (index < css.length) {
    const char = css[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (isQuote(char)) {
      index = stringEnd(css, index);
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

function hasUnquotedBrace(text: string): boolean {
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '\\') index += 2;
    else if (isQuote(char)) index = stringEnd(text, index);
    else if (char === '{' || char === '}') return true;
    else index += 1;
  }
  return false;
}

// Splits a block body into declarations on ';' that sits outside strings and parentheses
// (CSS tokenisation does the same, so a ';' inside rgb( ... ) or a string does not end one).
function splitDeclarations(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < body.length) {
    const char = body[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (isQuote(char)) {
      index = stringEnd(body, index);
      continue;
    }
    if (char === '(') depth += 1;
    else if (char === ')' && depth > 0) depth -= 1;
    else if (char === ';' && depth === 0) {
      parts.push(body.slice(start, index));
      start = index + 1;
    }
    index += 1;
  }
  parts.push(body.slice(start));
  return parts;
}

// Removes /* ... */ comments outside strings; an unclosed comment runs to the end of the input.
function stripComments(css: string): string {
  let out = '';
  let copied = 0;
  let index = 0;
  while (index < css.length) {
    const char = css[index];
    if (char === '\\') {
      index += 2;
    } else if (isQuote(char)) {
      index = stringEnd(css, index);
    } else if (char === '/' && css[index + 1] === '*') {
      out += `${css.slice(copied, index)} `;
      const end = css.indexOf('*/', index + 2);
      if (end === -1) return out;
      index = end + 2;
      copied = index;
    } else {
      index += 1;
    }
  }
  return out + css.slice(copied);
}

export function parseImportCss(css: string): ImportCssResult {
  if (css.length > IMPORT_CSS_MAX_LENGTH) return { ok: false, reason: 'too_long' };

  const found = new Map<string, { light?: TokenValue; dark?: TokenValue }>();
  const ignored: string[] = [];
  let ignoredCount = 0;
  const ignore = (label: string) => {
    ignoredCount += 1;
    if (ignored.length < MAX_LISTED) ignored.push(label.slice(0, MAX_LISTED_CHARS));
  };

  const handleBlock = (prelude: string, body: string) => {
    if (prelude.startsWith('@')) {
      ignore(prelude);
      return;
    }
    const mode = selectorMode(prelude);
    if (mode === null) {
      ignore(prelude || '(no selector)');
      return;
    }
    if (hasUnquotedBrace(body)) {
      ignore(prelude);
      return;
    }
    for (const declaration of splitDeclarations(body)) {
      const colon = declaration.indexOf(':');
      if (colon === -1) continue;
      const property = declaration.slice(0, colon).trim();
      // Ordinary (non custom-property) declarations are skipped silently.
      if (!property.startsWith('--')) continue;
      const name = property.slice(2);
      const entry = Object.hasOwn(TOKEN_SCHEMA, name) ? TOKEN_SCHEMA[name] : undefined;
      if (!entry || entry.type === 'shadow') {
        ignore(name);
        continue;
      }
      const value = collapse(declaration.slice(colon + 1));
      const candidate =
        value.length > MAX_VALUE_LENGTH || /url\(/i.test(value)
          ? undefined
          : toCandidate(entry.type, value);
      const result =
        candidate === undefined ? undefined : validatorForEntry(entry).safeParse(candidate);
      if (!result?.success) {
        ignore(name);
        continue;
      }
      // Source order: a later valid declaration for the same mode replaces an earlier one.
      // Invalid declarations never replace a valid one.
      const slot = found.get(name) ?? {};
      slot[mode] = result.data;
      found.set(name, slot);
    }
  };

  const source = stripComments(css);
  let statementStart = 0;
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      index += 2;
    } else if (isQuote(char)) {
      index = stringEnd(source, index);
    } else if (char === ';') {
      const statement = source.slice(statementStart, index).trim();
      if (statement.startsWith('@')) ignore(statement);
      index += 1;
      statementStart = index;
    } else if (char === '}') {
      index += 1;
      statementStart = index;
    } else if (char === '{') {
      const prelude = source.slice(statementStart, index).trim();
      const close = closingBrace(source, index);
      if (close === -1) {
        ignore(prelude || '{');
        break;
      }
      handleBlock(prelude, source.slice(index + 1, close));
      index = close + 1;
      statementStart = index;
    } else {
      index += 1;
    }
  }

  const tokens: ImportedToken[] = [];
  for (const [name, slot] of found) tokens.push({ name, ...slot });
  return { ok: true, tokens, ignored, ignoredCount };
}
