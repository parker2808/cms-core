'use client';

/**
 * Theme tokens editor component (S4 P16a; WF-4.1 shared and WF-4.2 project override). The pure model (types,
 * parsing, save body, reply reading) is in tokens-editor-model.ts, which server pages may import. This file
 * exports only the component and its props type, so the 'use client' boundary carries no other value.
 *
 * Unsaved edits are guarded: a page unload asks before leaving, and an in-app link to another scope or group
 * asks first. Save uses aria-disabled rather than disabled, so it keeps keyboard focus after a save.
 */

import { createElement, type ReactNode, useEffect, useRef, useState } from 'react';

import { useApiFetch } from './csrf-provider.ts';
import type { StudioClientResult } from './studio-csrf.ts';
import {
  applySaveReply,
  buildSaveBody,
  type Cell,
  cellKey,
  type Cells,
  cellsFromTokens,
  controlLock,
  draftPath,
  type EditorMemory,
  type EditorMode,
  type EditorToken,
  fieldsFor,
  type FieldSpec,
  leaveFlagAfter,
  linkClickDecision,
  readSaveReply,
  revisionText,
  serializeCells,
  unloadDecision,
} from './tokens-editor-model.ts';

const TARGET_STYLE = { minHeight: '44px', minWidth: '44px' } as const;
const INPUT_STYLE = { minHeight: '44px', minWidth: '7rem', maxWidth: '100%', boxSizing: 'border-box' } as const;
const FIELD_STYLE = { margin: '0 0 6px' } as const;
const LABEL_STYLE = { display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px', minHeight: '44px', maxWidth: '100%' } as const;
const CELL_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', minWidth: 0 } as const;
const NAME_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', whiteSpace: 'nowrap' } as const;
const ERROR_STYLE = { overflowWrap: 'anywhere', margin: '4px 0 0' } as const;
const HEADING_STYLE = { overflowWrap: 'anywhere' } as const;
const SIGN_IN_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;
const LEAVE_COPY = 'You have unsaved token edits. Leave this page and lose them?';

export type TokenEditorProps = {
  /** `shared`, or the stored project key. */
  scope: string;
  /** Plain-text description of the layer, for example "shared values" or "override for lil.p". */
  layerLabel: string;
  /** Group name, for example "color", used in headings. */
  groupLabel: string;
  revision: number;
  /** All tokens of the layer (every group), in schema order. */
  tokens: readonly EditorToken[];
  /** Tokens shown in this group, by name. */
  groupNames: readonly string[];
  fonts: readonly string[];
  /** Text noting that a save removes orphan or invalid stored entries, or null. */
  removalNotice: string | null;
  /** Lock reason from the read view, or null. When set, no editable control is rendered. */
  locked: string | null;
  onSaved: () => void;
};

function control(
  name: string,
  mode: EditorMode,
  field: FieldSpec,
  cell: Cell,
  fonts: readonly string[],
  describedBy: string | undefined,
  onChange: (text: string) => void,
  pending: boolean,
): ReactNode {
  const lock = controlLock(pending, field.kind);
  const common = {
    'aria-label': `${name} ${mode} ${field.label}`,
    'aria-describedby': describedBy,
    'aria-invalid': describedBy === undefined ? undefined : 'true',
    disabled: lock.disabled,
    style: INPUT_STYLE,
  };
  const value = cell[field.id] ?? '';
  const onSelect = (event: { target: { value: string } }) => onChange(event.target.value);
  if (field.kind === 'unit') {
    return createElement(
      'select',
      { ...common, value: value === 'rem' ? 'rem' : 'px', onChange: onSelect },
      createElement('option', { value: 'px' }, 'px'),
      createElement('option', { value: 'rem' }, 'rem'),
    );
  }
  if (field.kind === 'font') {
    return createElement(
      'select',
      { ...common, value, onChange: onSelect },
      createElement('option', { value: '' }, 'No value'),
      ...fonts.map((font) => createElement('option', { key: font, value: font }, font)),
    );
  }
  // Number fields are text inputs: type="number" reports unreadable text ("1e", "1,5") as an empty value,
  // which would look blank and drop the token on save. The parser refuses unreadable text with a field error.
  return createElement('input', {
    ...common,
    type: 'text',
    inputMode: field.kind === 'number' ? 'decimal' : 'text',
    spellCheck: false,
    autoComplete: 'off',
    readOnly: lock.readOnly,
    value,
    onChange: onSelect,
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
  const dirtyRef = useRef(false);
  const leavingRef = useRef(false);

  const heading = `Edit ${groupLabel} tokens, ${layerLabel}`;
  const groupTokens = tokens.filter((token) => groupNames.includes(token.name));
  const dirty = serializeCells(tokens, cells) !== memory.baseline;
  const canSave = !pending && dirty && !memory.stale;

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  // Unsaved edits: a reload or close asks (beforeunload), and a click on an in-app link to another page state asks
  // first. Both are off once the user confirms leaving, so the prompt is not repeated.
  useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent): void {
      if (unloadDecision({ dirty: dirtyRef.current, leaving: leavingRef.current }) === 'allow') return;
      event.preventDefault();
      event.returnValue = '';
    }
    function onClick(event: MouseEvent): void {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement)) return;
      const decision = linkClickDecision(
        {
          button: event.button,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          defaultPrevented: event.defaultPrevented,
          target: link.target,
          href: link.href,
        },
        { dirty: dirtyRef.current, leaving: leavingRef.current, pageHref: window.location.href },
      );
      if (decision === 'ignore') return;
      if (window.confirm(LEAVE_COPY)) {
        leavingRef.current = leaveFlagAfter('leave-confirmed');
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, []);

  if (locked !== null) {
    return createElement('section', { 'aria-label': heading }, createElement('p', { role: 'status' }, locked));
  }

  function setField(name: string, mode: EditorMode, fieldId: string, text: string): void {
    // The user is editing, so they are staying: the next leave asks again.
    leavingRef.current = leaveFlagAfter('field-edited');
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
      setMemory((prev) => ({ ...prev, status: '', problem: 'Not saved. Fix the fields marked invalid.', signIn: false }));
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
    createElement('h2', { id: 'tokens-editor-heading', style: HEADING_STYLE }, heading),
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
          createElement('caption', { style: { textAlign: 'left', padding: '0 0 8px', overflowWrap: 'anywhere' } }, heading),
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
              const modeCell = (mode: EditorMode) => {
                const key = cellKey(token.name, mode);
                const error = errors[key];
                const errId = `err-${token.name}-${mode}`;
                const cell = cells[key] ?? {};
                return createElement(
                  'td',
                  { style: CELL_STYLE },
                  ...fieldsFor(token.type).map((field) =>
                    createElement(
                      'div',
                      { key: field.id, style: FIELD_STYLE },
                      createElement(
                        'label',
                        { style: LABEL_STYLE },
                        createElement('span', null, field.label),
                        control(token.name, mode, field, cell, fonts, error === undefined ? undefined : errId,
                          (text) => setField(token.name, mode, field.id, text), pending),
                      ),
                    ),
                  ),
                  error === undefined ? null : createElement('p', { id: errId, style: ERROR_STYLE }, error),
                );
              };
              return createElement(
                'tr',
                { key: token.name },
                createElement('th', { scope: 'row', style: NAME_STYLE }, token.name),
                modeCell('light'),
                modeCell('dark'),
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
          {
            type: 'submit',
            'aria-disabled': canSave ? undefined : 'true',
            style: { ...TARGET_STYLE, padding: '0 16px', opacity: canSave ? 1 : 0.6 },
          },
          'Save draft',
        ),
        createElement('span', { role: 'status', 'aria-live': 'polite' }, pending ? 'Saving...' : memory.status),
        !dirty && !pending ? createElement('span', null, 'No changes to save.') : null,
        memory.stale ? createElement('span', null, 'Reload the page to save again.') : null,
      ),
      memory.problem === null ? null : createElement('p', { role: 'alert', style: ERROR_STYLE }, memory.problem),
      memory.signIn
        ? createElement(
            'p',
            null,
            createElement('a', { href: '/login', target: '_blank', rel: 'noopener', style: SIGN_IN_STYLE }, 'Sign in again (opens in a new tab)'),
          )
        : null,
    ),
  );
}
