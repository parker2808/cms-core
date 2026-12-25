'use client';

/**
 * Publish control and confirm dialog for the review screen (S5 U2, WF-8.1 Publish and Modal Confirm). A trigger
 * "Publish rN" opens a native modal <dialog>: the owner edits the notes (suggested from the diff), reads the live
 * channels that will move, and confirms. The request is POST /api/studio/releases with the checksum the review read
 * and an Idempotency-Key made when the dialog opens (review-actions.ts keyFor). The state and the replies are pure
 * (review-actions.ts); this file wires them to the session and the DOM. No next/*: the route wrapper passes onChanged.
 */

import { createElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useApiFetch } from './csrf-provider.ts';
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
  startingNotes,
  type UnknownPublish,
  unknownPublishProblem,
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
}: {
  actions: ReviewActionsView;
  channels: readonly string[];
  onChanged: () => void;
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
  // The key and the in-flight guard live in refs: a second click before a render must not send a second request.
  const keyRef = useRef<KeyState | null>(null);
  const inFlight = useRef(false);
  // The notes of an attempt whose outcome is unknown. It survives close and reopen, so the retry is the same request.
  const pendingRef = useRef<UnknownPublish>(null);
  const apiFetch = useApiFetch();
  const [phase, setPhase] = useState<DialogPhase<number>>({ kind: 'closed' });
  const [notes, setNotes] = useState(actions.suggestedNotes);
  const [notice, setNotice] = useState('');

  const label = `Publish r${actions.nextSeq}`;
  const disabled = actions.disabledReason !== null;
  const tooLong = notesProblem(notes);
  const sending = phase.kind === 'sending';
  const problem = phase.kind === 'open' ? phase.problem : null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (phase.kind === 'open') {
      wasOpen.current = true;
      if (!dialog.open) dialog.showModal();
      if (problem === null) notesRef.current?.focus();
      else if (problem.stale) reloadRef.current?.focus();
      else confirmRef.current?.focus();
      return;
    }
    if (phase.kind === 'sending') return;
    if (dialog.open) dialog.close();
    if (wasOpen.current) {
      wasOpen.current = false;
      triggerRef.current?.focus();
    }
  }, [phase.kind, problem]);

  function openDialog(): void {
    if (disabled) return;
    // After an unknown outcome the dialog starts with the notes that were sent, and shows that outcome again. Otherwise
    // it starts from the current suggestion, so a later review does not keep an earlier one's text.
    const pending = pendingRef.current;
    const starting = startingNotes(pending, actions.suggestedNotes);
    setNotes(starting);
    // The held key stays for the same body; a changed body gets a new key (keyFor).
    keyRef.current = keyFor(keyRef.current, bodyFingerprint(publishBody({ draftSetChecksum: actions.draftSetChecksum, notes: starting })), makeKey);
    setNotice('');
    setPhase((prev) => (pending === null ? dialogAfter(prev, { type: 'open' }) : { kind: 'open', problem: unknownPublishProblem() }));
  }

  async function confirm(): Promise<void> {
    if (inFlight.current || tooLong !== null) return;
    const body = publishBody({ draftSetChecksum: actions.draftSetChecksum, notes });
    const state = keyFor(keyRef.current, bodyFingerprint(body), makeKey);
    keyRef.current = state;
    inFlight.current = true;
    setPhase((prev) => dialogAfter(prev, { type: 'send' }));
    let result: StudioClientResult<unknown>;
    try {
      result = (await apiFetch(PUBLISH_PATH, {
        method: 'POST',
        json: body,
        headers: { 'Idempotency-Key': state.key },
      })) as StudioClientResult<unknown>;
    } catch {
      // A thrown request (network failure) is an unknown outcome, never a refusal.
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    inFlight.current = false;
    const reply = readPublishReply(result, { priorUnknown: pendingRef.current !== null });
    if (reply.ok) {
      keyRef.current = null;
      pendingRef.current = null;
      setNotice(publishedNotice(reply.seq));
      setPhase((prev) => dialogAfter(prev, { type: 'done', value: reply.seq }));
      onChanged();
      return;
    }
    if (reply.problem.unknown) {
      // Keep the notes and the key: a retry sends this same request, and reopening shows the outcome again.
      pendingRef.current = { notes };
      setNotice(reply.problem.message);
    } else if (reply.newKey) {
      keyRef.current = null;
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
    createElement('p', { role: 'status', 'aria-live': 'polite', style: TEXT_STYLE }, sending ? 'Publishing...' : notice),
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
        value: notes,
        rows: 3,
        disabled: sending,
        'aria-describedby': hintId,
        'aria-invalid': tooLong === null ? undefined : 'true',
        onChange: (event: { target: { value: string } }) => {
          setNotes(event.target.value);
          setPhase((prev) => dialogAfter(prev, { type: 'edit' }));
        },
        style: TEXTAREA_STYLE,
      }),
      createElement(
        'p',
        { id: hintId, style: TEXT_STYLE },
        tooLong ?? `${Array.from(notes).length} of ${PUBLISH_NOTES_MAX_CHARS} characters. The notes are suggested from the diff; edit them as you like.`,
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
        // After a stale refusal the same body would be refused again: the owner reloads the review instead.
        problem?.stale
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
          : createElement(
              'button',
              {
                type: 'button',
                ref: confirmRef,
                disabled: !publishConfirmEnabled({ sending, problem, notesTooLong: tooLong !== null }),
                onClick: () => void confirm(),
                style: { ...TARGET_STYLE, padding: '0 16px', maxWidth: '100%', overflowWrap: 'anywhere' },
              },
              sending ? 'Publishing...' : label,
            ),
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
