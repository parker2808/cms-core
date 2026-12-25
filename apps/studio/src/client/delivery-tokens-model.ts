/**
 * State and replies for the delivery token screen (S6 U1, WF-9.1). Pure functions only: no React, no next/*, no
 * storage, no logging. The screen (delivery-screen.ts) calls these, so the tests exercise the same code the buttons run.
 *
 * Create is not idempotent, so an answer that did not clearly refuse the request (network, 5xx, busy, an unreadable
 * reply) is "unknown": the screen says a token may exist, sends the owner to the list, and never resends. A refusal
 * the server sends before any write (401, 403, 404, 422, the cap, a stale CSRF token) is definite: nothing was created.
 * Revoke is idempotent (a second revoke answers 200 with no write), so the owner may repeat it after an unknown answer.
 */

import type { StudioClientResult } from './studio-csrf.ts';

export const TOKEN_LABEL_MAX_LENGTH = 60;
/** The suggested variable name in the project that holds the token (WF-9.1). */
export const TOKEN_ENV_NAME = 'CMS_DELIVERY_TOKEN';
/** Shape of a read token (S6 P3): `cmsd_` and 43 base62 characters. A reply that does not match is not a token. */
const TOKEN_SHAPE = /^cmsd_[0-9A-Za-z]{43}$/;

export const REVOKE_DELAY_TEXT = 'Revocation takes up to 60 seconds to take effect.';

export type CreateReply =
  | { kind: 'created'; token: string }
  | { kind: 'rejected'; message: string; signIn: boolean }
  | { kind: 'unknown'; message: string };

export type RevokeReply =
  | { kind: 'revoked' }
  | { kind: 'gone'; message: string }
  | { kind: 'rejected'; message: string; signIn: boolean }
  | { kind: 'unknown'; message: string };

export const UNKNOWN_CREATE_MESSAGE =
  'The answer did not arrive, so a token may have been created. Close this dialog and check the list below. If a token with this label is listed, revoke it: its value cannot be shown again. Do not create another until you have checked.';
export const UNKNOWN_REVOKE_MESSAGE =
  'The answer did not arrive, so the revoke may not have been saved. The list shows the saved state. If the token still shows as active, revoke it again: revoking twice is safe.';

/** Checks the label the way the server does (1 to 60 characters after trimming). Returns the trimmed label. */
export function validateLabel(raw: string): { ok: true; label: string } | { ok: false; message: string } {
  const label = raw.trim();
  if (label.length === 0) return { ok: false, message: 'Enter a label, 1 to 60 characters.' };
  if (label.length > TOKEN_LABEL_MAX_LENGTH) return { ok: false, message: 'The label is longer than 60 characters.' };
  return { ok: true, label };
}

/** Channel choice in the create form: the empty string means all channels (sent as null). */
export function channelBody(choice: string): { channelName: string | null } {
  return { channelName: choice === '' ? null : choice };
}

export function tokensPath(key: string): `/api/studio/projects/${string}/delivery-tokens` {
  return `/api/studio/projects/${encodeURIComponent(key)}/delivery-tokens`;
}

export function revokePath(key: string, id: string): `/api/studio/projects/${string}/delivery-tokens/${string}/revoke` {
  return `/api/studio/projects/${encodeURIComponent(key)}/delivery-tokens/${encodeURIComponent(id)}/revoke`;
}

/** The read address the project calls from its server (WF-9.1 card Address). Shown as text, never fetched here. */
export function addressPath(key: string, channel: string): string {
  return `/api/delivery/v1/${encodeURIComponent(key)}/${encodeURIComponent(channel)}`;
}

/** Reads a create answer. Only a 2xx with a token-shaped value is "created"; every other answer is definite or unknown. */
export function readCreateReply(result: StudioClientResult<unknown>): CreateReply {
  if (result.ok) {
    const token = (result.data as { token?: unknown } | null)?.token;
    if (typeof token === 'string' && TOKEN_SHAPE.test(token)) return { kind: 'created', token };
    return { kind: 'unknown', message: UNKNOWN_CREATE_MESSAGE };
  }
  const { code, status, reason } = result.error;
  if (code === 'UNAUTHORIZED') {
    return { kind: 'rejected', signIn: true, message: 'Your session has ended. Sign in again. Nothing was created.' };
  }
  if (code === 'FORBIDDEN') {
    return { kind: 'rejected', signIn: false, message: 'Only the workspace owner can create tokens. Nothing was created.' };
  }
  if (code === 'NOT_FOUND') {
    return { kind: 'rejected', signIn: false, message: 'This project was not found. Nothing was created.' };
  }
  if (code === 'CSRF_INVALID' && status === 403) {
    return { kind: 'rejected', signIn: false, message: 'The form expired. Reload the page and try again. Nothing was created.' };
  }
  if (code === 'CONFLICT' && reason === 'limit_reached') {
    return {
      kind: 'rejected',
      signIn: false,
      message: 'This project already has the maximum number of active tokens. Revoke one, then create another. Nothing was created.',
    };
  }
  if (code === 'VALIDATION_ERROR' && reason === 'channel_not_found') {
    return { kind: 'rejected', signIn: false, message: 'That channel no longer exists. Choose another channel. Nothing was created.' };
  }
  if (code === 'VALIDATION_ERROR') {
    return { kind: 'rejected', signIn: false, message: 'Check the label and the channel, then try again. Nothing was created.' };
  }
  return { kind: 'unknown', message: UNKNOWN_CREATE_MESSAGE };
}

/** Reads a revoke answer. Any 2xx is revoked (the server answers 200 for a token that was already revoked). */
export function readRevokeReply(result: StudioClientResult<unknown>): RevokeReply {
  if (result.ok) return { kind: 'revoked' };
  const { code, status } = result.error;
  if (code === 'UNAUTHORIZED') {
    return { kind: 'rejected', signIn: true, message: 'Your session has ended. Sign in again. Nothing was changed.' };
  }
  if (code === 'FORBIDDEN') {
    return { kind: 'rejected', signIn: false, message: 'Only the workspace owner can revoke tokens. Nothing was changed.' };
  }
  if (code === 'CSRF_INVALID' && status === 403) {
    return { kind: 'rejected', signIn: false, message: 'The form expired. Reload the page and try again. Nothing was changed.' };
  }
  if (code === 'NOT_FOUND') {
    return { kind: 'gone', message: 'That token is not in this project any more. Nothing was changed.' };
  }
  return { kind: 'unknown', message: UNKNOWN_REVOKE_MESSAGE };
}

export type CreatePhase =
  | { kind: 'closed' }
  | { kind: 'form'; problem: string | null }
  | { kind: 'sending' }
  | { kind: 'shown'; token: string; label: string }
  | { kind: 'unknown'; message: string; label: string };

export type CreateEvent =
  | { type: 'open' }
  | { type: 'invalid'; message: string }
  | { type: 'submit' }
  | { type: 'reply'; reply: CreateReply; label: string }
  | { type: 'saved' }
  | { type: 'close' };

/**
 * Whether a native close of the create dialog (Escape, Android back, a browser force-close) must be undone. While a
 * request is in flight, or while a one-time token is on screen, the dialog stays open: only "Saved, close" (or a
 * definite outcome) leaves those phases. The screen calls preventDefault on cancel and showModal() on close when this
 * says reopen.
 */
export function createCloseDecision(phase: CreatePhase): 'reopen' | 'close' {
  return phase.kind === 'sending' || phase.kind === 'shown' ? 'reopen' : 'close';
}

/** The revoke dialog stays open while its request is in flight. */
export function revokeCloseDecision(phase: RevokePhase): 'reopen' | 'close' {
  return phase.kind === 'sending' ? 'reopen' : 'close';
}

/** A reload or tab close is held (beforeunload) while a one-time token is on screen, as the tokens editor does. */
export function unloadWarningActive(phase: CreatePhase): boolean {
  return phase.kind === 'shown';
}

/**
 * Create dialog transitions. A second submit while sending is ignored (no second request). The token exists only in
 * the `shown` phase; only `saved` leaves it (a `close` is ignored there, so an accidental Escape cannot destroy the
 * one-time value). `saved` drops the token from the state. Closing while a request is in flight is ignored too.
 */
export function createAfter(phase: CreatePhase, event: CreateEvent): CreatePhase {
  switch (event.type) {
    case 'open':
      return phase.kind === 'closed' ? { kind: 'form', problem: null } : phase;
    case 'invalid':
      return phase.kind === 'form' ? { kind: 'form', problem: event.message } : phase;
    case 'submit':
      return phase.kind === 'form' ? { kind: 'sending' } : phase;
    case 'reply': {
      if (phase.kind !== 'sending') return phase;
      if (event.reply.kind === 'created') return { kind: 'shown', token: event.reply.token, label: event.label };
      if (event.reply.kind === 'unknown') return { kind: 'unknown', message: event.reply.message, label: event.label };
      return { kind: 'form', problem: event.reply.message };
    }
    case 'saved':
      return phase.kind === 'shown' ? { kind: 'closed' } : phase;
    case 'close':
      return createCloseDecision(phase) === 'reopen' ? phase : { kind: 'closed' };
  }
}

export type RevokePhase =
  | { kind: 'closed' }
  | { kind: 'confirm'; problem: string | null }
  | { kind: 'sending' }
  | { kind: 'unknown'; message: string };

export type RevokeEvent =
  | { type: 'open' }
  | { type: 'submit' }
  | { type: 'reply'; reply: RevokeReply }
  | { type: 'close' };

/** Revoke dialog transitions. Revoked and gone close the dialog (the screen holds the notice); unknown keeps it open. */
export function revokeAfter(phase: RevokePhase, event: RevokeEvent): RevokePhase {
  switch (event.type) {
    case 'open':
      return phase.kind === 'closed' ? { kind: 'confirm', problem: null } : phase;
    case 'submit':
      return phase.kind === 'confirm' || phase.kind === 'unknown' ? { kind: 'sending' } : phase;
    case 'reply': {
      if (phase.kind !== 'sending') return phase;
      if (event.reply.kind === 'revoked' || event.reply.kind === 'gone') return { kind: 'closed' };
      if (event.reply.kind === 'unknown') return { kind: 'unknown', message: event.reply.message };
      return { kind: 'confirm', problem: event.reply.message };
    }
    case 'close':
      return phase.kind === 'sending' ? phase : { kind: 'closed' };
  }
}

/** Copy result text. The value itself is never part of the message. */
export function copyNotice(copied: boolean): string {
  return copied ? 'Copied.' : 'Copy did not work. Select the token text and copy it by hand.';
}
