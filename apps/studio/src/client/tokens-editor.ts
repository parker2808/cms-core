'use client';

/**
 * Theme tokens editor (S4 P16a; WF-4.1 shared and WF-4.2 project override). One group at a time, typed
 * cells per token and mode, and a save that sends the whole layer (PUT replaces the document, so every
 * token of every group is kept in state). Pure helpers sit beside the component so tests can call them.
 *
 * No import of the ./release entry (it is server only): the page passes the schema as plain data, and the
 * client checks the same rules as token-values.ts. screens.test.ts pins those checks to the real validators.
 * The server stays the authority: a 422 or 413 from the route is shown as text and nothing is kept as saved.
 *
 * A failed save never changes the cells: only the status and problem text change, and a 409 turns Save
 * off until the page is reloaded, so an older revision cannot overwrite a newer draft.
 */

import { createElement, type ReactNode, useState } from 'react';

import { useApiFetch } from './csrf-provider.ts';
import type { StudioClientResult } from './studio-csrf.ts';

const TARGET_STYLE = { minHeight: '44px', minWidth: '44px' } as const;
const INPUT_STYLE = { minHeight: '44px', minWidth: '7rem', maxWidth: '100%', boxSizing: 'border-box' } as const;
const FIELD_STYLE = { display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center', margin: '0 0 6px' } as const;
const CELL_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', minWidth: 0 } as const;
const NAME_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', whiteSpace: 'nowrap' } as const;
const ERROR_STYLE = { overflowWrap: 'anywhere', margin: '4px 0 0' } as const;
const SIGN_IN_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;

export const DRAFT_PATH_SHARED = '/api/studio/drafts/tokens/shared/default';

export type EditorMode = 'light' | 'dark';
export const EDITOR_MODES: readonly EditorMode[] = ['light', 'dark'];

/** Plain copy of a schema entry (the page passes TOKEN_SCHEMA as this shape). */
export type EditorSchemaEntry = { type: string; group: string; min?: number; max?: number };
/** One token of the edited layer: its name, schema entry, and the layer's own stored values (or undefined). */
export type EditorToken = { name: string; type: string; group: string; min?: number; max?: number; light: unknown; dark: unknown };

export type FieldSpec = { id: string; label: string; kind: 'text' | 'number' | 'unit' | 'font' };
export type Cell = Record<string, string>;
export type Cells = Record<string, Cell>;

export type SaveBody = { expectedRevision: number; tokens: { name: string; light: unknown; dark?: unknown }[] };
export type BuildResult = { ok: true; body: SaveBody } | { ok: false; errors: Record<string, string> };

export type SaveReply =
  | { ok: true; revision: number; changed: boolean }
  | { ok: false; message: string; stale: boolean; signIn: boolean };

export type EditorMemory = {
  revision: number;
  /** Canonical text of the last saved cells; dirty means the current cells differ from it. */
  baseline: string;
  stale: boolean;
  status: string;
  problem: string | null;
  signIn: boolean;
};

const LENGTH_UNITS = ['px', 'rem'] as const;
const SHADOW_PARTS = [
  { id: 'ox', label: 'x offset' },
  { id: 'oy', label: 'y offset' },
  { id: 'blur', label: 'blur' },
  { id: 'spread', label: 'spread' },
] as const;
const SHADOW_BOUNDS: Record<string, [number, number]> = { ox: [-100, 100], oy: [-100, 100], blur: [0, 200], spread: [-100, 100] };

// Same pattern and bounds as token-values.ts (S4 P2). Kept here, checked by a test against colorValueSchema.
const COLOR_MAX_LENGTH = 64;
const OKLCH_PATTERN =
  /^oklch\( *((?:\d+(?:\.\d+)?|\.\d+))(%?) +((?:\d+(?:\.\d+)?|\.\d+)) +((?:\d+(?:\.\d+)?|\.\d+)) *\)$/i;
const HEX_PATTERN = /^#[0-9a-f]{6}$/i;

const COPY = {
  unauthorized: 'Your session has ended. Sign in again.',
  csrf: 'Your page is out of date. Reload and retry.',
  forbidden: 'You do not have permission to change this draft.',
  notFound: 'This project is no longer visible to you. Reload to see the current list.',
  tooLarge: 'This save is too large to send. Nothing was saved, and your edits are still here.',
  invalid: 'The server did not accept one or more values, so nothing was saved. Check the fields marked invalid.',
  conflict:
    'Not saved. The draft changed, or the project was archived, after this page loaded. Your edits are still here and were not sent. Reload to see the current draft before you save again.',
  unavailable: 'Could not save right now. Nothing was saved, and your edits are still here. Try again.',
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
  if (type === 'duration') return [{ id: 'v', label: 'milliseconds', kind: 'number' }];
  if (type === 'length') return [{ id: 'v', label: 'value', kind: 'number' }, { id: 'u', label: 'unit', kind: 'unit' }];
  if (type === 'shadow') {
    const parts = SHADOW_PARTS.flatMap((part) => [
      { id: part.id, label: part.label, kind: 'number' as const },
      { id: `${part.id}u`, label: `${part.label} unit`, kind: 'unit' as const },
    ]);
    return [...parts, { id: 'c', label: 'color', kind: 'text' }];
  }
  return [{ id: 'v', label: 'value', kind: 'text' }];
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
      const length = value[part.id === 'ox' ? 'offsetX' : part.id === 'oy' ? 'offsetY' : part.id];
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

/** Text shown above the editor when a save would remove stored names or values that are not released. */
export function removalNoticeFor(orphanCount: number, invalidCount: number): string | null {
  const total = orphanCount + invalidCount;
  if (total === 0) return null;
  return `Saving replaces this layer. It also removes ${total} stored ${total === 1 ? 'entry' : 'entries'} that are not released (orphan names or invalid values).`;
}

/** Canonical text of the cells, in token order, so dirty checks do not depend on object key order. */
export function serializeCells(tokens: readonly EditorToken[], cells: Cells): string {
  return JSON.stringify(
    tokens.flatMap((token) => EDITOR_MODES.map((mode) => cells[cellKey(token.name, mode)] ?? {})),
  );
}

type Parsed = { ok: true; value: unknown } | { ok: false; message: string };

function isBlank(cell: Cell, type: string): boolean {
  return fieldsFor(type).every((field) => field.kind === 'unit' || (cell[field.id] ?? '').trim() === '');
}

type NumberParsed = { ok: true; value: number } | { ok: false; message: string };

function parseNumber(text: string, min: number | undefined, max: number | undefined, label: string): NumberParsed {
  const trimmed = text.trim();
  const value = Number(trimmed);
  if (trimmed === '' || !Number.isFinite(value)) return { ok: false, message: `${label} needs a number.` };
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
    parts[part.id === 'ox' ? 'offsetX' : part.id === 'oy' ? 'offsetY' : part.id] = { value: number.value, unit };
  }
  const color = (cell.c ?? '').trim();
  if (!isValidColorText(color)) return { ok: false, message: 'The shadow colour must be a hex or oklch colour.' };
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
    return isValidColorText(text) ? { ok: true, value: text } : { ok: false, message: `${label} must be a hex or oklch colour.` };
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
  const errors: Record<string, string> = {};
  const out: SaveBody['tokens'] = [];
  for (const token of tokens) {
    const label = (mode: EditorMode) => `${token.name} ${mode}`;
    const light = valueFromCell(token.type, cells[cellKey(token.name, 'light')] ?? {}, token, fonts, label('light'));
    const dark = valueFromCell(token.type, cells[cellKey(token.name, 'dark')] ?? {}, token, fonts, label('dark'));
    if (light && !light.ok) errors[cellKey(token.name, 'light')] = light.message;
    if (dark && !dark.ok) errors[cellKey(token.name, 'dark')] = dark.message;
    if (light?.ok && dark?.ok) out.push({ name: token.name, light: light.value, dark: dark.value });
    else if (light?.ok) out.push({ name: token.name, light: light.value });
    else if (!light && dark) errors[cellKey(token.name, 'dark')] = 'Set a light value first. A dark value needs a light one.';
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, body: { expectedRevision: revision, tokens: out } };
}

/** Reads a useApiFetch result for the draft PUT. 409 is always "not saved, edits kept, stop saving". */
export function readSaveReply(result: StudioClientResult<unknown>): SaveReply {
  if (!result.ok) {
    const { code, status } = result.error;
    if (code === 'UNAUTHORIZED') return { ok: false, message: COPY.unauthorized, stale: false, signIn: true };
    if (code === 'CSRF_INVALID') return { ok: false, message: COPY.csrf, stale: false, signIn: false };
    if (code === 'FORBIDDEN') return { ok: false, message: COPY.forbidden, stale: false, signIn: false };
    if (code === 'NOT_FOUND') return { ok: false, message: COPY.notFound, stale: false, signIn: false };
    if (code === 'CONFLICT') return { ok: false, message: COPY.conflict, stale: true, signIn: false };
    if (status === 413) return { ok: false, message: COPY.tooLarge, stale: false, signIn: false };
    if (status === 422 || code === 'VALIDATION_ERROR') return { ok: false, message: COPY.invalid, stale: false, signIn: false };
    return { ok: false, message: COPY.unavailable, stale: false, signIn: false };
  }
  const data = result.data as { revision?: unknown; changed?: unknown } | null;
  if (!isRecord(data) || typeof data.revision !== 'number' || typeof data.changed !== 'boolean') {
    return { ok: false, message: COPY.unavailable, stale: false, signIn: false };
  }
  return { ok: true, revision: data.revision, changed: data.changed };
}

export function revisionText(revision: number): string {
  return revision === 0 ? 'No draft saved yet.' : `Draft saved r${revision}.`;
}

/**
 * Memory after a save reply. A success moves the baseline to the cells that were sent and sets the revision
 * from the server; a failure keeps the baseline and revision, so the cells stay dirty and unsent.
 */
export function applySaveReply(prev: EditorMemory, sent: string, reply: SaveReply): EditorMemory {
  if (reply.ok) {
    return {
      revision: reply.revision,
      baseline: sent,
      stale: false,
      status: reply.changed ? revisionText(reply.revision) : `No changes to save. ${revisionText(reply.revision)}`,
      problem: null,
      signIn: false,
    };
  }
  return { ...prev, stale: prev.stale || reply.stale, status: '', problem: reply.message, signIn: reply.signIn };
}

export function draftPath(scope: string): string {
  return scope === 'shared' ? DRAFT_PATH_SHARED : `/api/studio/drafts/tokens/${encodeURIComponent(scope)}/default`;
}

export type TokenEditorProps = {
  /** `shared`, or the stored project key. */
  scope: string;
  /** Plain-text description of the layer, for example "Shared values" or "Override for lil.p". */
  layerLabel: string;
  /** Group name, for example "color", used in headings and labels. */
  groupLabel: string;
  revision: number;
  /** All tokens of the layer (every group), in schema order. */
  tokens: readonly EditorToken[];
  /** Tokens shown in this group, by name. */
  groupNames: readonly string[];
  fonts: readonly string[];
  /** Text noting that orphan or invalid stored values will be removed by a save, or null. */
  removalNotice: string | null;
  /** Lock reason from the read view, or null. When set, no editable control is rendered. */
  locked: string | null;
  onSaved: () => void;
};

function fieldInput(
  name: string,
  mode: EditorMode,
  field: FieldSpec,
  cell: Cell,
  fonts: readonly string[],
  invalid: boolean,
  describedBy: string | undefined,
  onChange: (fieldId: string, text: string) => void,
  type: string,
  disabled: boolean,
): ReactNode {
  const fullName = fieldsFor(type).length > 1 ? `${name} ${mode} ${field.label}` : `${name} ${mode}`;
  const common = {
    key: field.id,
    'aria-label': fullName,
    'aria-invalid': invalid ? 'true' : undefined,
    'aria-describedby': describedBy,
    disabled,
    style: INPUT_STYLE,
  };
  const value = cell[field.id] ?? '';
  if (field.kind === 'unit') {
    return createElement(
      'select',
      { ...common, value: value === 'rem' ? 'rem' : 'px', onChange: (event: { target: { value: string } }) => onChange(field.id, event.target.value) },
      ...LENGTH_UNITS.map((unit) => createElement('option', { key: unit, value: unit }, unit)),
    );
  }
  if (field.kind === 'font') {
    return createElement(
      'select',
      { ...common, value, onChange: (event: { target: { value: string } }) => onChange(field.id, event.target.value) },
      createElement('option', { key: 'none', value: '' }, 'No value'),
      ...fonts.map((font) => createElement('option', { key: font, value: font }, font)),
    );
  }
  return createElement('input', {
    ...common,
    type: field.kind === 'number' ? 'number' : 'text',
    inputMode: field.kind === 'number' ? 'decimal' : undefined,
    spellCheck: false,
    autoComplete: 'off',
    maxLength: field.kind === 'text' ? COLOR_MAX_LENGTH : undefined,
    value,
    onChange: (event: { target: { value: string } }) => onChange(field.id, event.target.value),
  });
}

/** The typed editor for one group. Renders no control at all when `locked` is set. */
export function TokensEditor(props: TokenEditorProps): ReactNode {
  const { locked, scope, layerLabel, groupLabel, tokens, groupNames, fonts, removalNotice } = props;
  const [cells, setCells] = useState<Cells>(() => cellsFromTokens(tokens));
  const [memory, setMemory] = useState<EditorMemory>(() => ({
    revision: props.revision,
    baseline: serializeCells(tokens, cellsFromTokens(tokens)),
    stale: false,
    status: revisionText(props.revision),
    problem: null,
    signIn: false,
  }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const apiFetch = useApiFetch();

  const heading = `Edit ${groupLabel} tokens, ${layerLabel}`;
  if (locked !== null) {
    return createElement('section', { 'aria-label': heading }, createElement('p', { role: 'status' }, locked));
  }

  const groupTokens = tokens.filter((token) => groupNames.includes(token.name));
  const dirty = serializeCells(tokens, cells) !== memory.baseline;
  const canSave = !pending && dirty && !memory.stale;

  function setField(name: string, mode: EditorMode, fieldId: string, text: string): void {
    const key = cellKey(name, mode);
    setCells((prev) => ({ ...prev, [key]: { ...(prev[key] ?? {}), [fieldId]: text } }));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  async function save(): Promise<void> {
    if (!canSave) return;
    const built = buildSaveBody(tokens, cells, memory.revision, fonts);
    if (!built.ok) {
      setErrors(built.errors);
      setMemory((prev) => ({ ...prev, status: '', problem: 'Fix the fields marked invalid. Nothing was saved.', signIn: false }));
      return;
    }
    const sent = serializeCells(tokens, cells);
    setPending(true);
    setMemory((prev) => ({ ...prev, status: 'Saving...', problem: null, signIn: false }));
    let result: StudioClientResult<unknown>;
    try {
      result = (await apiFetch(draftPath(scope) as `/api/studio/${string}`, { method: 'PUT', json: built.body })) as StudioClientResult<unknown>;
    } catch {
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    setPending(false);
    const reply = readSaveReply(result);
    setMemory((prev) => applySaveReply(prev, sent, reply));
    if (reply.ok) {
      setErrors({});
      props.onSaved();
    }
  }

  return createElement(
    'section',
    { 'aria-labelledby': 'tokens-editor-heading' },
    createElement('h2', { id: 'tokens-editor-heading' }, heading),
    createElement('p', null, 'Blank means this layer sets no value for the token. Both modes blank removes it from this layer.'),
    removalNotice === null ? null : createElement('p', { role: 'status' }, removalNotice),
    createElement(
      'form',
      {
        onSubmit: (event: { preventDefault: () => void }) => {
          event.preventDefault();
          void save();
        },
        noValidate: true,
      },
      createElement(
        'div',
        { className: 'studio-table-frame', role: 'region', tabIndex: 0, 'aria-label': heading },
        createElement(
          'table',
          null,
          createElement('caption', { style: { textAlign: 'left', padding: '0 0 8px' } }, heading),
          createElement(
            'thead',
            null,
            createElement(
              'tr',
              null,
              createElement('th', { scope: 'col', style: CELL_STYLE }, 'Token'),
              createElement('th', { scope: 'col', style: CELL_STYLE }, 'Light'),
              createElement('th', { scope: 'col', style: CELL_STYLE }, 'Dark'),
            ),
          ),
          createElement(
            'tbody',
            null,
            ...groupTokens.map((token) => {
              const errLight = errors[cellKey(token.name, 'light')];
              const errDark = errors[cellKey(token.name, 'dark')];
              const modeCell = (mode: EditorMode, error: string | undefined) => {
                const errId = `err-${token.name}-${mode}`;
                const cell = cells[cellKey(token.name, mode)] ?? {};
                return createElement(
                  'td',
                  { style: CELL_STYLE },
                  ...fieldsFor(token.type).map((field) =>
                    createElement(
                      'div',
                      { key: field.id, style: FIELD_STYLE },
                      fieldInput(token.name, mode, field, cell, fonts, error !== undefined, error === undefined ? undefined : errId,
                        (fieldId, text) => setField(token.name, mode, fieldId, text), token.type, pending),
                    ),
                  ),
                  error === undefined ? null : createElement('p', { id: errId, style: ERROR_STYLE }, error),
                );
              };
              return createElement(
                'tr',
                { key: token.name },
                createElement('th', { scope: 'row', style: NAME_STYLE }, token.name),
                modeCell('light', errLight),
                modeCell('dark', errDark),
              );
            }),
          ),
        ),
      ),
      createElement(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', margin: '12px 0' } },
        createElement(
          'button',
          { type: 'submit', disabled: !canSave, style: { ...TARGET_STYLE, padding: '0 16px' } },
          'Save draft',
        ),
        createElement('span', { role: 'status', 'aria-live': 'polite' }, pending ? 'Saving...' : memory.status),
        !dirty && !pending ? createElement('span', null, 'No changes to save.') : null,
        memory.stale ? createElement('span', null, 'Reload the page to save again.') : null,
      ),
      memory.problem === null ? null : createElement('p', { role: 'alert', style: ERROR_STYLE }, memory.problem),
      memory.signIn ? createElement('p', null, createElement('a', { href: '/login', style: SIGN_IN_STYLE }, 'Sign in again')) : null,
    ),
  );
}
