'use client';

/**
 * Publish control and confirm dialog for the review screen (S5 U2, WF-8.1 Publish and Modal Confirm). A trigger
 * "Publish rN" opens a native modal <dialog>: the owner edits the notes (suggested from the diff), reads the live
 * channels that will move, and confirms. The request is POST /api/studio/releases with the checksum the review read and
 * an Idempotency-Key made when the dialog opens. After an unknown outcome the dialog keeps one pending record (its key,
 * notes and checksum): the notes are read-only and the only send is that same request again. Every change of that memory
 * goes through memoryAfter (publish-memory.ts), a reducer this component runs on useReducer. Replies and the dialog state
 * are pure (review-actions.ts). No next/*: the route wrapper passes onChanged.
 */

import { createElement, type ReactNode, useEffect, useId, useReducer, useRef, useState } from 'react';

import { useApiFetch } from './csrf-provider.ts';
import {
  dialogProblemFor,
  EMPTY_PUBLISH_MEMORY,
  memoryAfter,
  notesLocked,
  planSend,
  publishDialogActionsFor,
  SAME_REQUEST_LABEL,
  shownNotes,
  statusText,
} from './publish-memory.ts';
import {
  bodyFingerprint,
  closeDecision,
  dialogAfter,
  type DialogPhase,
  keyFor,
  type KeyState,
  notesProblem,
  PUBLISH_NOTES_MAX_CHARS,
  PUBLISH_PATH,
  publishBody,
  publishConfirmEnabled,
  publishedNotice,
  readPublishReply,
} from './review-actions.ts';
import type { ReviewActionsView } from './review-view.ts';
import type { StudioClientResult } from './studio-csrf.ts';

const TARGET_STYLE = { minHeight: '44px', minWidth: '44px' } as const;
const TEXT_STYLE = { overflowWrap: 'anywhere' } as const;
const SIGN_IN_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;
const TEXTAREA_STYLE = { width: '100%', maxWidth: '100%', minHeight: '6rem', boxSizing: 'border-box', overflowWrap: 'anywhere' } as const;
const LIST_STYLE = { margin: '0 0 8px', paddingLeft: '1.25rem', overflowWrap: 'anywhere' } as const;

/** A fresh key: crypto.randomUUID is a lowercase UUID, which the server requires. */
function makeKey(): string {
  return globalThis.crypto.randomUUID();
}

/** The channels line in the dialog: which live channels move, or that none does. Channel names are text only. */
export function channelsSentence(channels: readonly string[], seq: number): string {
  return channels.length === 0
    ? 'No live channel is on the latest pointer, so no channel moves.'
    : `It moves these live channels to r${seq}:`;
}

export function PublishControl({
  actions,
  channels,
  onChanged,
  onPublished,
}: {
  actions: ReviewActionsView;
  channels: readonly string[];
  onChanged: () => void;
  /** Runs only when a publish succeeds, before the page refreshes (the review drops its earlier notices). */
  onPublished?: () => void;
}): ReactNode {
  const titleId = useId();
  const detailId = useId();
  const notesId = useId();
  const hintId = useId();
  const reasonId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const reloadRef = useRef<HTMLButtonElement | null>(null);
  const notesRef = useRef<HTMLTextAreaElement | null>(null);
  const wasOpen = useRef(false);
  // The held key for the owner's own body, and the in-flight guard: a second click must not send a second request.
  const keyRef = useRef<KeyState | null>(null);
  const inFlight = useRef(false);
  const apiFetch = useApiFetch();
  const [memory, dispatch] = useReducer(memoryAfter, EMPTY_PUBLISH_MEMORY);
  const [phase, setPhase] = useState<DialogPhase<number>>({ kind: 'closed' });
  const [notes, setNotes] = useState(actions.suggestedNotes);
  const [notice, setNotice] = useState('');

  const locked = notesLocked(memory);
  const shown = shownNotes(memory, notes);
  const label = `Publish r${actions.nextSeq}`;
  const disabled = actions.disabledReason !== null;
  const tooLong = locked ? null : notesProblem(notes);
  const sending = phase.kind === 'sending';
  // A problem a send produced, else the one the memory implies (the record, or a dropped record).
  const problem = phase.kind === 'open' ? (phase.problem ?? dialogProblemFor(memory)) : null;
  // A stable key for the problem: the focus effect must not re-run on every render, which a fresh object would cause.
  const problemKey = problem === null ? '' : `${problem.message}|${problem.stale ? 'stale' : ''}`;
  // A stale refusal with no record offers a reload only; a refused retry of a record offers the reload and the same request.
  const actionsOffered = publishDialogActionsFor({ problem, memory });
  const reloadOffered = actionsOffered.reload;

  // The review's checksum: a change drops the record (memoryAfter), so a later send can never repeat an old body.
  useEffect(() => {
    dispatch({ type: 'review', draftSetChecksum: actions.draftSetChecksum });
  }, [actions.draftSetChecksum]);

  // A dropped record leaves the owner's notes free again, starting from the current suggestion.
  useEffect(() => {
    if (memory.dropped) setNotes(actions.suggestedNotes);
  }, [memory.dropped]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (phase.kind === 'open') {
      wasOpen.current = true;
      if (!dialog.open) dialog.showModal();
      if (problem === null && !locked) notesRef.current?.focus();
      else if (reloadOffered) reloadRef.current?.focus();
      else confirmRef.current?.focus();
      return;
    }
    if (phase.kind === 'sending') return;
    if (dialog.open) dialog.close();
    if (wasOpen.current) {
      wasOpen.current = false;
      triggerRef.current?.focus();
    }
  }, [phase.kind, problemKey, locked]);

  function openDialog(): void {
    if (disabled) return;
    if (!locked) {
      // A new opening starts from the suggestion. The key for that body is made now, when the dialog opens; the same
      // body keeps its key (keyFor), and a changed body gets a new one at send time.
      setNotes(actions.suggestedNotes);
      keyRef.current = keyFor(
        keyRef.current,
        bodyFingerprint(publishBody({ draftSetChecksum: actions.draftSetChecksum, notes: actions.suggestedNotes })),
        makeKey,
      );
    }
    setNotice('');
    setPhase((prev) => dialogAfter(prev, { type: 'open' }));
  }

  async function confirm(): Promise<void> {
    if (inFlight.current || tooLong !== null) return;
    const plan = planSend({
      memory,
      draftSetChecksum: actions.draftSetChecksum,
      notes,
      held: keyRef.current,
      make: makeKey,
    });
    keyRef.current = plan.keyState;
    inFlight.current = true;
    setPhase((prev) => dialogAfter(prev, { type: 'send' }));
    let result: StudioClientResult<unknown>;
    try {
      result = (await apiFetch(PUBLISH_PATH, {
        method: 'POST',
        json: plan.body,
        headers: { 'Idempotency-Key': plan.keyState.key },
      })) as StudioClientResult<unknown>;
    } catch {
      // A thrown request (network failure) is an unknown outcome, never a refusal.
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    inFlight.current = false;
    const reply = readPublishReply(result, { priorUnknown: memory.pending !== null });
    if (reply.ok) {
      keyRef.current = null;
      dispatch({ type: 'success' });
      setNotice(publishedNotice(reply.seq));
      setPhase((prev) => dialogAfter(prev, { type: 'done', value: reply.seq }));
      onPublished?.();
      onChanged();
      return;
    }
    if (reply.problem.unknown) {
      // The record keeps what was sent: a retry is that same request, and reopening shows the outcome again.
      dispatch({ type: 'unknown', sent: plan.sent });
    } else {
      dispatch({ type: 'refused' });
      if (reply.newKey && memory.pending === null) keyRef.current = null;
    }
    setPhase((prev) => dialogAfter(prev, { type: 'failed', problem: reply.problem }));
  }

  return createElement(
    'div',
    null,
    createElement(
      'button',
      {
        type: 'button',
        ref: triggerRef,
        'aria-disabled': disabled ? 'true' : undefined,
        'aria-describedby': disabled ? reasonId : undefined,
        onClick: openDialog,
        style: { ...TARGET_STYLE, padding: '0 16px', maxWidth: '100%', overflowWrap: 'anywhere', opacity: disabled ? '0.6' : '1' },
      },
      label,
    ),
    disabled ? createElement('p', { id: reasonId, style: TEXT_STYLE }, actions.disabledReason) : null,
    createElement(
      'p',
      { role: 'status', 'aria-live': 'polite', style: TEXT_STYLE },
      sending ? 'Publishing...' : statusText(memory, notice),
    ),
    createElement(
      'dialog',
      {
        ref: dialogRef,
        'aria-labelledby': titleId,
        'aria-describedby': detailId,
        onClose: () => {
          if (closeDecision(inFlight.current) === 'reopen') {
            dialogRef.current?.showModal();
            return;
          }
          setPhase((prev) => dialogAfter(prev, { type: 'close' }));
        },
        onCancel: (event: Event) => {
          // Best effort: a browser may still close a modal on a repeated Escape; onClose then reopens it while sending.
          if (closeDecision(inFlight.current) === 'reopen') event.preventDefault();
        },
        style: { width: 'min(42rem, calc(100vw - 32px))', maxWidth: '100%' },
      },
      createElement('h2', { id: titleId, style: TEXT_STYLE }, `Publish r${actions.nextSeq}?`),
      createElement(
        'p',
        { id: detailId },
        `Creates immutable release r${actions.nextSeq} from every changed draft, all at once. The release cannot be edited afterwards.`,
      ),
      createElement('p', { style: TEXT_STYLE }, channelsSentence(channels, actions.nextSeq)),
      channels.length === 0
        ? null
        : createElement(
            'ul',
            { style: LIST_STYLE, 'aria-label': 'Live channels that move' },
            ...channels.map((name) => createElement('li', { key: name, style: TEXT_STYLE }, name)),
          ),
      createElement('label', { htmlFor: notesId, style: { display: 'block', margin: '0 0 4px' } }, 'Release notes (optional)'),
      createElement('textarea', {
        id: notesId,
        ref: notesRef,
        value: shown,
        rows: 3,
        readOnly: locked,
        disabled: sending,
        'aria-describedby': hintId,
        'aria-invalid': tooLong === null ? undefined : 'true',
        onChange: (event: { target: { value: string } }) => {
          if (locked) return;
          setNotes(event.target.value);
          setPhase((prev) => dialogAfter(prev, { type: 'edit' }));
        },
        style: TEXTAREA_STYLE,
      }),
      createElement(
        'p',
        { id: hintId, style: TEXT_STYLE },
        locked
          ? 'These are the notes of the attempt whose outcome is not known. They cannot change until that is settled.'
          : tooLong ?? `${Array.from(notes).length} of ${PUBLISH_NOTES_MAX_CHARS} characters. The notes are suggested from the diff; edit them as you like.`,
      ),
      createElement('p', { role: 'status', 'aria-live': 'polite', style: TEXT_STYLE }, sending ? 'Publishing...' : ''),
      problem === null ? null : createElement('p', { role: 'alert', style: TEXT_STYLE }, problem.message),
      problem?.signIn
        ? createElement(
            'p',
            null,
            createElement('a', { href: '/login', target: '_blank', rel: 'noopener', style: SIGN_IN_STYLE }, 'Sign in again (opens in a new tab)'),
          )
        : null,
      createElement(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
        reloadOffered
          ? createElement(
              'button',
              {
                type: 'button',
                ref: reloadRef,
                onClick: () => {
                  dialogRef.current?.close();
                  onChanged();
                },
                style: { ...TARGET_STYLE, padding: '0 16px', maxWidth: '100%', overflowWrap: 'anywhere' },
              },
              'Reload the review',
            )
          : null,
        actionsOffered.send
          ? createElement(
              'button',
              {
                type: 'button',
                ref: confirmRef,
                disabled: locked
                  ? sending
                  : !publishConfirmEnabled({ sending, problem, notesTooLong: tooLong !== null }),
                onClick: () => void confirm(),
                style: { ...TARGET_STYLE, padding: '0 16px', maxWidth: '100%', overflowWrap: 'anywhere' },
              },
              sending ? 'Publishing...' : locked ? SAME_REQUEST_LABEL : label,
            )
          : null,
        createElement(
          'button',
          {
            type: 'button',
            disabled: sending,
            onClick: () => dialogRef.current?.close(),
            style: { ...TARGET_STYLE, padding: '0 16px', maxWidth: '100%' },
          },
          'Cancel',
        ),
      ),
    ),
  );
}
