'use client';

/**
 * Theme CSS import dialog for the tokens screen (S4 P18; WF-4.1 and WF-4.2; design section 3, Import). A trigger
 * opens a native modal <dialog>: paste CSS, Preview (server parse, nothing written), then Apply at the revision the
 * preview showed. The server parses the paste and computes every count; the client only displays them.
 *
 * Client rules: Apply is offered only for the exact text that was previewed (a stale preview is never applied to
 * different text), never while the layer has unsaved editor edits, and never when nothing was accepted. The apply
 * outcome is a state machine (ApplyPhase, applyPhaseAfter): the editor is hidden, not unmounted, while an apply is
 * pending or its result is waiting for the page to read the server draft, so undo history survives a refused apply.
 * Ignored entries can contain pasted text, so they render as text only. Pure helpers sit beside the component so
 * tests call them directly. No next/* and no ./release import.
 */

import { createElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useApiFetch } from './csrf-provider.ts';
import type { StudioClientResult } from './studio-csrf.ts';

/** Same limit as the server (IMPORT_CSS_MAX_LENGTH in src/server/tokens/import-css.ts); a test pins the two equal. */
export const IMPORT_CSS_LIMIT = 60000;

const TARGET_STYLE = { minHeight: '44px', minWidth: '44px' } as const;
const SIGN_IN_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;
const TEXT_STYLE = { overflowWrap: 'anywhere' } as const;
const TEXTAREA_STYLE = {
  width: '100%',
  maxWidth: '100%',
  minHeight: '12rem',
  boxSizing: 'border-box',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  overflowWrap: 'anywhere',
} as const;
const LIST_STYLE = { margin: '0 0 8px', paddingLeft: '1.25rem', overflowWrap: 'anywhere' } as const;

/**
 * Every button on this screen: 44 px target, at most the container width, and text that wraps. A button does not wrap an
 * unbroken word by itself, and the project name (up to 80 characters, no spaces) sits inside the trigger label, so it
 * needs overflow-wrap. An aria-disabled button is dimmed so it looks disabled.
 */
export function buttonStyle(enabled: boolean): Record<string, string> {
  return {
    ...TARGET_STYLE,
    padding: '0 16px',
    maxWidth: '100%',
    boxSizing: 'border-box',
    overflowWrap: 'anywhere',
    whiteSpace: 'normal',
    opacity: enabled ? '1' : '0.6',
  };
}

export const IMPORT_COPY = {
  unauthorized: 'Your session has ended. Sign in again.',
  csrf: 'Your page is out of date. Reload and retry.',
  forbidden: 'You do not have permission to import into this draft.',
  notFound: 'This project is no longer visible to you. Reload to see the current list.',
  archived: 'Nothing imported. This project was archived after this page loaded. Reload to see the current state.',
  busy: 'Nothing imported. Another save of this draft is running. Try again in a moment.',
  stale: 'Nothing imported. Someone saved this draft after this page loaded. Preview again to see the current draft.',
  tooLarge:
    'Too large to send. A request is limited to 64 KiB, and a paste with many non-ASCII or escaped characters can exceed that before it reaches 60,000 characters. Remove part of the CSS and preview again.',
  invalid: 'The server did not accept this paste. Check that it is CSS text of at most 60,000 characters.',
  unknown:
    'Could not confirm whether the import worked. The page is refreshing to show the saved draft. Check it before you import again.',
  previewFailed: 'Could not preview this paste. Nothing was written. Try again.',
  tooLong: 'Too long: 60,000 characters at most. Remove some CSS and preview again.',
  dirty: 'Save or discard your unsaved token edits before importing. Nothing was written.',
  changedText: 'The pasted text changed after the preview. Preview again before applying.',
  nothingAccepted: 'No accepted token names, so there is nothing to apply.',
  empty: 'Paste some CSS first.',
  busyApply: 'An import is running. Wait for it to finish.',
  loadingApply: 'The imported draft is loading. Import again after it loads.',
  editorHiddenApplying: 'Importing. The editor is hidden until the import finishes.',
  editorHiddenLoading: 'The editor is hidden until the saved draft loads.',
  staleEdits:
    'A newer saved draft is on the server. It is not shown yet, because you have unsaved edits. Save or discard them to load it.',
} as const;

export type ImportPreviewData = {
  /** `shared`, or the stored project key. */
  scope: string;
  revision: number;
  acceptedCount: number;
  ignoredCount: number;
  accepted: string[];
  ignored: string[];
};

/** A preview, with the exact text it was computed for. Apply sends that text, never the text now in the box. */
export type ImportPreview = ImportPreviewData & { css: string };

/**
 * A failed reply. `unknown` marks an apply whose outcome is not known (a network drop, a 5xx or a reply without a
 * clear refusal): the write may have happened, so the preview is dropped and the page refreshes.
 */
export type ImportFailure = { ok: false; message: string; signIn: boolean; stale: boolean; unknown: boolean };

export type ImportPreviewReading = { ok: true; preview: ImportPreviewData } | ImportFailure;

export type ImportApplyData = { scope: string; revision: number; changed: boolean; acceptedCount: number; ignoredCount: number };

export type ImportApplyReading = { ok: true; result: ImportApplyData } | ImportFailure;

/** The import path for one layer: the shared route, or the project's route (the key is encoded). */
export function importPath(scope: string): `/api/studio/${string}` {
  return scope === 'shared' ? '/api/studio/tokens/shared/import' : `/api/studio/tokens/${encodeURIComponent(scope)}/import`;
}

export function tooLongCss(css: string): boolean {
  return css.length > IMPORT_CSS_LIMIT;
}

/** Apply needs a preview of this exact text, no unsaved editor edits, nothing busy, and at least one accepted name. */
export function canApplyImport(input: { preview: ImportPreview | null; css: string; dirty: boolean; busy: boolean }): boolean {
  const { preview, css, dirty, busy } = input;
  if (preview === null || dirty || busy) return false;
  if (preview.css !== css || tooLongCss(css)) return false;
  return preview.acceptedCount > 0;
}

/** Why Apply is off for the current text, or null when it is available or no preview exists yet. */
export function applyBlockedReason(input: { preview: ImportPreview | null; css: string; dirty: boolean }): string | null {
  if (input.dirty) return IMPORT_COPY.dirty;
  if (input.preview === null) return null;
  if (input.preview.css !== input.css) return IMPORT_COPY.changedText;
  if (input.preview.acceptedCount === 0) return IMPORT_COPY.nothingAccepted;
  return null;
}

/** Stored entries that apply drops without listing them here (orphans and invalid values), or null when there are none. */
export function storedDropNotice(orphans: readonly string[], invalid: readonly string[]): string | null {
  const total = orphans.length + invalid.length;
  if (total === 0) return null;
  return `Applying also drops ${total} stored ${total === 1 ? 'entry' : 'entries'} that this package does not release or that are invalid. The stored entries list in the editor names them.`;
}

/**
 * Escape (or any close) while a request is pending reopens the dialog: a browser may close a modal on a repeated
 * Escape even after preventDefault, and the pending result must not be written into a closed dialog.
 */
export function closeDecision(pending: boolean): 'reopen' | 'close' {
  return pending ? 'reopen' : 'close';
}

// ---- Apply state machine (P18 review round 2) -------------------------------------------------------------------
//
// idle --start--> applying{base}
// applying --refused--> idle                  (a clear refusal: nothing was written; no refresh)
// applying --unknown--> unknown{base}         (outcome not known; the page refreshes; no revision is assumed)
// applying --applied(r)--> applied{r}         (success; the page must read a revision >= r before the editor shows)
// applied|unknown --remounted--> idle         (the editor was remounted on the server draft)
// Any other event leaves the phase as it is. Escape while applying reopens the dialog and changes nothing here.
// A scope change unmounts the whole route (page.tsx keys it by scope); the result of an in-flight request is dropped.

export type ApplyPhase =
  | { kind: 'idle' }
  | { kind: 'applying'; baseRevision: number }
  | { kind: 'applied'; revision: number }
  | { kind: 'unknown'; baseRevision: number };

export type ApplyEvent =
  | { type: 'start'; baseRevision: number }
  | { type: 'refused' }
  | { type: 'unknown' }
  | { type: 'applied'; revision: number }
  | { type: 'remounted' };

export function applyPhaseAfter(phase: ApplyPhase, event: ApplyEvent): ApplyPhase {
  switch (event.type) {
    case 'start':
      return phase.kind === 'applying' ? phase : { kind: 'applying', baseRevision: event.baseRevision };
    case 'refused':
      return phase.kind === 'applying' ? { kind: 'idle' } : phase;
    case 'unknown':
      return phase.kind === 'applying' ? { kind: 'unknown', baseRevision: phase.baseRevision } : phase;
    case 'applied':
      return phase.kind === 'applying' ? { kind: 'applied', revision: event.revision } : phase;
    case 'remounted':
      return phase.kind === 'applied' || phase.kind === 'unknown' ? { kind: 'idle' } : phase;
  }
}

/**
 * What the editor shows for a phase. `hidden`: the editor stays mounted but hidden (out of the tab order and the
 * accessibility tree), so its undo history survives. `stale`: the server draft is newer and the user has unsaved
 * edits, so the editor keeps its own state and says so. `remount`: the server draft has been read and nothing is
 * unsaved, so the editor is remounted on it. An unknown outcome with no revision movement (nothing was written)
 * leaves the editor visible and right.
 */
export type ImportEditorState = { hidden: boolean; stale: boolean; remount: boolean };

export function importEditorState(input: { phase: ApplyPhase; propsRevision: number; dirty: boolean }): ImportEditorState {
  const { phase, propsRevision, dirty } = input;
  if (phase.kind === 'idle') return { hidden: false, stale: false, remount: false };
  if (phase.kind === 'applying') return { hidden: true, stale: false, remount: false };
  // applied: wait for the read to reach the imported revision (hidden, whatever the edits: none can exist while it waits).
  // unknown: a revision above the base means a write happened; without one the editor stays visible and right.
  if (phase.kind === 'applied' && propsRevision < phase.revision) return { hidden: true, stale: false, remount: false };
  const caughtUp = phase.kind === 'applied' ? true : propsRevision > phase.baseRevision;
  if (!caughtUp) return { hidden: false, stale: false, remount: false };
  if (dirty) return { hidden: false, stale: true, remount: false };
  return { hidden: true, stale: false, remount: true };
}

/** Why the import control is refused: unsaved edits, an apply running, or an imported draft still loading. */
export type ImportBlockReason = 'dirty' | 'busy' | 'loading';

export function importBlockReason(input: { dirty: boolean; phase: ApplyPhase }): ImportBlockReason | null {
  if (input.dirty) return 'dirty';
  if (input.phase.kind === 'applying') return 'busy';
  if (input.phase.kind === 'applied') return 'loading';
  return null;
}

export function blockText(reason: ImportBlockReason): string {
  if (reason === 'dirty') return IMPORT_COPY.dirty;
  if (reason === 'busy') return IMPORT_COPY.busyApply;
  return IMPORT_COPY.loadingApply;
}

function failure(message: string, options: { signIn?: boolean; stale?: boolean; unknown?: boolean } = {}): ImportFailure {
  return {
    ok: false,
    message,
    signIn: options.signIn ?? false,
    stale: options.stale ?? false,
    unknown: options.unknown ?? false,
  };
}

/**
 * Maps a failed import request to fixed copy. A preview writes nothing, so a failure of any kind is "not previewed".
 * An apply is refused cleanly only for the codes below (each says nothing was written); any other failure (network,
 * 5xx, a reply without a clear refusal) is an unknown outcome. The studio client keeps the 409 reason and the status.
 */
export function importFailure(result: Extract<StudioClientResult<unknown>, { ok: false }>, mode: 'preview' | 'apply'): ImportFailure {
  const { code, status, reason } = result.error;
  if (code === 'UNAUTHORIZED') return failure(IMPORT_COPY.unauthorized, { signIn: true });
  if (code === 'CSRF_INVALID') return failure(IMPORT_COPY.csrf);
  if (code === 'FORBIDDEN') return failure(IMPORT_COPY.forbidden);
  if (code === 'NOT_FOUND') return failure(IMPORT_COPY.notFound);
  if (code === 'CONFLICT') {
    if (reason === 'project_archived') return failure(IMPORT_COPY.archived);
    if (reason === 'busy') return failure(IMPORT_COPY.busy);
    return failure(IMPORT_COPY.stale, { stale: true });
  }
  if (status === 413) return failure(IMPORT_COPY.tooLarge);
  if (status === 422 || code === 'VALIDATION_ERROR') return failure(IMPORT_COPY.invalid);
  if (mode === 'preview') return failure(IMPORT_COPY.previewFailed);
  return failure(IMPORT_COPY.unknown, { unknown: true });
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return null;
  return value as string[];
}

/** Reads a preview reply. Only a complete preview object is success; anything else is a failure with fixed copy. */
export function readPreviewReply(result: StudioClientResult<unknown>): ImportPreviewReading {
  if (!result.ok) return importFailure(result, 'preview');
  const data = result.data as Partial<Record<keyof ImportPreviewData, unknown>> | null;
  const accepted = stringList(data?.accepted);
  const ignored = stringList(data?.ignored);
  if (
    typeof data !== 'object' ||
    data === null ||
    typeof data.scope !== 'string' ||
    typeof data.revision !== 'number' ||
    typeof data.acceptedCount !== 'number' ||
    typeof data.ignoredCount !== 'number' ||
    accepted === null ||
    ignored === null
  ) {
    return failure(IMPORT_COPY.previewFailed);
  }
  return {
    ok: true,
    preview: {
      scope: data.scope,
      revision: data.revision,
      acceptedCount: data.acceptedCount,
      ignoredCount: data.ignoredCount,
      accepted,
      ignored,
    },
  };
}

/** Reads an apply reply. A reply without the revision and the changed flag is an unknown outcome, never a success. */
export function readApplyReply(result: StudioClientResult<unknown>): ImportApplyReading {
  if (!result.ok) return importFailure(result, 'apply');
  const data = result.data as Partial<Record<keyof ImportApplyData, unknown>> | null;
  if (
    typeof data !== 'object' ||
    data === null ||
    typeof data.scope !== 'string' ||
    typeof data.revision !== 'number' ||
    typeof data.changed !== 'boolean' ||
    typeof data.acceptedCount !== 'number' ||
    typeof data.ignoredCount !== 'number'
  ) {
    return failure(IMPORT_COPY.unknown, { unknown: true });
  }
  return {
    ok: true,
    result: {
      scope: data.scope,
      revision: data.revision,
      changed: data.changed,
      acceptedCount: data.acceptedCount,
      ignoredCount: data.ignoredCount,
    },
  };
}

/** The line shown after a successful apply (outside the dialog, so it is announced). */
export function appliedNotice(result: ImportApplyData): string {
  const names = `${result.acceptedCount} ${result.acceptedCount === 1 ? 'name' : 'names'}`;
  if (!result.changed) return `No changes: the draft already holds these ${names}. Revision r${result.revision}.`;
  return `Imported ${names} into the draft. Saved as r${result.revision}.`;
}

/** Ignored entries are listed as text, up to the server's cap; the count says how many were not listed. */
export function ignoredSummary(preview: ImportPreviewData): string {
  const more = preview.ignoredCount - preview.ignored.length;
  return more > 0 ? `and ${more} more not listed` : '';
}

/** The always-mounted status line in the dialog: the preview result, or the fact that one is running. */
export function previewStatus(input: { pending: boolean; preview: ImportPreview | null }): string {
  if (input.pending) return 'Previewing...';
  if (input.preview === null) return '';
  return `Preview: ${input.preview.acceptedCount} ${input.preview.acceptedCount === 1 ? 'name' : 'names'} accepted, ${input.preview.ignoredCount} ignored.`;
}

type DialogProps = {
  scope: string;
  scopeLabel: string;
  revision: number;
  orphans: readonly string[];
  invalid: readonly string[];
  /** True while the layer has unsaved editor edits. Apply is refused then, so those edits are never lost. */
  dirty: boolean;
  /** Why the trigger is refused (unsaved edits, an apply running, or an imported draft loading), or null. */
  blockReason: ImportBlockReason | null;
  /** An apply request is about to be sent. */
  onApplyStart: () => void;
  /** An apply was refused with a clear reason: nothing was written. */
  onApplyRefused: () => void;
  /** An apply's outcome is unknown: the page refreshes; the editor is shown again when the read moves or nothing changed. */
  onApplyUnknown: () => void;
  /** An apply succeeded with this revision: the page reads it before the editor is remounted on it. */
  onApplied: (revision: number) => void;
};

/**
 * Trigger, modal dialog and status line for the CSS import (S4 P18). The trigger is aria-disabled, not disabled, while
 * an import is refused, so it keeps focus and the reason is in text beside it. Failures stay in the dialog (alert) and,
 * once the dialog is closed, in the status line outside it. A stale success message is cleared by the next attempt.
 */
export function TokensImportDialog(props: DialogProps): ReactNode {
  const { scope, scopeLabel, revision, orphans, invalid, dirty, blockReason } = props;
  const titleId = useId();
  const hintId = useId();
  const textareaId = useId();
  const blockId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const wasOpen = useRef(false);
  const apiFetch = useApiFetch();
  const [open, setOpen] = useState(false);
  const [css, setCss] = useState('');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open) {
      wasOpen.current = true;
      if (!dialog.open) dialog.showModal();
      textareaRef.current?.focus();
      return;
    }
    if (dialog.open) dialog.close();
    if (wasOpen.current) {
      wasOpen.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  const stored = storedDropNotice(orphans, invalid);
  const tooLong = tooLongCss(css);
  const blocked = applyBlockedReason({ preview, css, dirty });
  const canApply = canApplyImport({ preview, css, dirty, busy: pending });
  const canPreview = !pending && !tooLong && css.trim() !== '';
  const previewRevision = preview?.revision ?? revision;

  async function runPreview(): Promise<void> {
    if (!canPreview) return;
    const sent = css;
    setPending(true);
    setProblem(null);
    setSignIn(false);
    setNotice('');
    let result: StudioClientResult<unknown>;
    try {
      result = (await apiFetch(importPath(scope), { method: 'POST', json: { css: sent } })) as StudioClientResult<unknown>;
    } catch {
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    setPending(false);
    const reading = readPreviewReply(result);
    if (!reading.ok) {
      setPreview(null);
      setProblem(reading.message);
      setSignIn(reading.signIn);
      return;
    }
    setPreview({ ...reading.preview, css: sent });
  }

  async function runApply(): Promise<void> {
    if (pending) return;
    if (!canApply || preview === null) {
      setProblem(blocked ?? IMPORT_COPY.changedText);
      return;
    }
    const sent = preview;
    setPending(true);
    setProblem(null);
    setSignIn(false);
    setNotice('');
    props.onApplyStart();
    let result: StudioClientResult<unknown>;
    try {
      result = (await apiFetch(importPath(scope), {
        method: 'POST',
        json: { css: sent.css, apply: { expectedRevision: sent.revision } },
      })) as StudioClientResult<unknown>;
    } catch {
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    setPending(false);
    const reading = readApplyReply(result);
    if (!reading.ok) {
      // A stale or unknown outcome drops the preview: the next import needs a fresh preview of the current draft.
      if (reading.stale || reading.unknown) setPreview(null);
      setProblem(reading.message);
      setSignIn(reading.signIn);
      if (reading.unknown) props.onApplyUnknown();
      else props.onApplyRefused();
      return;
    }
    setNotice(appliedNotice(reading.result));
    setPreview(null);
    setCss('');
    setProblem(null);
    setOpen(false);
    props.onApplied(reading.result.revision);
  }

  function openDialog(): void {
    if (blockReason !== null) return;
    setProblem(null);
    setSignIn(false);
    setOpen(true);
  }

  const statusOutside = !open && problem !== null ? problem : notice;

  return createElement(
    'section',
    { role: 'region', 'aria-label': `Import theme CSS into ${scopeLabel}`, style: { margin: '0 0 16px' } },
    createElement(
      'button',
      {
        type: 'button',
        ref: triggerRef,
        'aria-disabled': blockReason === null ? undefined : 'true',
        'aria-describedby': blockReason === null ? undefined : blockId,
        onClick: openDialog,
        style: buttonStyle(blockReason === null),
      },
      `Import CSS into ${scopeLabel}`,
    ),
    blockReason === null ? null : createElement('p', { id: blockId, style: TEXT_STYLE }, blockText(blockReason)),
    createElement('p', { role: 'status', 'aria-live': 'polite', style: TEXT_STYLE }, statusOutside),
    createElement(
      'dialog',
      {
        ref: dialogRef,
        'aria-labelledby': titleId,
        onClose: () => {
          if (closeDecision(pending) === 'reopen') {
            dialogRef.current?.showModal();
            return;
          }
          setOpen(false);
        },
        onCancel: (event: Event) => {
          // Best effort: a browser may still close the modal; onClose then reopens it while a request is pending.
          if (closeDecision(pending) === 'reopen') event.preventDefault();
        },
        style: { width: 'min(42rem, calc(100vw - 32px))', maxWidth: '100%' },
      },
      createElement('h2', { id: titleId, style: TEXT_STYLE }, `Import theme CSS into ${scopeLabel}`),
      createElement(
        'p',
        null,
        `Preview reads the pasted CSS and writes nothing. Apply saves the accepted names as a new draft revision after r${previewRevision}. Only tokens with a name in this package are accepted.`,
      ),
      stored === null ? null : createElement('p', { role: 'note', style: TEXT_STYLE }, stored),
      createElement('label', { htmlFor: textareaId, style: { display: 'block', margin: '0 0 4px' } }, 'Theme CSS to import'),
      createElement('textarea', {
        id: textareaId,
        ref: textareaRef,
        value: css,
        rows: 10,
        spellCheck: false,
        autoComplete: 'off',
        disabled: pending,
        'aria-describedby': hintId,
        'aria-invalid': tooLong ? 'true' : undefined,
        onChange: (event: { target: { value: string } }) => setCss(event.target.value),
        style: TEXTAREA_STYLE,
      }),
      createElement(
        'p',
        { id: hintId, style: { margin: '4px 0 8px', overflowWrap: 'anywhere' } },
        tooLong
          ? IMPORT_COPY.tooLong
          : css.trim() === ''
            ? IMPORT_COPY.empty
            : `${css.length} of ${IMPORT_CSS_LIMIT} characters.`,
      ),
      createElement('p', { role: 'status', 'aria-live': 'polite', style: TEXT_STYLE }, previewStatus({ pending, preview })),
      preview === null
        ? null
        : createElement(
            'div',
            { role: 'region', 'aria-label': 'Preview of this paste' },
            preview.accepted.length === 0
              ? null
              : createElement(
                  'ul',
                  { style: LIST_STYLE, 'aria-label': 'Accepted names' },
                  ...preview.accepted.map((name) => createElement('li', { key: `a|${name}`, style: TEXT_STYLE }, name)),
                ),
            preview.ignored.length === 0
              ? null
              : createElement(
                  'div',
                  null,
                  createElement(
                    'p',
                    null,
                    `Ignored entries are pasted text, shown as plain text and never stored. ${ignoredSummary(preview)}`.trim(),
                  ),
                  createElement(
                    'ul',
                    { style: LIST_STYLE, 'aria-label': 'Ignored entries' },
                    ...preview.ignored.map((entry, index) => createElement('li', { key: `i|${index}`, style: TEXT_STYLE }, entry)),
                  ),
                ),
            css === preview.css ? null : createElement('p', null, IMPORT_COPY.changedText),
          ),
      blocked === null || preview === null || css !== preview.css ? null : createElement('p', { style: TEXT_STYLE }, blocked),
      problem === null ? null : createElement('p', { role: 'alert', style: TEXT_STYLE }, problem),
      signIn
        ? createElement(
            'p',
            null,
            createElement(
              'a',
              { href: '/login', target: '_blank', rel: 'noopener', style: SIGN_IN_STYLE },
              'Sign in again (opens in a new tab)',
            ),
          )
        : null,
      createElement(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
        createElement(
          'button',
          {
            type: 'button',
            'aria-disabled': canPreview ? undefined : 'true',
            onClick: () => void runPreview(),
            style: buttonStyle(canPreview),
          },
          pending ? 'Working...' : 'Preview',
        ),
        createElement(
          'button',
          {
            type: 'button',
            'aria-disabled': canApply ? undefined : 'true',
            onClick: () => void runApply(),
            style: buttonStyle(canApply),
          },
          preview === null ? 'Apply import' : `Apply ${preview.acceptedCount} ${preview.acceptedCount === 1 ? 'name' : 'names'}`,
        ),
        createElement(
          'button',
          {
            type: 'button',
            disabled: pending,
            onClick: () => setOpen(false),
            style: buttonStyle(!pending),
          },
          'Close',
        ),
      ),
    ),
  );
}
