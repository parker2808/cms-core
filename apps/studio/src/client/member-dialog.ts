'use client';

/**
 * Member disable and enable control for the members roster (S2g PR11). One control per row: a trigger
 * opens a native <dialog> that names the member, with Cancel and a confirm button. Pure helpers (which
 * action a status offers, how a result reads) sit beside the hooks so tests can call them. No next/*:
 * the route wrapper passes onDone (router.refresh) in. Member logins are data and render as text only.
 */

import { createElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import type { MemberStatusInput } from '../server/auth/member-action-config.ts';
import { useAction } from './csrf-provider.ts';
import type { StudioClientResult } from './studio-csrf.ts';

const TARGET_STYLE = { minHeight: '44px', minWidth: '44px' } as const;
const SIGN_IN_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;
const TITLE_STYLE = { overflowWrap: 'anywhere' } as const;
export const SAVING_COPY = 'Saving...';

const COPY = {
  unauthorized: 'Your session has ended. Sign in again.',
  csrf: 'Your page is out of date. Reload and retry.',
  forbidden: 'You do not have permission to change members.',
  notFound: 'This member no longer exists. Reload to see the current list.',
  lastOwner: 'This is the last active owner. Nothing changed.',
  unavailable: 'Could not save the change right now. Try again.',
} as const;

export type MemberStatusKind = 'disable' | 'enable';
export type MemberStatusTarget = 'active' | 'disabled';

/** Only the fields the control needs. login is data: it renders as text and is never used as markup. */
export type ControlMember = { id: string; login: string; status: string; isYou: boolean };

export type ActionFailure = { ok: false; message: string; signIn: boolean };
export type ActionReading = { ok: true } | ActionFailure;

/** Disable only for an active member, enable only for a disabled one: enabling an active member would sign them out. */
export function statusActionFor(status: string): MemberStatusKind | null {
  if (status === 'active') return 'disable';
  if (status === 'disabled') return 'enable';
  return null;
}

export function targetStatusFor(kind: MemberStatusKind): MemberStatusTarget {
  return kind === 'disable' ? 'disabled' : 'active';
}

function failure(message: string, signIn = false): ActionFailure {
  return { ok: false, message, signIn };
}

const UNAVAILABLE = failure(COPY.unavailable);

/**
 * Reads a useAction result. Only a data object that names the expected status is success. A blocked
 * result is never success, even though the action returns it as ok:true. Error codes map to fixed copy;
 * no code, message or detail is echoed.
 */
export function readActionResult(result: StudioClientResult<unknown>, expected: MemberStatusTarget): ActionReading {
  if (!result.ok) {
    const code = result.error.code;
    if (code === 'UNAUTHORIZED') return failure(COPY.unauthorized, true);
    if (code === 'CSRF_INVALID') return failure(COPY.csrf);
    if (code === 'FORBIDDEN') return failure(COPY.forbidden);
    if (code === 'NOT_FOUND') return failure(COPY.notFound);
    return UNAVAILABLE;
  }
  const data = result.data as { memberId?: unknown; status?: unknown; blocked?: unknown } | null;
  if (typeof data !== 'object' || data === null) return UNAVAILABLE;
  if (data.blocked !== undefined) {
    if (data.blocked === 'last_owner') return failure(COPY.lastOwner);
    if (data.blocked === 'not_found') return failure(COPY.notFound);
    if (data.blocked === 'forbidden') return failure(COPY.forbidden);
    return UNAVAILABLE;
  }
  if (typeof data.memberId === 'string' && data.status === expected) return { ok: true };
  return UNAVAILABLE;
}

/** Dialog title and detail for an action on one member. The login appears as text only. */
export function dialogCopy(kind: MemberStatusKind, member: ControlMember): { title: string; detail: string } {
  if (kind === 'enable') {
    return { title: `Enable ${member.login}?`, detail: 'They can sign in again with GitHub.' };
  }
  return {
    title: `Disable ${member.login}?`,
    detail: member.isYou
      ? 'This is your own account: all your sessions are revoked and you are signed out now.'
      : 'All their sessions are revoked immediately.',
  };
}

export type ControlOutcome =
  | { open: true; problem: ActionFailure; notice: '' }
  | { open: false; problem: null; notice: string };

/**
 * Where the control goes after a result. A failure or refusal always reopens the dialog, even when the browser
 * closed it during the request (a repeated Escape can close a modal dialog anyway), so the message is never
 * written into a closed dialog. A success closes it and carries the text for the status line.
 */
export function outcomeFor(reading: ActionReading, kind: MemberStatusKind): ControlOutcome {
  if (reading.ok) {
    return { open: false, problem: null, notice: kind === 'disable' ? 'Member disabled.' : 'Member enabled.' };
  }
  return { open: true, problem: reading, notice: '' };
}

export type MemberStatusControlProps = {
  member: ControlMember;
  disableAction: (csrf: string, input: MemberStatusInput) => Promise<unknown>;
  enableAction: (csrf: string, input: MemberStatusInput) => Promise<unknown>;
  onDone: () => void;
};

/**
 * Trigger, dialog and live status for one member row. The dialog opens as modal, takes focus, and gives
 * focus back to the trigger when it closes. While a change is pending both buttons are disabled and a polite
 * "Saving..." line shows in the dialog (or on the row when the dialog is closed). Escape is blocked while
 * pending where the browser allows it; it is not relied on. A refused or failed change always leaves the
 * dialog open, with the message in an alert and focus on the confirm button. A confirmed change closes the
 * dialog, then writes the result to the row's status line (outside the modal, so it is announced) and calls
 * onDone.
 */
export function MemberStatusControl({ member, disableAction, enableAction, onDone }: MemberStatusControlProps): ReactNode {
  const kind = statusActionFor(member.status);
  const titleId = useId();
  const detailId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<ActionFailure | null>(null);
  const [notice, setNotice] = useState('');
  const successNotice = useRef('');
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const runDisable = useAction<MemberStatusInput, unknown>(disableAction);
  const runEnable = useAction<MemberStatusInput, unknown>(enableAction);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open) {
      wasOpen.current = true;
      if (!dialog.open) dialog.showModal();
      return;
    }
    if (dialog.open) dialog.close();
    if (wasOpen.current) {
      wasOpen.current = false;
      triggerRef.current?.focus();
    }
    if (successNotice.current !== '') {
      setNotice(successNotice.current);
      successNotice.current = '';
    }
  }, [open]);

  useEffect(() => {
    if (open && problem !== null) confirmRef.current?.focus();
  }, [open, problem]);

  if (kind === null) return null;

  const label = kind === 'disable' ? 'Disable' : 'Enable';
  const copy = dialogCopy(kind, member);

  async function confirm(): Promise<void> {
    if (pending || kind === null) return;
    const target = targetStatusFor(kind);
    const run = kind === 'disable' ? runDisable : runEnable;
    setPending(true);
    setProblem(null);
    let result: StudioClientResult<unknown>;
    try {
      result = await run({ memberId: member.id });
    } catch {
      result = { ok: false, error: { code: 'UNAVAILABLE' } };
    }
    setPending(false);
    const outcome = outcomeFor(readActionResult(result, target), kind);
    if (outcome.open) {
      setProblem(outcome.problem);
      setOpen(true);
      return;
    }
    if (dialogRef.current?.open === true) {
      successNotice.current = outcome.notice;
      setOpen(false);
    } else {
      setNotice(outcome.notice);
    }
    onDone();
  }

  return createElement(
    'div',
    null,
    createElement(
      'button',
      {
        type: 'button',
        ref: triggerRef,
        onClick: () => {
          setProblem(null);
          setOpen(true);
        },
        style: TARGET_STYLE,
        'aria-label': `${label} ${member.login}`,
      },
      label,
    ),
    createElement(
      'dialog',
      {
        ref: dialogRef,
        'aria-labelledby': titleId,
        'aria-describedby': detailId,
        onClose: () => setOpen(false),
        onCancel: (event: Event) => {
          // Best effort only: some browsers close a modal on a repeated Escape anyway, and the outcome handles that.
          if (pending) event.preventDefault();
        },
      },
      createElement('h2', { id: titleId, style: TITLE_STYLE }, copy.title),
      createElement('p', { id: detailId }, copy.detail),
      createElement('p', { role: 'status', 'aria-live': 'polite' }, pending ? SAVING_COPY : ''),
      problem === null ? null : createElement('p', { role: 'alert' }, problem.message),
      problem?.signIn
        ? createElement('p', null, createElement('a', { href: '/login', style: SIGN_IN_STYLE }, 'Sign in again'))
        : null,
      createElement(
        'div',
        null,
        createElement(
          'button',
          { type: 'button', onClick: () => setOpen(false), disabled: pending, style: TARGET_STYLE },
          'Cancel',
        ),
        createElement(
          'button',
          { type: 'button', ref: confirmRef, onClick: () => void confirm(), disabled: pending, style: TARGET_STYLE },
          `${label} member`,
        ),
      ),
    ),
    createElement('p', { role: 'status', 'aria-live': 'polite' }, pending && !open ? SAVING_COPY : notice),
  );
}
