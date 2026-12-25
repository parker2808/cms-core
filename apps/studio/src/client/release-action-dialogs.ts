'use client';

/**
 * The owner's rollback and restore controls on the release detail (S5 U4, WF-8.2). Each action opens a native modal
 * <dialog> that names exactly what will change, then sends one request with the value the page read (a channel
 * revision, or the draft-set checksum). The outcome is held by OwnerReleaseActions, above the controls, so it survives
 * the refresh that follows a save. Focus always lands on a control that is still in the page: the trigger when it is
 * there, otherwise the section heading. Pure rules are in release-actions.ts and review-actions.ts; no next/*.
 */

import { createElement, type ReactNode, type RefObject, useEffect, useId, useReducer, useRef, useState } from 'react';

import { useApiFetch } from './csrf-provider.ts';
import {
  type ActedControl,
  actionConfirmEnabled,
  actionNeedsReload,
  focusAfterChange,
  OWNER_ACTIONS_INITIAL,
  ownerActionAfter,
  type OwnerActionsView,
  parseRollbackValue,
  readRestoreReply,
  readRollbackReply,
  restoreBody,
  restoreDoneText,
  type RestoreDoneValue,
  restorePath,
  type RestoreView,
  rollbackBody,
  rollbackDoneText,
  rollbackPath,
  type RollbackView,
} from './release-actions.ts';
import { closeDecision, dialogAfter, type DialogPhase } from './review-actions.ts';
import type { StudioClientResult } from './studio-csrf.ts';

const TARGET_STYLE = { minHeight: '44px', minWidth: '44px' } as const;
const TEXT_STYLE = { overflowWrap: 'anywhere' } as const;
const SIGN_IN_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;
const BUTTON_STYLE = { ...TARGET_STYLE, padding: '0 16px', maxWidth: '100%', overflowWrap: 'anywhere' } as const;
const LIST_STYLE = { margin: '0 0 8px', paddingLeft: '1.25rem', overflowWrap: 'anywhere' } as const;
const CONTROL_STYLE = { minHeight: '44px', minWidth: '44px', maxWidth: '100%', padding: '0 8px' } as const;

/** The section heading's id: the stable focus target when a trigger has left the page. */
export const RELEASE_ACTIONS_HEADING_ID = 'release-actions-heading';

type Outcome = 'done' | 'unknown' | 'refused';

/** Where focus goes after an action: the trigger when it is still connected, else the section heading. */
function focusTrigger(trigger: HTMLButtonElement | null): void {
  if (trigger?.isConnected === true) trigger.focus();
  else document.getElementById(RELEASE_ACTIONS_HEADING_ID)?.focus();
}

/** Shared dialog wiring: the phase, the in-flight guard, Escape while pending, and focus on close. */
function useActionDialog(trigger: RefObject<HTMLButtonElement | null>, firstControl: () => HTMLElement | null) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const wasOpen = useRef(false);
  const inFlight = useRef(false);
  const [phase, setPhase] = useState<DialogPhase<unknown>>({ kind: 'closed' });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (phase.kind === 'open') {
      wasOpen.current = true;
      if (!dialog.open) dialog.showModal();
      firstControl()?.focus();
      return;
    }
    if (phase.kind === 'sending') return;
    if (dialog.open) dialog.close();
    if (wasOpen.current) {
      wasOpen.current = false;
      // A done action moves focus from the section (its refresh may remove the trigger), so the dialog does not.
      if (phase.kind !== 'done') focusTrigger(trigger.current);
    }
    // firstControl and trigger are stable per mount; only the phase drives the dialog.
  }, [phase.kind]);

  const closeProps = {
    onClose: () => {
      if (closeDecision(inFlight.current) === 'reopen') {
        dialogRef.current?.showModal();
        return;
      }
      setPhase((prev) => dialogAfter(prev, { type: 'close' }));
    },
    onCancel: (event: Event) => {
      // Best effort: a repeated Escape can still close a modal; onClose then reopens it while a request is pending.
      if (closeDecision(inFlight.current) === 'reopen') event.preventDefault();
    },
  };

  return { dialogRef, inFlight, phase, setPhase, closeProps };
}

// ---- Rollback --------------------------------------------------------------------------------------------------------

function RollbackDialog({
  view,
  releaseId,
  priorUnknown,
  triggerRef,
  onOutcome,
  onChanged,
  onReload,
}: {
  view: RollbackView;
  releaseId: string;
  priorUnknown: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onOutcome: (kind: Outcome, text: string) => void;
  onChanged: () => void;
  onReload: () => void;
}): ReactNode {
  const titleId = useId();
  const detailId = useId();
  const selectId = useId();
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const reloadRef = useRef<HTMLButtonElement | null>(null);
  const apiFetch = useApiFetch();
  const [choice, setChoice] = useState('');
  const dialog = useActionDialog(triggerRef, () => selectRef.current ?? reloadRef.current ?? confirmRef.current);
  const { dialogRef, inFlight, phase, setPhase, closeProps } = dialog;

  const option = view.options.find((candidate) => candidate.value === choice) ?? null;
  const sending = phase.kind === 'sending';
  const problem = phase.kind === 'open' ? phase.problem : null;
  const needsReload = actionNeedsReload({ problem, priorUnknown });

  async function confirm(): Promise<void> {
    const parsed = option === null ? null : parseRollbackValue(option.value);
    if (inFlight.current || option === null || parsed === null) return;
    inFlight.current = true;
    setPhase((prev) => dialogAfter(prev, { type: 'send' }));
    let result: StudioClientResult<unknown>;
    try {
      result = (await apiFetch(rollbackPath(parsed.projectKey, parsed.channelName), {
        method: 'POST',
        json: rollbackBody({ toReleaseId: releaseId, expectedRevision: option.revision }),
      })) as StudioClientResult<unknown>;
    } catch {
      // A thrown request (network failure) is an unknown outcome, never a refusal.
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    inFlight.current = false;
    const reply = readRollbackReply(result, { priorUnknown });
    if (reply.ok) {
      onOutcome('done', rollbackDoneText({ label: option.label, targetLabel: view.targetLabel, changed: reply.value.changed }));
      setPhase((prev) => dialogAfter(prev, { type: 'done', value: reply.value.revision }));
      onChanged();
      return;
    }
    onOutcome(reply.problem.unknown ? 'unknown' : 'refused', reply.problem.message);
    setPhase((prev) => dialogAfter(prev, { type: 'failed', problem: reply.problem }));
  }

  return createElement(
    'div',
    null,
    view.options.length === 0
      ? null
      : createElement(
          'button',
          {
            type: 'button',
            ref: triggerRef,
            onClick: () => {
              setChoice('');
              setPhase((prev) => dialogAfter(prev, { type: 'open' }));
            },
            style: BUTTON_STYLE,
          },
          `Move a channel to ${view.targetLabel}`,
        ),
    createElement(
      'dialog',
      { ref: dialogRef, 'aria-labelledby': titleId, 'aria-describedby': detailId, ...closeProps, style: { width: 'min(42rem, calc(100vw - 32px))', maxWidth: '100%' } },
      createElement('h2', { id: titleId, style: TEXT_STYLE }, `Move a channel to ${view.targetLabel}?`),
      createElement(
        'p',
        { id: detailId, style: TEXT_STYLE },
        'Moving a channel changes which release it points at. The release itself does not change, and nothing is published.',
      ),
      createElement(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '4px', margin: '0 0 12px' } },
        createElement('label', { htmlFor: selectId }, 'Channel'),
        createElement(
          'select',
          {
            id: selectId,
            ref: selectRef,
            value: choice,
            required: true,
            disabled: sending || priorUnknown,
            onChange: (event: { target: { value: string } }) => {
              setChoice(event.target.value);
              setPhase((prev) => dialogAfter(prev, { type: 'edit' }));
            },
            style: CONTROL_STYLE,
          },
          createElement('option', { value: '' }, 'Choose a channel'),
          ...view.options.map((candidate) =>
            createElement('option', { key: candidate.value, value: candidate.value }, candidate.label),
          ),
        ),
      ),
      createElement(
        'p',
        { role: 'status', 'aria-live': 'polite', style: TEXT_STYLE },
        sending ? 'Moving...' : option === null ? 'Choose a channel to see what changes.' : option.summary,
      ),
      problem === null ? null : createElement('p', { role: 'alert', style: TEXT_STYLE }, problem.message),
      priorUnknown && problem === null
        ? createElement('p', { role: 'alert', style: TEXT_STYLE }, 'An earlier attempt has an unknown outcome. Reload this page before you act again.')
        : null,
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
        needsReload
          ? createElement(
              'button',
              {
                type: 'button',
                ref: reloadRef,
                onClick: () => {
                  dialogRef.current?.close();
                  onReload();
                },
                style: BUTTON_STYLE,
              },
              'Reload this page',
            )
          : createElement(
              'button',
              {
                type: 'button',
                ref: confirmRef,
                disabled: !actionConfirmEnabled({ sending, problem, priorUnknown, hasChoice: option !== null }),
                onClick: () => void confirm(),
                style: BUTTON_STYLE,
              },
              sending ? 'Moving...' : `Move to ${view.targetLabel}`,
            ),
        createElement(
          'button',
          {
            type: 'button',
            disabled: sending,
            onClick: () => dialogRef.current?.close(),
            style: BUTTON_STYLE,
          },
          'Cancel',
        ),
      ),
    ),
  );
}

// ---- Restore ---------------------------------------------------------------------------------------------------------

function RestoreDialog({
  view,
  releaseId,
  priorUnknown,
  triggerRef,
  onOutcome,
  onChanged,
  onReload,
}: {
  view: RestoreView;
  releaseId: string;
  priorUnknown: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onOutcome: (kind: Outcome, text: string) => void;
  onChanged: () => void;
  onReload: () => void;
}): ReactNode {
  const titleId = useId();
  const detailId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const reloadRef = useRef<HTMLButtonElement | null>(null);
  const apiFetch = useApiFetch();
  const dialog = useActionDialog(triggerRef, () => cancelRef.current);
  const { dialogRef, inFlight, phase, setPhase, closeProps } = dialog;

  const checksum = view.expectedDraftSetChecksum;
  const sending = phase.kind === 'sending';
  const problem = phase.kind === 'open' ? phase.problem : null;
  const needsReload = actionNeedsReload({ problem, priorUnknown });

  async function confirm(): Promise<void> {
    if (inFlight.current || checksum === null) return;
    inFlight.current = true;
    setPhase((prev) => dialogAfter(prev, { type: 'send' }));
    let result: StudioClientResult<unknown>;
    try {
      result = (await apiFetch(restorePath(releaseId), {
        method: 'POST',
        json: restoreBody(checksum),
      })) as StudioClientResult<unknown>;
    } catch {
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    inFlight.current = false;
    const reply = readRestoreReply(result, { priorUnknown });
    if (reply.ok) {
      const value: RestoreDoneValue = reply.value;
      onOutcome(
        'done',
        restoreDoneText({
          targetLabel: view.targetLabel,
          changed: value.changed,
          dropped: value.dropped,
          skippedArchived: value.skippedArchived,
        }),
      );
      setPhase((prev) => dialogAfter(prev, { type: 'done', value: value.seq }));
      onChanged();
      return;
    }
    onOutcome(reply.problem.unknown ? 'unknown' : 'refused', reply.problem.message);
    setPhase((prev) => dialogAfter(prev, { type: 'failed', problem: reply.problem }));
  }

  return createElement(
    'div',
    null,
    checksum === null || view.unavailableText !== null
      ? createElement('p', { style: TEXT_STYLE }, view.unavailableText ?? 'Restoring is not available right now.')
      : createElement(
          'button',
          {
            type: 'button',
            ref: triggerRef,
            onClick: () => setPhase((prev) => dialogAfter(prev, { type: 'open' })),
            style: BUTTON_STYLE,
          },
          `Restore ${view.targetLabel} to drafts`,
        ),
    createElement(
      'dialog',
      { ref: dialogRef, 'aria-labelledby': titleId, 'aria-describedby': detailId, ...closeProps, style: { width: 'min(42rem, calc(100vw - 32px))', maxWidth: '100%' } },
      createElement('h2', { id: titleId, style: TEXT_STYLE }, `Restore ${view.targetLabel} to drafts?`),
      createElement(
        'p',
        { id: detailId, style: TEXT_STYLE },
        `This overwrites every non-archived token draft with the content of ${view.targetLabel}. Unpublished changes in those drafts are lost. Nothing is published: publishing is a separate step on Review, and the release itself does not change.`,
      ),
      createElement(
        'ul',
        { style: LIST_STYLE, 'aria-label': 'What restore changes' },
        ...view.lines.map((line) =>
          createElement(
            'li',
            { key: line.scope, style: TEXT_STYLE },
            `${line.scope}: ${line.effect}`,
            line.dropped === null ? null : ` ${line.dropped}`,
          ),
        ),
      ),
      view.archivedText === null ? null : createElement('p', { style: TEXT_STYLE }, view.archivedText),
      createElement('p', { role: 'status', 'aria-live': 'polite', style: TEXT_STYLE }, sending ? 'Restoring...' : ''),
      problem === null ? null : createElement('p', { role: 'alert', style: TEXT_STYLE }, problem.message),
      priorUnknown && problem === null
        ? createElement('p', { role: 'alert', style: TEXT_STYLE }, 'An earlier attempt has an unknown outcome. Reload this page before you act again.')
        : null,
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
        needsReload
          ? createElement(
              'button',
              {
                type: 'button',
                ref: reloadRef,
                onClick: () => {
                  dialogRef.current?.close();
                  onReload();
                },
                style: BUTTON_STYLE,
              },
              'Reload this page',
            )
          : createElement(
              'button',
              {
                type: 'button',
                ref: confirmRef,
                disabled: !actionConfirmEnabled({ sending, problem, priorUnknown, hasChoice: true }),
                onClick: () => void confirm(),
                style: BUTTON_STYLE,
              },
              sending ? 'Restoring...' : 'Restore drafts',
            ),
        createElement(
          'button',
          {
            type: 'button',
            ref: cancelRef,
            disabled: sending,
            onClick: () => dialogRef.current?.close(),
            style: BUTTON_STYLE,
          },
          'Cancel',
        ),
      ),
    ),
  );
}

// ---- Section ---------------------------------------------------------------------------------------------------------

/**
 * The owner's actions on one release. Holds the outcome and the lock after an unknown outcome (release-actions.ts),
 * and moves focus after the page refreshes. `onChanged` refreshes the page (the route wrapper passes router.refresh).
 */
export function OwnerReleaseActions({
  actions,
  releaseId,
  onChanged,
}: {
  actions: OwnerActionsView;
  releaseId: string;
  onChanged: () => void;
}): ReactNode {
  const [state, dispatch] = useReducer(ownerActionAfter, OWNER_ACTIONS_INITIAL);
  const rollbackTrigger = useRef<HTMLButtonElement | null>(null);
  const restoreTrigger = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<ActedControl | null>(null);
  const reloadPending = useRef(false);

  // A new page render (fresh server data) ends a reload: the lock lifts, and focus moves to the control that acted when
  // it is still in the page, else to the section heading.
  useEffect(() => {
    if (reloadPending.current) {
      reloadPending.current = false;
      dispatch({ type: 'reloaded' });
    }
    const acted = pendingFocus.current;
    if (acted !== null) {
      pendingFocus.current = null;
      const target = focusAfterChange({
        acted,
        rollbackInPage: rollbackTrigger.current?.isConnected === true,
        restoreInPage: restoreTrigger.current?.isConnected === true,
      });
      if (target === 'rollback') rollbackTrigger.current?.focus();
      else if (target === 'restore') restoreTrigger.current?.focus();
      else document.getElementById(RELEASE_ACTIONS_HEADING_ID)?.focus();
    }
  }, [actions]);

  const onOutcome = (kind: Outcome, text: string): void => {
    dispatch({ type: kind, text });
  };
  const changed = (acted: ActedControl): void => {
    pendingFocus.current = acted;
    onChanged();
  };
  const reload = (acted: ActedControl): void => {
    pendingFocus.current = acted;
    reloadPending.current = true;
    onChanged();
  };

  const held = state.held;
  return createElement(
    'section',
    { 'aria-labelledby': RELEASE_ACTIONS_HEADING_ID, style: { margin: '0 0 24px', minWidth: 0 } },
    createElement('h2', { id: RELEASE_ACTIONS_HEADING_ID, tabIndex: -1 }, 'Owner actions'),
    createElement(
      'p',
      { style: TEXT_STYLE },
      'Moving a channel and restoring drafts change Studio state only. Nothing is published, and this release does not change.',
    ),
    held === null
      ? null
      : createElement(
          'p',
          { role: held.alert ? 'alert' : 'status', style: TEXT_STYLE },
          held.text,
        ),
    createElement(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '16px', alignItems: 'flex-start' } },
      createElement(
        'section',
        { 'aria-label': 'Move a channel' },
        createElement(RollbackDialog, {
          view: actions.rollback,
          releaseId,
          priorUnknown: state.priorUnknown,
          triggerRef: rollbackTrigger,
          onOutcome,
          onChanged: () => changed('rollback'),
          onReload: () => reload('rollback'),
        }),
      ),
      createElement(
        'section',
        { 'aria-label': 'Restore to drafts' },
        createElement(RestoreDialog, {
          view: actions.restore,
          releaseId,
          priorUnknown: state.priorUnknown,
          triggerRef: restoreTrigger,
          onOutcome,
          onChanged: () => changed('restore'),
          onReload: () => reload('restore'),
        }),
      ),
    ),
    actions.rollback.options.length === 0 && actions.rollback.unavailableText !== null
      ? createElement('p', { style: TEXT_STYLE }, actions.rollback.unavailableText)
      : null,
  );
}
