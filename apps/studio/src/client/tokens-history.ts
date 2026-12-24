/**
 * Undo and redo of local, unsaved token edits (S4 P20). Pure: no React, no hooks, no next/* and no ./release entry.
 * The editor (tokens-editor.ts) keeps one TokensHistory in state and reads its cells and drops from the present step.
 * Every state change the component makes goes through one of the functions below, so the rules are tested directly.
 *
 * Scope: only what the editor changed since the last save or 409 load. A save or a load moves the saved baseline,
 * so the editor starts a new history from the state it now shows (historyAfterSave, historyAfterLoad). Undo therefore
 * never goes back past the baseline, and every step is compared with the same saved layer, so the dirty flag and Save
 * follow each step. Reset, Override, Drop override and the stored-entry Drop are steps too; nothing is sent by any.
 */

import { cellKey, type Cells, type EditorMode, type EditorToken, type RowAction, serializeCells } from './tokens-editor-model.ts';

/** The editor's local state: the cells shown and the stored entries dropped (both unsaved until Save). */
export type HistorySnapshot = { cells: Cells; dropped: readonly string[] };
/** A snapshot with the label of the edit that produced it, so undo and redo can say what they changed. */
export type HistoryStep = { snapshot: HistorySnapshot; label: string };
export type TokensHistory = {
  /** Oldest first. Each entry is a state the user can return to with undo. */
  past: readonly HistoryStep[];
  /** The state the editor shows now, and the label of the edit that produced it. */
  present: HistoryStep;
  /** Undone states, nearest first. A new edit clears them. */
  future: readonly HistoryStep[];
  /** The run key of the last recorded edit (one field's typing), or null once the run has ended. */
  lastKey: string | null;
};

/** Most undo steps kept. Older steps fall off the start, so memory stays bounded while editing. */
export const HISTORY_LIMIT = 100;

export function createHistory(snapshot: HistorySnapshot): TokensHistory {
  return { past: [], present: { snapshot, label: '' }, future: [], lastKey: null };
}

/** Canonical text of a snapshot: the serialized cells (token order, blank cells as null) and the sorted drops. */
function snapshotText(tokens: readonly EditorToken[], snapshot: HistorySnapshot): string {
  return JSON.stringify([serializeCells(tokens, snapshot.cells), [...snapshot.dropped].sort()]);
}

/**
 * Records one local change. Three cases:
 * - The saved text is unchanged (a unit chosen on a blank cell): no step, but the present snapshot takes the new
 *   units, so the choice is kept for the next value typed. The run ends.
 * - The same run key as the last edit (one field's typing): the run continues in the current step. If the run has
 *   returned to the state before it (a value typed and then deleted), the empty step is dropped and the run ends.
 * - Any other change: a new step, which clears redo.
 */
export function recordEdit(
  history: TokensHistory,
  tokens: readonly EditorToken[],
  snapshot: HistorySnapshot,
  edit: { key: string | null; label: string },
): TokensHistory {
  if (snapshotText(tokens, snapshot) === snapshotText(tokens, history.present.snapshot)) {
    return { past: history.past, present: { snapshot, label: history.present.label }, future: [], lastKey: null };
  }
  const last = history.past[history.past.length - 1];
  if (edit.key !== null && edit.key === history.lastKey && last !== undefined) {
    if (snapshotText(tokens, snapshot) === snapshotText(tokens, last.snapshot)) {
      return { past: history.past.slice(0, -1), present: { snapshot, label: last.label }, future: [], lastKey: null };
    }
    return { past: history.past, present: { snapshot, label: edit.label }, future: [], lastKey: edit.key };
  }
  const past = [...history.past, history.present].slice(-HISTORY_LIMIT);
  return { past, present: { snapshot, label: edit.label }, future: [], lastKey: edit.key };
}

/** Applies a change to the present snapshot as one recorded change. The change sees the latest state (pure). */
export function applyChange(
  history: TokensHistory,
  tokens: readonly EditorToken[],
  change: (snapshot: HistorySnapshot) => HistorySnapshot,
  edit: { key: string | null; label: string },
): TokensHistory {
  return recordEdit(history, tokens, change(history.present.snapshot), edit);
}

/**
 * One field of one cell changed (text, number, unit or font). The run key is per field, so typing in one field and
 * then another starts a new step, even inside the same mode of a shadow.
 */
export function editCellField(
  history: TokensHistory,
  tokens: readonly EditorToken[],
  name: string,
  mode: EditorMode,
  fieldId: string,
  text: string,
): TokensHistory {
  const key = cellKey(name, mode);
  return applyChange(
    history,
    tokens,
    (snapshot) => ({ ...snapshot, cells: { ...snapshot.cells, [key]: { ...(snapshot.cells[key] ?? {}), [fieldId]: text } } }),
    { key: `${key}|${fieldId}`, label: cellEditLabel(name, mode) },
  );
}

/** Ends the current typing run (blur, a save attempt, undo or redo). The next edit starts a new step. */
export function endRun(history: TokensHistory): TokensHistory {
  return history.lastKey === null ? history : { ...history, lastKey: null };
}

export function canUndoHistory(history: TokensHistory): boolean {
  return history.past.length > 0;
}

export function canRedoHistory(history: TokensHistory): boolean {
  return history.future.length > 0;
}

/** Returns to the state before the present step. Nothing to undo returns the same history object. */
export function undoHistory(history: TokensHistory): TokensHistory {
  const previous = history.past[history.past.length - 1];
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
    lastKey: null,
  };
}

/** Re-applies the nearest undone step. Nothing to redo returns the same history object. */
export function redoHistory(history: TokensHistory): TokensHistory {
  const next = history.future[0];
  if (next === undefined) return history;
  return { past: [...history.past, history.present], present: next, future: history.future.slice(1), lastKey: null };
}

/**
 * Undo or redo as the editor runs it. While a save or a load is pending (busy) nothing moves, so the state under a
 * pending request is the state that was sent.
 */
export function stepHistory(history: TokensHistory, direction: 'undo' | 'redo', busy: boolean): TokensHistory {
  if (busy) return history;
  return direction === 'undo' ? undoHistory(history) : redoHistory(history);
}

/** The history after a save reply: a success makes the saved state the baseline; a failure keeps the history. */
export function historyAfterSave(previous: TokensHistory, saved: boolean, sent: HistorySnapshot): TokensHistory {
  return saved ? createHistory(sent) : previous;
}

/** The history after a 409 Keep or Discard load: the state shown becomes the baseline, so undo cannot go past it. */
export function historyAfterLoad(loaded: HistorySnapshot): TokensHistory {
  return createHistory(loaded);
}

/**
 * Where focus goes after undo or redo. When the focused control was removed by the step (a Drop or Reset button that
 * no longer exists), focus moves to the editor heading, so keyboard undo and redo still reach the editor.
 */
export function focusAfterStep(wasInside: boolean, isInside: boolean): 'editor-heading' | 'keep' {
  return wasInside && !isInside ? 'editor-heading' : 'keep';
}

/** The status text after an undo. The label is the undone step, so the change is announced, not only shown. */
export function undoNote(label: string): string {
  return `Undid ${label}. Draft not saved.`;
}

export function redoNote(label: string): string {
  return `Redid ${label}. Draft not saved.`;
}

export type HistoryKey = { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean };
/** The focused element, copied out of the DOM so the decision is testable. */
export type HistoryTarget = { tagName: string; type: string; isContentEditable: boolean };

const NON_TEXT_INPUT_TYPES = ['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'];

/**
 * A focused text field keeps the browser's own undo (it undoes the typed text), so the editor does not intercept
 * there. Other focused controls (buttons, selects, the table) take the editor's undo and redo.
 */
export function isNativeTextTarget(target: HistoryTarget): boolean {
  if (target.isContentEditable) return true;
  const tag = target.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if (tag !== 'input') return false;
  return !NON_TEXT_INPUT_TYPES.includes(target.type.toLowerCase());
}

/** Ctrl or Cmd with Z (Shift+Z redoes), or Ctrl+Y. Alt combinations are not shortcuts here. */
export function historyShortcut(event: HistoryKey): 'undo' | 'redo' | null {
  if (event.altKey || !(event.ctrlKey || event.metaKey)) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && event.ctrlKey && !event.metaKey && !event.shiftKey) return 'redo';
  return null;
}

/** Whether a keydown runs undo or redo. Busy (saving or loading) and native text fields are ignored. */
export function shortcutDecision(event: HistoryKey, target: HistoryTarget, busy: boolean): 'undo' | 'redo' | 'ignore' {
  const action = historyShortcut(event);
  if (action === null || busy || isNativeTextTarget(target)) return 'ignore';
  return action;
}

/** The label of a cell edit: the token and its mode, for example "builder-accent light edit". */
export function cellEditLabel(name: string, mode: EditorMode): string {
  return `${name} ${mode} edit`;
}

/** The label of a row action step (Reset, Override or Drop override), for the undo and redo status. */
export function rowActionLabel(action: RowAction, name: string): string {
  if (action === 'reset') return `${name} reset`;
  if (action === 'drop-override') return `${name} override dropped`;
  return `${name} override`;
}

/** The label of a stored-entry Drop step. */
export function dropLabel(name: string): string {
  return `${name} dropped`;
}
