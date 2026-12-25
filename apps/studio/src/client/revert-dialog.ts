'use client';

/**
 * Revert control for one changed row of the review screen (S5 U2, WF-8.1 Changes). A "Revert" button opens a native
 * modal <dialog> that says what revert does: the draft takes the latest release's values, or is emptied when the item
 * is not in that release. Confirm sends POST <draft revert route> with the revision the review read. Revert writes only
 * the draft; nothing is published. The replies and the state are pure (review-actions.ts). No next/*.
 */

import { createElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useApiFetch } from './csrf-provider.ts';
import {
  CHANGES_HEADING_ID,
  closeDecision,
  dialogAfter,
  type DialogPhase,
  readRevertReply,
  revertConfirmEnabled,
  revertedNotice,
  type RevertOutcome,
  revertPath,
  type RevertResult,
} from './review-actions.ts';
import type { ReviewRevertView } from './review-view.ts';
import type { StudioClientResult } from './studio-csrf.ts';

const TARGET_STYLE = { minHeight: '44px', minWidth: '44px' } as const;
const TEXT_STYLE = { overflowWrap: 'anywhere' } as const;
const SIGN_IN_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;

/**
 * Focus goes back to the trigger when it is still on the page. When the row has left the table (a refresh removed it),
 * focus goes to the Changes heading, which stays put.
 */
function returnFocus(trigger: HTMLButtonElement | null): void {
  if (trigger?.isConnected === true) trigger.focus();
  else document.getElementById(CHANGES_HEADING_ID)?.focus();
}

export function RevertControl({
  item,
  scope,
  revert,
  onChanged,
  onOutcome,
}: {
  item: string;
  scope: string;
  revert: ReviewRevertView;
  onChanged: () => void;
  /** The outcome is held by the review screen, above the table, so it survives this row leaving the table. */
  onOutcome: (outcome: RevertOutcome) => void;
}): ReactNode {
  const titleId = useId();
  const detailId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const reloadRef = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);
  const inFlight = useRef(false);
  const apiFetch = useApiFetch();
  const [phase, setPhase] = useState<DialogPhase<RevertResult>>({ kind: 'closed' });

  const sending = phase.kind === 'sending';
  const problem = phase.kind === 'open' ? phase.problem : null;
  const name = `${item} in ${scope}`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (phase.kind === 'open') {
      wasOpen.current = true;
      if (!dialog.open) dialog.showModal();
      if (problem?.stale === true) reloadRef.current?.focus();
      else confirmRef.current?.focus();
      return;
    }
    if (phase.kind === 'sending') return;
    if (dialog.open) dialog.close();
    if (wasOpen.current) {
      wasOpen.current = false;
      // After a saved revert the review screen moves focus itself (its outcome is held there), so this does not return it.
      if (phase.kind !== 'done') returnFocus(triggerRef.current);
    }
  }, [phase.kind]);

  async function confirm(): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setPhase((prev) => dialogAfter(prev, { type: 'send' }));
    let result: StudioClientResult<unknown>;
    try {
      result = (await apiFetch(revertPath(revert.scopeKey), {
        method: 'POST',
        json: { expectedRevision: revert.expectedRevision },
      })) as StudioClientResult<unknown>;
    } catch {
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    inFlight.current = false;
    const reply = readRevertReply(result);
    if (reply.ok) {
      onOutcome({ text: revertedNotice({ item, scope, result: reply.value }), alert: false });
      setPhase((prev) => dialogAfter(prev, { type: 'done', value: reply.value }));
      onChanged();
      return;
    }
    // An unknown outcome is held on the screen and the review reloads, so the owner sees the saved draft. The dialog
    // keeps the alert and offers no second send (revertConfirmEnabled), because a revert has no key to retry with.
    if (reply.problem.unknown) onOutcome({ text: reply.problem.message, alert: true });
    setPhase((prev) => dialogAfter(prev, { type: 'failed', problem: reply.problem }));
    if (reply.problem.unknown) onChanged();
  }

  return createElement(
    'div',
    null,
    createElement(
      'button',
      {
        type: 'button',
        ref: triggerRef,
        'aria-label': `Revert ${name}`,
        onClick: () => setPhase((prev) => dialogAfter(prev, { type: 'open' })),
        style: { ...TARGET_STYLE, padding: '0 12px', maxWidth: '100%', overflowWrap: 'anywhere' },
      },
      'Revert',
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
          if (closeDecision(inFlight.current) === 'reopen') event.preventDefault();
        },
        style: { width: 'min(42rem, calc(100vw - 32px))', maxWidth: '100%' },
      },
      createElement('h2', { id: titleId, style: TEXT_STYLE }, `Revert ${name}?`),
      createElement('p', { id: detailId, style: TEXT_STYLE }, revert.effect),
      createElement(
        'p',
        { style: TEXT_STYLE },
        'Revert changes only the draft. Publish is a separate step, after this review.',
      ),
      createElement('p', { role: 'status', 'aria-live': 'polite', style: TEXT_STYLE }, sending ? 'Reverting...' : ''),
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
        // After a stale refusal the same revision would be refused again: the owner reloads the review instead.
        problem?.stale
          ? createElement(
              'button',
              {
                type: 'button',
                ref: reloadRef,
                onClick: () => {
                  // The stale message is held on the screen, so it stays when the refresh removes this row.
                  if (problem !== null) onOutcome({ text: problem.message, alert: true });
                  dialogRef.current?.close();
                  onChanged();
                },
                style: { ...TARGET_STYLE, padding: '0 16px', maxWidth: '100%' },
              },
              'Reload the review',
            )
          : createElement(
              'button',
              {
                type: 'button',
                ref: confirmRef,
                disabled: !revertConfirmEnabled({ sending, problem }),
                onClick: () => void confirm(),
                style: { ...TARGET_STYLE, padding: '0 16px', maxWidth: '100%' },
              },
              sending ? 'Reverting...' : 'Revert draft',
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
