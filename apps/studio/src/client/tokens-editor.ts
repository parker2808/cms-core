'use client';

/**
 * Theme tokens editor component (S4 P16a; WF-4.1 shared and WF-4.2 project override). The pure model (types,
 * parsing, save body, reply reading) is in tokens-editor-model.ts, which server pages may import. This file
 * exports only the component and its props type, so the 'use client' boundary carries no other value.
 *
 * Unsaved edits are guarded: a page unload asks before leaving, and an in-app link to another scope or group
 * asks first. Save uses aria-disabled rather than disabled, so it keeps keyboard focus after a save.
 *
 * P16b: Reset (shared), Override and Drop override (project) change only their token's cells. Stored orphans and
 * invalid values each need an explicit Drop before Save. After a 409 the user keeps their changes on the newer
 * draft (their changed tokens win, the rest take the saved values) or discards them; nothing is sent until Save.
 *
 * P20: Undo and Redo (buttons, and Ctrl or Cmd with Z, Shift+Z or Ctrl+Y outside a text field) step through local
 * unsaved edits only: cells, Reset, Override, Drop override and stored-entry drops. A save or a 409 load starts a new
 * history from the state shown (tokens-history.ts), so undo never restores a value the saved layer does not have.
 *
 * P21: after a 409, "Export my edits as a JSON file" downloads the local draft (draftExport in tokens-editor-model.ts).
 * It is built in the browser from the same cells a save would send, and nothing is sent to the server.
 */

import { createElement, type ReactNode, useEffect, useRef, useState } from 'react';

import { useApiFetch } from './csrf-provider.ts';
import type { StudioClientResult } from './studio-csrf.ts';
import {
  applyLoad,
  applySaveReply,
  buildSaveBody,
  type Cell,
  cellKey,
  type Cells,
  cellsFromTokens,
  clearedCells,
  controlLock,
  draftExport,
  draftPath,
  type EditorMemory,
  type EditorMode,
  type EditorToken,
  exportNote,
  fieldsFor,
  type FieldSpec,
  hasOwnValue,
  inheritedCells,
  invalidEntryText,
  isDirty,
  leaveFlagAfter,
  lightKeptNames,
  linkClickDecision,
  type LoadChoice,
  readLoadReply,
  readPath,
  readSaveReply,
  revisionText,
  type RowAction,
  rowActionDecision,
  rowActionNote,
  saveAvailable,
  storedEntriesNotice,
  type StoredNotDropped,
  undroppedEntries,
  unloadDecision,
} from './tokens-editor-model.ts';
import {
  applyChange,
  canRedoHistory,
  canUndoHistory,
  createHistory,
  dropLabel,
  editCellField,
  endRun,
  focusAfterStep,
  historyAfterLoad,
  historyAfterSave,
  type HistoryKey,
  type HistorySnapshot,
  redoNote,
  rowActionLabel,
  shortcutDecision,
  stepHistory,
  type TokensHistory,
  undoNote,
} from './tokens-history.ts';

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
  /** Stored names the package no longer has (orphans) and stored values that are invalid. Each is dropped explicitly. */
  orphans: readonly string[];
  invalid: readonly string[];
  /** Project view only: the shared values (resolved, both modes) that Override copies. Null for the shared layer. */
  inherited: Readonly<Record<string, { light: unknown; dark?: unknown }>> | null;
  /** Lock reason from the read view, or null. When set, no editable control is rendered. */
  locked: string | null;
  /** Called after the server state this editor shows has changed (a save, or a loaded draft), so the read view refreshes. */
  onSaved: () => void;
  /** P18: reports unsaved edits, so the import control is refused while they exist (an import remounts this editor). */
  onDirtyChange?: (dirty: boolean) => void;
};

const ACTION_STYLE = { ...TARGET_STYLE, padding: '0 12px', marginTop: '4px' } as const;

/**
 * Saves a JSON text as a file through an object URL (P21). Returns false when a listener cancelled the click (the
 * leave guard does not, for a download link, but a cancelled click is not reported as saved). The URL is revoked
 * after a short delay, so the browser has started the download before the address goes away. Browser only: nothing
 * here reaches the server.
 */
function downloadJson(filename: string, json: string): boolean {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  const started = link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return started;
}

function control(
  name: string,
  mode: EditorMode,
  field: FieldSpec,
  cell: Cell,
  fonts: readonly string[],
  describedBy: string | undefined,
  onChange: (text: string) => void,
  pending: boolean,
  onLeave: () => void,
): ReactNode {
  const lock = controlLock(pending, field.kind);
  const common = {
    'aria-label': `${name} ${mode} ${field.label}`,
    'aria-describedby': describedBy,
    'aria-invalid': describedBy === undefined ? undefined : 'true',
    disabled: lock.disabled,
    style: INPUT_STYLE,
    // Leaving a control ends its typing run (P20): the next value typed is a new undo step.
    onBlur: onLeave,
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

const STORED_HEADING_ID = 'tokens-stored-heading';
const actionButtonId = (name: string): string => `tokens-action-${name}`;
const rowHeadId = (name: string): string => `tokens-row-${name}`;
const droppedId = (name: string): string => `tokens-dropped-${name}`;

/** Stored orphan names and invalid values, each with its own Drop. Renders nothing when there are none. */
function storedSection(
  stored: { orphans: readonly string[]; invalid: readonly string[]; lightKept: readonly string[] },
  dropped: readonly string[],
  total: number,
  undroppedCount: number,
  busy: boolean,
  onDrop: (name: string, clickDetail: number) => void,
): ReactNode {
  const notice = storedEntriesNotice(undroppedCount, total);
  if (notice === null) return null;
  const rows = [
    ...stored.orphans.map((name) => ({ name, kind: 'not released by this package' })),
    ...stored.invalid.map((name) => ({ name, kind: invalidEntryText(name, stored.lightKept.includes(name)) })),
  ];
  return createElement(
    'section',
    { 'aria-labelledby': 'tokens-stored-heading' },
    createElement('h3', { id: STORED_HEADING_ID, tabIndex: -1, style: HEADING_STYLE }, 'Stored entries to drop'),
    createElement('p', { role: 'status' }, notice),
    createElement(
      'ul',
      { style: { listStyle: 'none', padding: 0, margin: '0 0 12px' } },
      ...rows.map((row) =>
        createElement(
          'li',
          { key: `${row.kind}|${row.name}`, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', margin: '0 0 4px' } },
          createElement('span', { style: { overflowWrap: 'anywhere' } }, row.name),
          createElement('span', null, `(${row.kind})`),
          dropped.includes(row.name)
            ? createElement('span', { id: droppedId(row.name), tabIndex: -1 }, 'Dropped. Saving removes it.')
            : createElement(
                'button',
                {
                  type: 'button',
                  'aria-label': `Drop ${row.name}`,
                  disabled: busy,
                  style: ACTION_STYLE,
                  onClick: (event: { detail: number }) => onDrop(row.name, event.detail),
                },
                'Drop',
              ),
        ),
      ),
    ),
  );
}

/** The typed editor for one group. Renders no control at all when `locked` is set. */
export function TokensEditor(props: TokenEditorProps): ReactNode {
  const { locked, scope, layerLabel, groupLabel, tokens, groupNames, fonts, inherited } = props;
  // P20: the local state (the cells shown and the stored-entry drops) is the present step of one history, so undo
  // and redo move both together. Every edit goes through commitEdit; a save or a load starts a new history.
  const [history, setHistory] = useState<TokensHistory>(() => createHistory({ cells: cellsFromTokens(tokens), dropped: [] }));
  const cells = history.present.snapshot.cells;
  const dropped = history.present.snapshot.dropped;
  // `saved` is the cells of the last draft this editor saved or loaded. Dirty means the cells or the stored-entry
  // drops differ from it. Keep and reload move it to the server state.
  const [saved, setSaved] = useState<Cells>(() => cellsFromTokens(tokens));
  const [stored, setStored] = useState<{ orphans: readonly string[]; invalid: readonly string[]; lightKept: readonly string[] }>(() => ({
    orphans: props.orphans,
    invalid: props.invalid,
    // A stored invalid entry whose light value survived the read loses only its dark value on save.
    lightKept: tokens.filter((token) => props.invalid.includes(token.name) && token.light !== undefined).map((token) => token.name),
  }));
  // After an action the focus goes to its control when it still exists, else to the fallback (the row or the list).
  const [focusIds, setFocusIds] = useState<[string, string] | null>(null);
  const [memory, setMemory] = useState<EditorMemory>(() => ({
    revision: props.revision,
    stale: false,
    conflict: false,
    status: revisionText(props.revision),
    problem: null,
    signIn: false,
  }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const apiFetch = useApiFetch();
  const dirtyRef = useRef(false);
  const leavingRef = useRef(false);
  // P20: the editor section, and whether focus was inside it when an undo or redo ran (see the effect below).
  const sectionRef = useRef<HTMLElement | null>(null);
  const focusWasInsideRef = useRef(false);

  const heading = `Edit ${groupLabel} tokens, ${layerLabel}`;
  const groupTokens = tokens.filter((token) => groupNames.includes(token.name));
  const undropped = undroppedEntries(stored.orphans, stored.invalid, dropped);
  const storedTotal = stored.orphans.length + stored.invalid.length;
  const dirty = isDirty(tokens, cells, saved, dropped);
  const busy = pending || loading;
  const canSave = saveAvailable({ busy, dirty, stale: memory.stale, undropped: undropped.length });
  const canUndo = !busy && canUndoHistory(history);
  const canRedo = !busy && canRedoHistory(history);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  // P18: the import control reads this, so it is refused while edits are unsaved.
  const onDirtyChange = props.onDirtyChange;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // P20: an undo or redo can remove the focused control (a Drop or Reset button). Focus then goes to the heading, so
  // keyboard undo and redo still reach the editor's key handler.
  useEffect(() => {
    const wasInside = focusWasInsideRef.current;
    focusWasInsideRef.current = false;
    const isInside = sectionRef.current?.contains(document.activeElement) ?? false;
    if (focusAfterStep(wasInside, isInside) === 'editor-heading') document.getElementById('tokens-editor-heading')?.focus();
  }, [history]);

  useEffect(() => {
    if (focusIds === null) return;
    const [first, fallback] = focusIds;
    (document.getElementById(first) ?? document.getElementById(fallback))?.focus();
    setFocusIds(null);
  }, [focusIds]);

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
          download: link.hasAttribute('download'),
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

  /**
   * One local change, as a step of the history (P20). The change is applied to the latest state inside the update, so
   * two edits in a row cannot lose each other. A change that leaves the state as it was is not a step.
   */
  function commitEdit(label: string, change: (snapshot: HistorySnapshot) => HistorySnapshot): void {
    // The user is editing, so they are staying: the next leave asks again.
    leavingRef.current = leaveFlagAfter('field-edited');
    setHistory((prev) => applyChange(prev, tokens, change, { key: null, label }));
  }

  /** Ends the typing run of the control that was left (P20). */
  function endTypingRun(): void {
    setHistory((prev) => endRun(prev));
  }

  function setField(name: string, mode: EditorMode, fieldId: string, text: string): void {
    // The user is editing, so they are staying: the next leave asks again.
    leavingRef.current = leaveFlagAfter('field-edited');
    setHistory((prev) => editCellField(prev, tokens, name, mode, fieldId, text));
    const key = cellKey(name, mode);
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  async function save(): Promise<void> {
    // A save attempt ends the typing run, so an edit after it is a new undo step.
    endTypingRun();
    if (!canSave) return;
    const built = buildSaveBody(tokens, cells, memory.revision, fonts);
    if (!built.ok) {
      setErrors(built.errors);
      setMemory((prev) => ({ ...prev, status: '', problem: 'Not saved. Fix the fields marked invalid.', signIn: false }));
      return;
    }
    const sentCells = cells;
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
    setMemory((prev) => applySaveReply(prev, reply));
    if (reply.ok) {
      // Controls are locked while the save is pending, so the cells sent are the cells now shown.
      setSaved(sentCells);
      // A save moves the baseline: undo starts again from the saved state, so no step can restore an unsaved value.
      setHistory((prev) => historyAfterSave(prev, reply.ok, { cells: sentCells, dropped: [] }));
      setStored({ orphans: [], invalid: [], lightKept: [] });
      setErrors({});
      props.onSaved();
    }
  }

  /**
   * Loads the saved draft from the server after a 409. `keep` keeps the user's changed tokens and takes the saved
   * value for the rest (the next save uses the newer revision the user has now seen). `discard` takes the saved
   * draft and drops the user's edits. Neither sends anything. A failed read keeps the choice open.
   */
  async function loadSaved(choice: LoadChoice): Promise<void> {
    if (busy) return;
    setLoading(true);
    let result: StudioClientResult<unknown>;
    try {
      result = (await apiFetch(readPath(scope) as `/api/studio/${string}`, { method: 'GET' })) as StudioClientResult<unknown>;
    } catch {
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    setLoading(false);
    const reply = readLoadReply(result, scope);
    if (!reply.ok) {
      setMemory((prev) => ({ ...prev, status: '', problem: reply.message, signIn: reply.signIn }));
      return;
    }
    const { snapshot } = reply;
    const outcome = applyLoad(choice, { tokens, cells, saved, dropped, snapshot });
    const names = (list: string[]) => list.join(', ');
    setSaved(outcome.saved);
    // The loaded state is the new baseline: undo does not go back past it (see createHistory).
    setHistory(historyAfterLoad({ cells: outcome.cells, dropped: outcome.dropped }));
    setStored({ orphans: snapshot.orphans, invalid: snapshot.invalid, lightKept: lightKeptNames(snapshot.invalid, snapshot.values) });
    setErrors({});
    setMemory({
      revision: snapshot.revision,
      stale: false,
      conflict: false,
      status:
        choice === 'discard'
          ? `Loaded saved draft r${snapshot.revision}. Your edits were discarded.`
          : `Loaded saved draft r${snapshot.revision}. Your edits are kept and not saved yet.${outcome.kept.length > 0 ? ` Saved changes kept for: ${names(outcome.kept)}.` : ''}`,
      problem:
        outcome.conflicts.length > 0 ? `Your edits replace the saved value for: ${names(outcome.conflicts)}. Check them before you save.` : null,
      signIn: false,
    });
    props.onSaved();
  }

  /**
   * A row action changes only its token's cells here; nothing is sent until Save. The row is announced in the status
   * line. A second click of a double click is ignored, so Drop override cannot turn into Override and copy back.
   */
  function runRowAction(action: RowAction, name: string, clickDetail: number, next: (current: Cells) => Cells): void {
    if (rowActionDecision(clickDetail) === 'ignore') return;
    commitEdit(rowActionLabel(action, name), (snapshot) => ({ ...snapshot, cells: next(snapshot.cells) }));
    setErrors({});
    setMemory((prev) => ({ ...prev, status: rowActionNote(action, name), problem: null, signIn: false }));
    setFocusIds([actionButtonId(name), rowHeadId(name)]);
  }

  function dropEntry(name: string, clickDetail: number): void {
    if (rowActionDecision(clickDetail) === 'ignore') return;
    commitEdit(dropLabel(name), (snapshot) => ({
      ...snapshot,
      dropped: snapshot.dropped.includes(name) ? snapshot.dropped : [...snapshot.dropped, name],
    }));
    setMemory((prev) => ({ ...prev, status: `${name} dropped. Saving removes it.`, problem: null, signIn: false }));
    setFocusIds([droppedId(name), STORED_HEADING_ID]);
  }

  /**
   * Undo or redo of the local state (P20). Nothing is sent. Busy (saving or loading) does nothing, and so does a step
   * that does not exist. The status names the step, so the change is announced as well as shown.
   */
  function moveHistory(direction: 'undo' | 'redo'): void {
    const moved = stepHistory(history, direction, busy);
    if (moved === history) return;
    leavingRef.current = leaveFlagAfter('field-edited');
    focusWasInsideRef.current = sectionRef.current?.contains(document.activeElement) ?? false;
    setHistory(moved);
    setErrors({});
    // Only the status line changes. A conflict explanation, an unknown-outcome note or the sign-in link stays as it was.
    setMemory((prev) => ({
      ...prev,
      status: direction === 'undo' ? undoNote(history.present.label) : redoNote(moved.present.label),
    }));
  }

  /** Ctrl or Cmd with Z, or Ctrl+Y, outside a text field (a text field keeps the browser's own undo). */
  function onEditorKeyDown(event: HistoryKey & { target: EventTarget | null; preventDefault: () => void }): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const decision = shortcutDecision(
      event,
      { tagName: target.tagName, type: target instanceof HTMLInputElement ? target.type : '', isContentEditable: target.isContentEditable },
      busy,
    );
    if (decision === 'ignore') return;
    event.preventDefault();
    moveHistory(decision);
  }

  /**
   * P21: downloads the local draft after a 409, as the file a save would have sent plus what it leaves out. The status
   * line names the file and any values that are not in it. Only the browser is involved: no request is made.
   */
  function exportEdits(): void {
    const exported = draftExport({
      scope,
      revision: memory.revision,
      tokens,
      cells,
      fonts,
      storedNotDropped: undropped.map((name): StoredNotDropped => ({ name, removes: stored.lightKept.includes(name) ? 'dark-value' : 'entry' })),
    });
    if (exported === null) {
      setMemory((prev) => ({ ...prev, status: 'This layer cannot be exported. Nothing was sent to the server.' }));
      return;
    }
    let started: boolean;
    try {
      started = downloadJson(exported.filename, exported.json);
    } catch {
      setMemory((prev) => ({ ...prev, status: 'The file could not be created in this browser. Nothing was sent to the server.' }));
      return;
    }
    // A cancelled click saved nothing, so it is not reported as an export. Only the status line changes either way.
    if (!started) {
      setMemory((prev) => ({ ...prev, status: 'The download was cancelled. No file was saved and nothing was sent to the server.' }));
      return;
    }
    setMemory((prev) => ({ ...prev, status: exportNote(exported) }));
  }

  /** The row's layer state as text, and the one action it offers: Reset (shared), Override or Drop override (project). */
  function actionCell(token: EditorToken): ReactNode {
    const own = hasOwnValue(cells, token);
    const inheritedValue = inherited?.[token.name];
    let text = own ? 'Set here' : 'Package default';
    type Action = { kind: RowAction; label: string; aria: string; run: (current: Cells) => Cells };
    let action: Action | null = null;
    if (inherited === null) {
      if (own) action = { kind: 'reset', label: 'Reset', aria: `Reset ${token.name}`, run: (current) => clearedCells(current, token) };
    } else {
      text = own ? 'Overridden' : 'Follows shared';
      if (own) {
        action = { kind: 'drop-override', label: 'Drop override', aria: `Drop override for ${token.name}`, run: (current) => clearedCells(current, token) };
      } else if (inheritedValue !== undefined) {
        action = { kind: 'override', label: 'Override', aria: `Override ${token.name}`, run: (current) => inheritedCells(current, token, inheritedValue) };
      }
    }
    const chosen: Action | null = action;
    return createElement(
      'td',
      { style: CELL_STYLE },
      createElement('p', { style: { margin: '0 0 4px' } }, text),
      chosen === null
        ? null
        : createElement(
            'button',
            {
              type: 'button',
              id: actionButtonId(token.name),
              'aria-label': chosen.aria,
              disabled: busy,
              style: ACTION_STYLE,
              onClick: (event: { detail: number }) => runRowAction(chosen.kind, token.name, event.detail, chosen.run),
            },
            chosen.label,
          ),
    );
  }

  return createElement(
    'section',
    { 'aria-labelledby': 'tokens-editor-heading', onKeyDown: onEditorKeyDown, ref: sectionRef },
    createElement('h2', { id: 'tokens-editor-heading', tabIndex: -1, style: HEADING_STYLE }, heading),
    createElement('p', null, 'Blank means this layer sets no value for the token. Both modes blank removes it from this layer.'),
    storedSection(stored, dropped, storedTotal, undropped.length, busy, dropEntry),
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
              createElement('th', { scope: 'col', style: CELL_STYLE }, 'Action'),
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
                          (text) => setField(token.name, mode, field.id, text), busy, endTypingRun),
                      ),
                    ),
                  ),
                  error === undefined ? null : createElement('p', { id: errId, style: ERROR_STYLE }, error),
                );
              };
              return createElement(
                'tr',
                { key: token.name },
                createElement('th', { scope: 'row', id: rowHeadId(token.name), tabIndex: -1, style: NAME_STYLE }, token.name),
                modeCell('light'),
                modeCell('dark'),
                actionCell(token),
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
        createElement(
          'button',
          {
            type: 'button',
            'aria-disabled': canUndo ? undefined : 'true',
            style: { ...TARGET_STYLE, padding: '0 16px', opacity: canUndo ? 1 : 0.6 },
            onClick: () => moveHistory('undo'),
          },
          'Undo',
        ),
        createElement(
          'button',
          {
            type: 'button',
            'aria-disabled': canRedo ? undefined : 'true',
            style: { ...TARGET_STYLE, padding: '0 16px', opacity: canRedo ? 1 : 0.6 },
            onClick: () => moveHistory('redo'),
          },
          'Redo',
        ),
        createElement('span', { role: 'status', 'aria-live': 'polite' }, pending ? 'Saving...' : memory.status),
        !dirty && !pending ? createElement('span', null, 'No changes to save.') : null,
        memory.stale && !memory.conflict ? createElement('span', null, 'Reload the page to save again.') : null,
      ),
      memory.problem === null ? null : createElement('p', { role: 'alert', style: ERROR_STYLE }, memory.problem),
      // After a 409 the user chooses: keep their changed tokens on the newer draft, or discard them. Nothing is sent.
      memory.conflict
        ? createElement(
            'div',
            { role: 'group', 'aria-label': 'Newer saved draft', style: { display: 'flex', flexWrap: 'wrap', gap: '8px', margin: '0 0 12px' } },
            createElement(
              'button',
              { type: 'button', disabled: busy, style: { ...ACTION_STYLE, padding: '0 16px' }, onClick: () => void loadSaved('keep') },
              'Keep my edits and load the newer draft',
            ),
            createElement(
              'button',
              { type: 'button', disabled: busy, style: { ...ACTION_STYLE, padding: '0 16px' }, onClick: () => void loadSaved('discard') },
              'Discard my edits and load the saved draft',
            ),
            createElement(
              'button',
              { type: 'button', disabled: busy, style: { ...ACTION_STYLE, padding: '0 16px' }, onClick: exportEdits },
              'Export my edits as a JSON file',
            ),
          )
        : null,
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
