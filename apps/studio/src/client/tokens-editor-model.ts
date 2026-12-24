/**
 * Pure model for the theme tokens editor (S4 P16a; WF-4.1 shared and WF-4.2 project override). No 'use client'
 * directive, so server pages (app/(studio)/tokens/page.tsx) can call these helpers. The component is in
 * tokens-editor.ts. Everything here is data in and data out: no React, no hooks, no next/*, no ./release entry.
 *
 * Client checks follow token-values.ts (colour pattern and bounds, length, duration, shadow in px with rem = 16 px,
 * font enum). The pattern is copied here and screens.test.ts pins it to the real validators. The server stays
 * the authority: a 422 or 413 from the route is shown as text, and nothing is kept as saved.
 */

import type { StudioClientResult } from './studio-csrf.ts';

export const DRAFT_PATH_SHARED = '/api/studio/drafts/tokens/shared/default';

export type EditorMode = 'light' | 'dark';
export const EDITOR_MODES: readonly EditorMode[] = ['light', 'dark'];

/** Plain copy of a schema entry (the page passes TOKEN_SCHEMA as this shape). */
export type EditorSchemaEntry = { type: string; group: string; min?: number; max?: number };
/** One token of the edited layer: its name, schema entry, and the layer's own stored values (or undefined). */
export type EditorToken = { name: string; type: string; group: string; min?: number; max?: number; light: unknown; dark: unknown };

/** `label` is the visible text, and it is also the last words of the input's accessible name. */
export type FieldSpec = { id: string; label: string; kind: 'text' | 'number' | 'unit' | 'font' };
export type Cell = Record<string, string>;
export type Cells = Record<string, Cell>;

export type SaveBody = { expectedRevision: number; tokens: { name: string; light: unknown; dark?: unknown }[] };
export type BuildResult = { ok: true; body: SaveBody } | { ok: false; errors: Record<string, string> };

/**
 * A reply to a save. `stale` means Save stays off until a reload (a newer draft exists, the project is archived,
 * or the outcome is unknown). A busy reply is retryable: stale false, nothing written.
 */
export type SaveReply =
  | { ok: true; revision: number; changed: boolean }
  | { ok: false; message: string; stale: boolean; conflict: boolean; signIn: boolean };

/**
 * `conflict` is a 409 stale reply: a newer saved draft exists, and the user chooses to keep their edits (load the
 * newer draft, then review) or discard them. Any other stale state (archived, unknown outcome) only allows a reload.
 */
export type EditorMemory = {
  revision: number;
  stale: boolean;
  conflict: boolean;
  status: string;
  problem: string | null;
  signIn: boolean;
};

/** The layer as the read API returns it: its revision, its stored values, and its orphan and invalid names. */
export type LayerSnapshot = {
  revision: number;
  values: Record<string, { light?: unknown; dark?: unknown } | undefined>;
  orphans: string[];
  invalid: string[];
};

export const SHADOW_PARTS = [
  { id: 'ox', label: 'x offset', key: 'offsetX' },
  { id: 'oy', label: 'y offset', key: 'offsetY' },
  { id: 'blur', label: 'blur', key: 'blur' },
  { id: 'spread', label: 'spread', key: 'spread' },
] as const;
const SHADOW_BOUNDS: Record<string, [number, number]> = { ox: [-100, 100], oy: [-100, 100], blur: [0, 200], spread: [-100, 100] };

// Same pattern and bounds as token-values.ts (S4 P2). Digits only, so `oklch(. . .)` is refused.
const COLOR_MAX_LENGTH = 64;
const OKLCH_PATTERN =
  /^oklch\( *((?:\d+(?:\.\d+)?|\.\d+))(%?) +((?:\d+(?:\.\d+)?|\.\d+)) +((?:\d+(?:\.\d+)?|\.\d+)) *\)$/i;
const HEX_PATTERN = /^#[0-9a-f]{6}$/i;
// A plain decimal number only. Unreadable text such as "1e", "-", "1.2.3", "1,5" or "0x10" is refused, never blank.
const DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export const COPY = {
  unauthorized: 'Your session has ended. Sign in again.',
  csrf: 'Your page is out of date. Reload and retry.',
  forbidden: 'You do not have permission to change this draft.',
  notFound: 'This project is no longer visible to you. Reload to see the current list.',
  tooLarge: 'Not saved. This save is too large to send. Your edits are still here.',
  invalid: 'Not saved. The server did not accept one or more values. Check the fields marked invalid.',
  stale:
    'Not saved. Someone saved this draft after this page loaded. Your edits are still here and were not sent. Choose below how to continue.',
  archived:
    'Not saved. This project was archived after this page loaded. Your edits are still here and were not sent. Reload to see the current state.',
  busy: 'Not saved. Another save of this draft is running. Your edits are still here. Try again in a moment.',
  loadFailed: 'Could not load the saved draft. Your edits are still here and were not sent.',
  unknown:
    'Could not confirm whether this save worked. Your edits are still here. Reload to see the saved draft before you save again.',
} as const;

export function cellKey(name: string, mode: EditorMode): string {
  return `${name}|${mode}`;
}

/** Colour text as token-values.ts accepts it: 6-digit hex, or oklch with the L, C and H bounds. */
export function isValidColorText(text: string): boolean {
  if (text.length > COLOR_MAX_LENGTH) return false;
  if (HEX_PATTERN.test(text)) return true;
  const match = OKLCH_PATTERN.exec(text);
  if (match === null) return false;
  const [, lightness = '', percent, chroma = '', hue = ''] = match;
  return Number(lightness) <= (percent ? 100 : 1) && Number(chroma) <= 0.5 && Number(hue) <= 360;
}

export function fieldsFor(type: string): FieldSpec[] {
  if (type === 'fontStack') return [{ id: 'v', label: 'font', kind: 'font' }];
  if (type === 'duration') return [{ id: 'v', label: 'ms', kind: 'number' }];
  if (type === 'length') {
    return [
      { id: 'v', label: 'value', kind: 'number' },
      { id: 'u', label: 'unit', kind: 'unit' },
    ];
  }
  if (type === 'shadow') {
    const parts = SHADOW_PARTS.flatMap((part) => [
      { id: part.id, label: part.label, kind: 'number' as const },
      { id: `${part.id}u`, label: `${part.label} unit`, kind: 'unit' as const },
    ]);
    return [...parts, { id: 'c', label: 'color', kind: 'text' }];
  }
  return [{ id: 'v', label: 'color', kind: 'text' }];
}

function emptyCell(type: string): Cell {
  return Object.fromEntries(fieldsFor(type).map((field) => [field.id, field.kind === 'unit' ? 'px' : '']));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The cell a stored value fills in. Missing or unknown values give a blank cell (no value at this layer). */
export function cellFromValue(type: string, value: unknown): Cell {
  const cell = emptyCell(type);
  if (value === undefined || value === null) return cell;
  if (type === 'length' && isRecord(value)) {
    return { ...cell, v: String(value.value), u: String(value.unit) };
  }
  if (type === 'shadow' && isRecord(value)) {
    const next: Cell = { ...cell, c: typeof value.color === 'string' ? value.color : '' };
    for (const part of SHADOW_PARTS) {
      const length = value[part.key];
      if (isRecord(length)) {
        next[part.id] = String(length.value);
        next[`${part.id}u`] = String(length.unit);
      }
    }
    return next;
  }
  if ((type === 'color' || type === 'fontStack') && typeof value === 'string') return { ...cell, v: value };
  if (type === 'duration' && typeof value === 'number') return { ...cell, v: String(value) };
  return cell;
}

/** Initial cells for every token of the layer, in schema order. */
export function cellsFromTokens(tokens: readonly EditorToken[]): Cells {
  const cells: Cells = {};
  for (const token of tokens) {
    cells[cellKey(token.name, 'light')] = cellFromValue(token.type, token.light);
    cells[cellKey(token.name, 'dark')] = cellFromValue(token.type, token.dark);
  }
  return cells;
}

/** The layer's own values for every schema name, in schema order. Stored orphans are not listed (a save drops them). */
export function editorTokensFrom(
  schema: Readonly<Record<string, EditorSchemaEntry>>,
  values: Readonly<Record<string, { light?: unknown; dark?: unknown } | undefined>>,
): EditorToken[] {
  return Object.keys(schema).flatMap((name) => {
    const entry = schema[name];
    if (entry === undefined) return [];
    const stored = values[name];
    return [{ name, type: entry.type, group: entry.group, min: entry.min, max: entry.max, light: stored?.light, dark: stored?.dark }];
  });
}

/**
 * Text for the stored entries a save removes (orphan names, invalid values). Each one must be dropped first, so no
 * value is removed without the user choosing it. Null when there are none.
 */
export function storedEntriesNotice(undropped: number, total: number): string | null {
  if (total === 0) return null;
  if (undropped > 0) {
    return `Saving replaces this layer and removes every stored entry listed below. Drop the ${undropped} not yet dropped before you save.`;
  }
  return `All ${total} stored ${total === 1 ? 'entry is' : 'entries are'} dropped. Saving removes ${total === 1 ? 'it' : 'them'}.`;
}

/** Canonical text of the cells, in token order, so dirty checks do not depend on object key order. */
export function serializeCells(tokens: readonly EditorToken[], cells: Cells): string {
  // A blank cell serializes as null whatever its units, so a unit change on a blank cell is not a change.
  return JSON.stringify(
    tokens.flatMap((token) =>
      EDITOR_MODES.map((mode) => {
        const cell = cells[cellKey(token.name, mode)] ?? {};
        return isBlank(cell, token.type) ? null : fieldsFor(token.type).map((field) => cell[field.id] ?? '');
      }),
    ),
  );
}

type Parsed = { ok: true; value: unknown } | { ok: false; message: string };
type NumberParsed = { ok: true; value: number } | { ok: false; message: string };

function isBlank(cell: Cell, type: string): boolean {
  return fieldsFor(type).every((field) => field.kind === 'unit' || (cell[field.id] ?? '').trim() === '');
}

function parseNumber(text: string, min: number | undefined, max: number | undefined, label: string): NumberParsed {
  const trimmed = text.trim();
  const notNumber: NumberParsed = { ok: false, message: `${label} must be a plain number, for example 4 or 0.5.` };
  if (!DECIMAL_PATTERN.test(trimmed)) return notNumber;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return notNumber;
  if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    return { ok: false, message: `${label} must be from ${min ?? '-∞'} to ${max ?? '∞'}.` };
  }
  return { ok: true, value };
}

function parseLength(cell: Cell, min: number | undefined, max: number | undefined, label: string): Parsed {
  const number = parseNumber(cell.v ?? '', min, max, label);
  if (!number.ok) return number;
  const unit = cell.u === 'rem' ? 'rem' : 'px';
  return { ok: true, value: { value: number.value, unit } };
}

/** Shadow offsets and blur are bounded in px, and rem counts as 16 px (token-values.ts shadowLength). */
function parseShadow(cell: Cell): Parsed {
  const parts: Record<string, unknown> = {};
  for (const part of SHADOW_PARTS) {
    const [min, max] = SHADOW_BOUNDS[part.id] ?? [0, 0];
    const number = parseNumber(cell[part.id] ?? '', undefined, undefined, `The ${part.label}`);
    if (!number.ok) return number;
    const unit = cell[`${part.id}u`] === 'rem' ? 'rem' : 'px';
    const px = unit === 'rem' ? number.value * 16 : number.value;
    if (px < min || px > max) return { ok: false, message: `The ${part.label} must be from ${min} to ${max} px.` };
    parts[part.key] = { value: number.value, unit };
  }
  const color = (cell.c ?? '').trim();
  if (!isValidColorText(color)) return { ok: false, message: 'The shadow color must be a hex or oklch color.' };
  return { ok: true, value: { ...parts, color } };
}

/** One cell as a typed value, or null when the cell is blank. Errors are fixed text, never the input. */
export function valueFromCell(
  type: string,
  cell: Cell,
  bounds: { min?: number; max?: number },
  fonts: readonly string[],
  label: string,
): Parsed | null {
  if (isBlank(cell, type)) return null;
  if (type === 'color') {
    const text = (cell.v ?? '').trim();
    return isValidColorText(text) ? { ok: true, value: text } : { ok: false, message: `${label} must be a hex or oklch color.` };
  }
  if (type === 'fontStack') {
    const font = (cell.v ?? '').trim();
    return fonts.includes(font) ? { ok: true, value: font } : { ok: false, message: `${label} must be one of the listed fonts.` };
  }
  if (type === 'duration') {
    const number = parseNumber(cell.v ?? '', bounds.min, bounds.max, label);
    if (!number.ok) return number;
    return Number.isInteger(number.value) ? number : { ok: false, message: `${label} must be whole milliseconds.` };
  }
  if (type === 'length') return parseLength(cell, bounds.min, bounds.max, label);
  if (type === 'shadow') return parseShadow(cell);
  return { ok: false, message: `${label} is not an editable type.` };
}

/**
 * One cell that cannot be sent as a value: its token, its mode, and the fixed message (never the typed text).
 * `putRemoves` says what a PUT of the body would remove for the token: `token` (the whole token is left out of the
 * layer) or `dark` (the light value is sent, so only the stored dark value goes).
 */
export type CellProblem = { name: string; mode: EditorMode; message: string; putRemoves: 'token' | 'dark' };

const NEEDS_LIGHT = 'Set a light value first. A dark value needs a light one.';
const NEEDS_VALID_LIGHT = 'Fix the light value first. Without a valid light value this dark value is not saved.';

/**
 * The tokens a save sends, and the cells it cannot send. The save body and the export file both read the cells
 * here, so they agree. A dark value without a usable light value is a problem of its dark cell, even when the dark
 * value itself is valid: nothing is saved for it, so it is never dropped silently.
 */
function entriesFrom(
  tokens: readonly EditorToken[],
  cells: Cells,
  fonts: readonly string[],
): { tokens: SaveBody['tokens']; problems: CellProblem[] } {
  const problems: CellProblem[] = [];
  const out: SaveBody['tokens'] = [];
  for (const token of tokens) {
    const label = (mode: EditorMode) => `${token.name} ${mode}`;
    const light = valueFromCell(token.type, cells[cellKey(token.name, 'light')] ?? {}, token, fonts, label('light'));
    const dark = valueFromCell(token.type, cells[cellKey(token.name, 'dark')] ?? {}, token, fonts, label('dark'));
    if (light === null) {
      if (dark !== null) problems.push({ name: token.name, mode: 'dark', message: NEEDS_LIGHT, putRemoves: 'token' });
      continue;
    }
    if (!light.ok) {
      problems.push({ name: token.name, mode: 'light', message: light.message, putRemoves: 'token' });
      if (dark !== null) {
        problems.push({ name: token.name, mode: 'dark', message: dark.ok ? NEEDS_VALID_LIGHT : dark.message, putRemoves: 'token' });
      }
      continue;
    }
    if (dark !== null && !dark.ok) problems.push({ name: token.name, mode: 'dark', message: dark.message, putRemoves: 'dark' });
    out.push(dark?.ok ? { name: token.name, light: light.value, dark: dark.value } : { name: token.name, light: light.value });
  }
  return { tokens: out, problems };
}

/**
 * The save body for the whole layer, or per-cell errors. Every token is checked, not only the group on
 * screen, because the PUT replaces the document. A dark value needs a light value (the stored document
 * rejects a dark-only entry), so a dark cell alone is an error. Blank tokens are left out, which removes them.
 */
export function buildSaveBody(
  tokens: readonly EditorToken[],
  cells: Cells,
  revision: number,
  fonts: readonly string[],
): BuildResult {
  const entries = entriesFrom(tokens, cells, fonts);
  if (entries.problems.length > 0) {
    return { ok: false, errors: Object.fromEntries(entries.problems.map((item) => [cellKey(item.name, item.mode), item.message])) };
  }
  return { ok: true, body: { expectedRevision: revision, tokens: entries.tokens } };
}

/** Export file format (P21). Bump formatVersion when the shape changes. */
export const EXPORT_FORMAT = 'cms-core-token-draft';

/** A stored entry the user has not dropped: a save removes the whole entry, or only its dark value (light survived). */
export type StoredNotDropped = { name: string; removes: 'entry' | 'dark-value' };

export type ExportDocument = {
  format: typeof EXPORT_FORMAT;
  formatVersion: 1;
  /** `shared`, or the project key the draft belongs to. */
  scope: string;
  /** The revision the failed save was based on (the same value as body.expectedRevision). */
  revision: number;
  /**
   * Exactly the body the PUT would send for the tokens with no field error. A PUT of this body removes every token
   * that is not in it, and, for a token listed in notExported with putRemoves 'dark', that token's stored dark value.
   */
  body: SaveBody;
  /**
   * Cells left out of body because of field errors, with the fixed message and the raw fields the user typed.
   * putRemoves says what a PUT of body would remove for that token: 'token' (the whole token) or 'dark' (only its dark
   * value, when the light value is in body).
   */
  notExported: { name: string; mode: EditorMode; message: string; fields: Cell; putRemoves: 'token' | 'dark' }[];
  /** Stored entries the user has not dropped. They are not in body; `removes` says what a save would remove for each. */
  storedNotDropped: StoredNotDropped[];
};

export type DraftExport = { filename: string; json: string; document: ExportDocument; complete: boolean };

const PROJECT_KEY_SHAPE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** The scope as a filename part, or null for a scope that is neither `shared` nor a valid project key. */
export function exportScopePart(scope: string): string | null {
  if (scope === 'shared') return 'shared';
  return PROJECT_KEY_SHAPE.test(scope) && scope.length >= 3 && scope.length <= 40 ? scope : null;
}

/**
 * The local draft as a JSON file (P21), built in the browser. Nothing is sent. The body is what the PUT would send;
 * cells with field errors are listed in notExported with what was typed, so no value is dropped silently. Null when
 * the scope or the revision is not one the server could have sent.
 */
export function draftExport(input: {
  scope: string;
  revision: number;
  tokens: readonly EditorToken[];
  cells: Cells;
  fonts: readonly string[];
  storedNotDropped: readonly StoredNotDropped[];
}): DraftExport | null {
  const part = exportScopePart(input.scope);
  if (part === null || !Number.isSafeInteger(input.revision) || input.revision < 0) return null;
  const entries = entriesFrom(input.tokens, input.cells, input.fonts);
  const document: ExportDocument = {
    format: EXPORT_FORMAT,
    formatVersion: 1,
    scope: input.scope,
    revision: input.revision,
    body: { expectedRevision: input.revision, tokens: entries.tokens },
    notExported: entries.problems.map((item) => ({
      name: item.name,
      mode: item.mode,
      message: item.message,
      fields: { ...(input.cells[cellKey(item.name, item.mode)] ?? {}) },
      putRemoves: item.putRemoves,
    })),
    storedNotDropped: input.storedNotDropped.map((item) => ({ name: item.name, removes: item.removes })),
  };
  return {
    filename: `cms-core-tokens-${part}-r${input.revision}.json`,
    json: `${JSON.stringify(document, null, 2)}\n`,
    document,
    complete: entries.problems.length === 0,
  };
}

/** The status text after an export: what the file holds and what it leaves out. Nothing was sent. */
export function exportNote(exported: DraftExport): string {
  const { document } = exported;
  const sentences = [`Exported to ${exported.filename}.`];
  const count = document.body.tokens.length;
  sentences.push(`${count} ${count === 1 ? 'token is' : 'tokens are'} in the file with ${count === 1 ? 'its' : 'their'} values.`);
  const left = document.notExported.map((item) => `${item.name} ${item.mode}`);
  if (left.length > 0) {
    const shown = left.slice(0, 10).join(', ');
    const more = left.length > 10 ? `, and ${left.length - 10} more` : '';
    sentences.push(
      `${left.length} ${left.length === 1 ? 'value is' : 'values are'} not in the file because of field errors, and the file lists ${left.length === 1 ? 'it' : 'them'} with what you typed: ${shown}${more}.`,
    );
  }
  const darkOnly = document.notExported.filter((item) => item.putRemoves === 'dark').length;
  if (darkOnly > 0) {
    sentences.push(
      `For ${darkOnly} of them the light value is in the file, so a save would remove only the stored dark value.`,
    );
  }
  const stored = document.storedNotDropped.length;
  if (stored > 0) {
    sentences.push(`${stored} stored ${stored === 1 ? 'entry is' : 'entries are'} not dropped yet, so ${stored === 1 ? 'it is' : 'they are'} not in the file.`);
    const darkValueOnly = document.storedNotDropped.filter((item) => item.removes === 'dark-value').length;
    if (darkValueOnly > 0) {
      sentences.push(`For ${darkValueOnly} of them the light value survived, so a save would remove only the stored dark value.`);
    }
  }
  sentences.push('Nothing was sent to the server.');
  return sentences.join(' ');
}

const UNKNOWN_OUTCOME: SaveReply = { ok: false, message: COPY.unknown, stale: true, conflict: false, signIn: false };

/**
 * Reads a useApiFetch result for the draft PUT. The error reason (carried by studio-csrf.ts) tells a stale draft,
 * an archived project and a busy draft apart. A busy reply is retryable. Anything without a clear refusal
 * (network failure, a 5xx, an unreadable reply) is an unknown outcome: Save stays off until a reload.
 */
export function readSaveReply(result: StudioClientResult<unknown>): SaveReply {
  if (!result.ok) {
    const { code, status, reason } = result.error;
    const refused = (message: string): SaveReply => ({ ok: false, message, stale: false, conflict: false, signIn: false });
    if (code === 'UNAUTHORIZED') return { ok: false, message: COPY.unauthorized, stale: false, conflict: false, signIn: true };
    if (code === 'CSRF_INVALID') return refused(COPY.csrf);
    if (code === 'FORBIDDEN') return refused(COPY.forbidden);
    if (code === 'NOT_FOUND') return refused(COPY.notFound);
    if (code === 'CONFLICT') {
      if (reason === 'busy') return refused(COPY.busy);
      if (reason === 'project_archived') return { ok: false, message: COPY.archived, stale: true, conflict: false, signIn: false };
      return { ok: false, message: COPY.stale, stale: true, conflict: true, signIn: false };
    }
    if (status === 413) return refused(COPY.tooLarge);
    if (status === 422 || code === 'VALIDATION_ERROR') return refused(COPY.invalid);
    return UNKNOWN_OUTCOME;
  }
  const data = result.data as { revision?: unknown; changed?: unknown } | null;
  if (!isRecord(data) || typeof data.revision !== 'number' || typeof data.changed !== 'boolean') return UNKNOWN_OUTCOME;
  return { ok: true, revision: data.revision, changed: data.changed };
}

export function revisionText(revision: number): string {
  return revision === 0 ? 'No draft saved yet.' : `Draft saved r${revision}.`;
}

/**
 * Memory after a save reply. A success sets the revision from the server and clears the flags; a failure keeps
 * the revision, so the cells stay dirty and unsent. The editor moves its own saved cells on success.
 */
export function applySaveReply(prev: EditorMemory, reply: SaveReply): EditorMemory {
  if (reply.ok) {
    return {
      revision: reply.revision,
      stale: false,
      conflict: false,
      status: reply.changed ? revisionText(reply.revision) : `No changes to save. ${revisionText(reply.revision)}`,
      problem: null,
      signIn: false,
    };
  }
  return {
    ...prev,
    stale: prev.stale || reply.stale,
    conflict: reply.conflict,
    status: '',
    problem: reply.message,
    signIn: reply.signIn,
  };
}

/** The read API path for one layer: the shared layer, or one project's override. */
export function readPath(scope: string): string {
  return scope === 'shared' ? '/api/studio/tokens?scope=shared' : `/api/studio/tokens?scope=${encodeURIComponent(scope)}`;
}

/**
 * The layer a read reply describes (GET /api/studio/tokens). The shared view answers with its shared document, the
 * project view with its override. Anything that is not that shape is null, so the editor keeps its own state.
 */
export function layerSnapshotFrom(data: unknown, scope: string): LayerSnapshot | null {
  if (!isRecord(data) || typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 0) return null;
  const doc = scope === 'shared' ? data.shared : (data.override ?? { schemaVersion: 1, values: {} });
  if (!isRecord(doc) || !isRecord(doc.values)) return null;
  const isNames = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');
  if (!isNames(data.orphans) || !isNames(data.invalid)) return null;
  return {
    revision: data.revision,
    values: doc.values as LayerSnapshot['values'],
    orphans: data.orphans,
    invalid: data.invalid,
  };
}

/** Cells for every token of the layer, filled from the given stored values (schema order). */
export function cellsFromValues(tokens: readonly EditorToken[], values: LayerSnapshot['values']): Cells {
  const cells: Cells = {};
  for (const token of tokens) {
    const stored = values[token.name];
    cells[cellKey(token.name, 'light')] = cellFromValue(token.type, stored?.light);
    cells[cellKey(token.name, 'dark')] = cellFromValue(token.type, stored?.dark);
  }
  return cells;
}

/** Two cells hold the same value. Blank cells are the same whatever their unit: a unit alone on a blank cell is no edit. */
function sameCell(type: string, a: Cell | undefined, b: Cell | undefined): boolean {
  if (isBlank(a ?? {}, type) && isBlank(b ?? {}, type)) return true;
  return fieldsFor(type).every((field) => (a?.[field.id] ?? '') === (b?.[field.id] ?? ''));
}

export type Rebase = { cells: Cells; conflicts: string[]; kept: string[] };

/**
 * The editor's cells after loading the newer saved draft (Keep my edits), decided mode by mode. A cell the user
 * changed keeps the user's value; any other cell takes the saved value, so the other writer's change in the other
 * mode is not lost by the next save. A cell both sides changed is a conflict (named once per token; the user's value
 * wins only once they save). A saved change the user did not touch is kept and named.
 */
export function rebaseCells(tokens: readonly EditorToken[], local: Cells, base: Cells, saved: Cells): Rebase {
  const cells: Cells = {};
  const conflicts: string[] = [];
  const kept: string[] = [];
  for (const token of tokens) {
    let conflict = false;
    let keptHere = false;
    for (const mode of EDITOR_MODES) {
      const key = cellKey(token.name, mode);
      const userChanged = !sameCell(token.type, local[key], base[key]);
      const savedChanged = !sameCell(token.type, saved[key], base[key]);
      cells[key] = userChanged ? (local[key] ?? {}) : (saved[key] ?? {});
      if (userChanged && savedChanged) conflict = true;
      else if (!userChanged && savedChanged) keptHere = true;
    }
    if (conflict) conflicts.push(token.name);
    if (keptHere) kept.push(token.name);
  }
  return { cells, conflicts, kept };
}

export type LoadChoice = 'keep' | 'discard';
export type LoadOutcome = { cells: Cells; saved: Cells; dropped: string[]; conflicts: string[]; kept: string[] };

/**
 * The editor state after loading the saved layer. Discard takes the saved layer and forgets every local edit,
 * including pending entry drops. Keep rebases the edits (see rebaseCells) and keeps only the drops whose entry is
 * still stored. Both move the saved baseline to the server state.
 */
export function applyLoad(
  choice: LoadChoice,
  input: { tokens: readonly EditorToken[]; cells: Cells; saved: Cells; dropped: readonly string[]; snapshot: LayerSnapshot },
): LoadOutcome {
  const serverCells = cellsFromValues(input.tokens, input.snapshot.values);
  if (choice === 'discard') return { cells: serverCells, saved: serverCells, dropped: [], conflicts: [], kept: [] };
  const stillStored = (name: string) => input.snapshot.orphans.includes(name) || input.snapshot.invalid.includes(name);
  const merged = rebaseCells(input.tokens, input.cells, input.saved, serverCells);
  return {
    cells: merged.cells,
    saved: serverCells,
    dropped: input.dropped.filter(stillStored),
    conflicts: merged.conflicts,
    kept: merged.kept,
  };
}

export type LoadReply = { ok: true; snapshot: LayerSnapshot } | { ok: false; message: string; signIn: boolean };

/** Reads the GET reply for Keep or Discard. An expired session asks for sign-in; any other failure keeps the choice open. */
export function readLoadReply(result: StudioClientResult<unknown>, scope: string): LoadReply {
  if (!result.ok) {
    if (result.error.code === 'UNAUTHORIZED') return { ok: false, message: COPY.unauthorized, signIn: true };
    return { ok: false, message: COPY.loadFailed, signIn: false };
  }
  const snapshot = layerSnapshotFrom(result.data, scope);
  return snapshot === null ? { ok: false, message: COPY.loadFailed, signIn: false } : { ok: true, snapshot };
}

/** Whether any cell or any stored-entry drop differs from the saved state. A unit-only change on a blank cell is not one. */
export function isDirty(tokens: readonly EditorToken[], cells: Cells, saved: Cells, dropped: readonly string[]): boolean {
  return serializeCells(tokens, cells) !== serializeCells(tokens, saved) || dropped.length > 0;
}

/** Save is offered only when idle, changed, not stale, and every stored entry is dropped. */
export function saveAvailable(state: { busy: boolean; dirty: boolean; stale: boolean; undropped: number }): boolean {
  return !state.busy && state.dirty && !state.stale && state.undropped === 0;
}

/** A second click of a double click (detail 2 or more) is ignored, so Drop override cannot become Override and copy back. */
export function rowActionDecision(clickDetail: number): 'run' | 'ignore' {
  return clickDetail > 1 ? 'ignore' : 'run';
}

export type RowAction = 'reset' | 'drop-override' | 'override';

/** The text announced after a row action, so the change is not only visible. */
export function rowActionNote(action: RowAction, name: string): string {
  if (action === 'reset') return `${name} reset. It follows the package default when you save.`;
  if (action === 'drop-override') return `${name} override dropped. It follows shared when you save.`;
  return `${name} override started from the shared value. Edit it, then save.`;
}

/** Stable text of a stored value (object keys sorted), so equal values compare equal whatever their key order. */
function valueText(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, item: unknown) =>
    isRecord(item) ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item,
  );
}

/**
 * The values a project override starts from, per token, from the shared document alone (the page passes its
 * sanitized values and the package defaults). Shared sets light only: copy light, and dark follows it. Shared sets
 * nothing: copy the package light and dark, but omit dark when the package dark equals the package light (so a later
 * light-only edit moves both modes, as the package does). Shared sets dark: copy shared dark with the light it has
 * (or the package's).
 */
export function inheritedFromShared(
  shared: Readonly<Record<string, { light?: unknown; dark?: unknown } | undefined>>,
  defaults: Readonly<Record<string, { light: unknown; dark: unknown } | undefined>>,
): Record<string, { light: unknown; dark?: unknown }> {
  const out: Record<string, { light: unknown; dark?: unknown }> = {};
  for (const name of Object.keys(defaults)) {
    const base = defaults[name];
    if (base === undefined) continue;
    const own = shared[name];
    if (own?.light === undefined && own?.dark === undefined) {
      out[name] = valueText(base.dark) === valueText(base.light) ? { light: base.light } : { light: base.light, dark: base.dark };
    } else if (own?.dark === undefined) out[name] = { light: own?.light ?? base.light };
    else out[name] = { light: own.light ?? base.light, dark: own.dark };
  }
  return out;
}

/** The names of stored invalid entries whose light value survived the read (only the dark value is lost). */
export function lightKeptNames(
  invalid: readonly string[],
  values: Readonly<Record<string, { light?: unknown; dark?: unknown } | undefined>>,
): string[] {
  return invalid.filter((name) => values[name]?.light !== undefined);
}

/** What saving loses for one stored invalid entry: the dark value only, or the whole token value. */
export function invalidEntryText(name: string, lightKept: boolean): string {
  if (name === '(document)') return 'The stored document is invalid. Saving replaces it.';
  return lightKept ? 'Stored dark value is invalid. Saving removes only that dark value.' : 'Stored value is invalid. Saving removes the whole token value.';
}

/** Both modes of one token blank: the save omits the token, so it follows the layer below. */
export function clearedCells(cells: Cells, token: EditorToken): Cells {
  return {
    ...cells,
    [cellKey(token.name, 'light')]: cellFromValue(token.type, undefined),
    [cellKey(token.name, 'dark')]: cellFromValue(token.type, undefined),
  };
}

/** Both modes of one token copied from the inherited (shared) values, so an override starts from what is shown. */
export function inheritedCells(cells: Cells, token: EditorToken, inherited: { light: unknown; dark?: unknown }): Cells {
  return {
    ...cells,
    [cellKey(token.name, 'light')]: cellFromValue(token.type, inherited.light),
    [cellKey(token.name, 'dark')]: cellFromValue(token.type, inherited.dark),
  };
}

/** Whether this layer sets any value for the token (either mode has a non-blank field). */
export function hasOwnValue(cells: Cells, token: EditorToken): boolean {
  return EDITOR_MODES.some((mode) => !isBlank(cells[cellKey(token.name, mode)] ?? {}, token.type));
}

/** Stored entries (orphans and invalid names) that a save would remove and that are not yet dropped. */
export function undroppedEntries(orphans: readonly string[], invalid: readonly string[], dropped: readonly string[]): string[] {
  return [...orphans, ...invalid].filter((name) => !dropped.includes(name));
}

/** The click fields the leave guard reads. Copied from a MouseEvent and an anchor so the decision is testable. */
export type LinkClick = {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  /** The anchor's target attribute, or '' when none. */
  target: string;
  /** The anchor's resolved href. */
  href: string;
  /**
   * Whether the anchor has a download attribute: the click saves a file and leaves the page as it is. Absent means no
   * download attribute (the component always sets it).
   */
  download?: boolean;
};

/**
 * The click fields of the temporary download link downloadJson creates (P21): a blob href, a download attribute, no
 * target, a primary button and no modifier. The component reads its real anchor the same way (hasAttribute).
 */
export function downloadClick(href: string): LinkClick {
  return { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, target: '', href, download: true };
}

export type LeaveState = { dirty: boolean; leaving: boolean; pageHref: string };

/**
 * Whether a click on a link should ask before the page is left. Only a plain primary click that will navigate
 * this tab is asked about. Modified clicks (Cmd, Ctrl, Shift, Alt), non-primary buttons, new-tab links and clicks
 * another handler already prevented open elsewhere or do nothing, so they never ask and never set the flag.
 */
export function linkClickDecision(click: LinkClick, state: LeaveState): 'ignore' | 'prompt' {
  if (!state.dirty || state.leaving || click.defaultPrevented) return 'ignore';
  // A download link saves a file and keeps the page: nothing is left, so there is nothing to confirm.
  if (click.download === true) return 'ignore';
  if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return 'ignore';
  if (click.target !== '' && click.target !== '_self') return 'ignore';
  const to = new URL(click.href, state.pageHref);
  const here = new URL(state.pageHref);
  // Same page (a hash or the same query): the browser does not leave it, so nothing is lost.
  if (to.origin === here.origin && to.pathname === here.pathname && to.search === here.search) return 'ignore';
  return 'prompt';
}

/** Whether a reload or close should be blocked. Once the user has confirmed leaving, it is not blocked again. */
export function unloadDecision(state: { dirty: boolean; leaving: boolean }): 'block' | 'allow' {
  return state.dirty && !state.leaving ? 'block' : 'allow';
}

/**
 * The leave flag after an event. Confirming a leave sets it, so the prompt is not repeated while the page goes
 * away. Any field edit clears it: the user is staying, so the next leave asks again.
 */
export function leaveFlagAfter(event: 'leave-confirmed' | 'field-edited'): boolean {
  return event === 'leave-confirmed' ? true : false;
}

/**
 * Lock for one control while a save is pending. Text and number inputs are read-only (not disabled), so they keep
 * focus and an Enter press in them still submits the form without losing focus. Selects are disabled, since a
 * read-only select does not exist.
 */
export function controlLock(pending: boolean, kind: FieldSpec['kind']): { readOnly: boolean; disabled: boolean } {
  if (!pending) return { readOnly: false, disabled: false };
  return kind === 'unit' || kind === 'font' ? { readOnly: false, disabled: true } : { readOnly: true, disabled: false };
}

export function draftPath(scope: string): string {
  return scope === 'shared' ? DRAFT_PATH_SHARED : `/api/studio/drafts/tokens/${encodeURIComponent(scope)}/default`;
}
