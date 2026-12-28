/**
 * State and replies for the webhook settings screen (S6 U2a, WF-9.2). Pure functions only: no React, no next/*, no
 * storage, no logging.
 *
 * No write here is resent on its own. An answer that did not clearly refuse the request (network, 5xx, busy, an
 * unreadable reply) is "unknown": it never says nothing changed. A "sealing" write (create, rotate, replace) makes a
 * new secret that is sent only once, so an unknown answer loses it. The screen keeps `seenUnknown` (see
 * seenUnknownAfter) and passes it to the readers, so a later refusal does not deny the earlier attempt.
 */

import type { StudioClientResult } from './studio-csrf.ts';

export type WebhookView = { url: string; enabled: boolean; previousSecretActive: boolean; previousExpiresAt: string | null };

/** `replace` is "Rotate and replace now": it drops the previous secret at once. */
export type SealingWrite = 'create' | 'rotate' | 'replace';
export type WebhookWrite = SealingWrite | 'update';

export function webhookPath(key: string): `/api/studio/projects/${string}/webhook` {
  return `/api/studio/projects/${encodeURIComponent(key)}/webhook`;
}

export function webhookTestPath(key: string): `/api/studio/projects/${string}/webhook/test` {
  return `${webhookPath(key)}/test`;
}

/** The PUT body of a rotation. A first save and an edit send their own url and enabled fields. */
export function rotateBody(write: 'rotate' | 'replace'): { rotateSecret: true; dropPrevious?: true } {
  return write === 'replace' ? { rotateSecret: true, dropPrevious: true } : { rotateSecret: true };
}

export const ROTATE_HOST_STEPS =
  "Put the new value in the host's `secret`, move the old one to `previousSecret`, and remove the old one after 24 hours.";
export const REPLACE_HOST_STEPS =
  "The previous secret is dropped at once. Put the new value in the host's `secret`: webhooks do not verify until you do.";

export const UNKNOWN_SECRET_MESSAGE =
  "The answer did not arrive. The change may have been saved, and then the new secret is lost: it cannot be shown again. Reload the page. If a webhook is listed, use “Rotate and replace now” and update the host's `secret` with that new value; until then webhooks may not verify.";
export const UNKNOWN_UPDATE_MESSAGE =
  'The answer did not arrive, so the change may or may not have been saved. Reload the page to see the saved state.';
export const UNKNOWN_TEST_MESSAGE =
  'The answer did not arrive, so a test ping may have been sent. Check the host before you send another.';
export const ROTATION_PENDING_TEXT =
  "The previous secret is still active until the time shown. Wait until then, or use “Rotate and replace now” and update the host's `secret` with the new value.";

/** Shape of a webhook secret (S6 P3): `cmsw_` and 43 base64url characters. */
const SECRET_SHAPE = /^cmsw_[0-9A-Za-z_-]{43}$/;

function readView(value: unknown): WebhookView | null {
  if (typeof value !== 'object' || value === null) return null;
  const { url, enabled, previousSecretActive, previousExpiresAt } = value as Record<string, unknown>;
  if (typeof url !== 'string' || typeof enabled !== 'boolean' || typeof previousSecretActive !== 'boolean') return null;
  if (previousExpiresAt !== null && typeof previousExpiresAt !== 'string') return null;
  return { url, enabled, previousSecretActive, previousExpiresAt };
}

/** The refusals the server sends before it does anything, shared by every call. */
function namedRefusal(code: string, status: number | undefined): { message: string; signIn: boolean } | null {
  if (code === 'UNAUTHORIZED') return { signIn: true, message: 'Your session has ended. Sign in again.' };
  if (code === 'FORBIDDEN') return { signIn: false, message: 'Only the workspace owner can manage the webhook.' };
  if (code === 'CSRF_INVALID' && status === 403) return { signIn: false, message: 'The form expired. Reload the page.' };
  return null;
}

export type LoadReply =
  | { kind: 'loaded'; webhook: WebhookView | null }
  | { kind: 'failed'; message: string; signIn: boolean };

export function readWebhookReply(result: StudioClientResult<unknown>): LoadReply {
  if (result.ok) {
    const raw = (result.data as { webhook?: unknown } | null)?.webhook;
    if (raw === null) return { kind: 'loaded', webhook: null };
    const webhook = readView(raw);
    if (webhook !== null) return { kind: 'loaded', webhook };
  } else {
    const refused = namedRefusal(result.error.code, result.error.status);
    if (refused !== null) return { kind: 'failed', ...refused };
    if (result.error.code === 'NOT_FOUND') return { kind: 'failed', signIn: false, message: 'This project was not found.' };
  }
  return { kind: 'failed', signIn: false, message: 'The webhook settings could not be read. Reload the page.' };
}

export type SaveReply =
  | { kind: 'saved'; webhook: WebhookView }
  | { kind: 'secret'; webhook: WebhookView; secret: string }
  | { kind: 'rejected'; message: string; signIn: boolean; reload: boolean }
  | { kind: 'pending'; message: string }
  | { kind: 'unknown'; message: string };

/** Reads a PUT answer. Only the refusals named here say that nothing changed. */
export function readSaveReply(result: StudioClientResult<unknown>, write: WebhookWrite, seenUnknown: boolean): SaveReply {
  const unknown: SaveReply = { kind: 'unknown', message: write === 'update' ? UNKNOWN_UPDATE_MESSAGE : UNKNOWN_SECRET_MESSAGE };
  if (result.ok) {
    const data = result.data as { webhook?: unknown; secret?: unknown } | null;
    const webhook = readView(data?.webhook);
    if (webhook === null) return unknown;
    if (write === 'update') return { kind: 'saved', webhook };
    const secret = data?.secret;
    return typeof secret === 'string' && SECRET_SHAPE.test(secret) ? { kind: 'secret', webhook, secret } : unknown;
  }
  const { code, status, reason } = result.error;
  const tail = seenUnknown
    ? 'This attempt changed nothing, but an earlier attempt may have happened. Reload the page to see the saved state.'
    : 'Nothing was changed.';
  const rejected = (message: string, signIn = false, reload = false): SaveReply => ({
    kind: 'rejected',
    message: `${message} ${tail}`,
    signIn,
    reload,
  });
  const refused = namedRefusal(code, status);
  if (refused !== null) return rejected(refused.message, refused.signIn);
  if (code === 'NOT_FOUND') return rejected('This project was not found.');
  if (code === 'VALIDATION_ERROR') return rejected('Check the address: it must be a public https URL.');
  if (code === 'CONFLICT' && reason === 'stale') return rejected('The webhook changed elsewhere. Reload the page.', false, true);
  if (code === 'CONFLICT' && reason === 'rotation_pending') return { kind: 'pending', message: `${ROTATION_PENDING_TEXT} ${tail}` };
  if (code === 'UNAVAILABLE' && status === 503 && write !== 'update') return rejected('The server has no webhook key, so nothing was saved.');
  return unknown;
}

/** An unknown answer stays remembered until a later write is confirmed. */
export function seenUnknownAfter(seen: boolean, reply: SaveReply): boolean {
  if (reply.kind === 'unknown') return true;
  return reply.kind === 'saved' || reply.kind === 'secret' ? false : seen;
}

const FAILURE_TEXT: Readonly<Record<string, string>> = {
  dns: 'The host name could not be resolved.',
  blocked_address: 'The address is not a public address, so nothing was sent.',
  tls: 'The secure connection to the host failed.',
  timeout: 'The host did not answer in time.',
  connect: 'The host could not be reached.',
  invalid_url: 'The saved address is not a valid https URL.',
};

export type TestReply =
  | { kind: 'accepted'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'rejected'; message: string; signIn: boolean }
  | { kind: 'unknown'; message: string };

function failureText(code: string): string | null {
  if (/^http_[0-9]{3}$/.test(code)) return `The host answered with status ${code.slice(5)}, not a success.`;
  return Object.hasOwn(FAILURE_TEXT, code) ? (FAILURE_TEXT[code] ?? null) : null;
}

export function readTestReply(result: StudioClientResult<unknown>): TestReply {
  const unknown: TestReply = { kind: 'unknown', message: UNKNOWN_TEST_MESSAGE };
  if (result.ok) {
    const data = result.data as { ok?: unknown; code?: unknown } | null;
    if (data?.ok === true) return { kind: 'accepted', message: 'The host accepted the test ping.' };
    const text = data?.ok === false && typeof data.code === 'string' ? failureText(data.code) : null;
    return text === null ? unknown : { kind: 'failed', message: text };
  }
  const { code, status } = result.error;
  const refused = namedRefusal(code, status);
  if (refused !== null) return { kind: 'rejected', signIn: refused.signIn, message: `${refused.message} No test was sent.` };
  if (code === 'RATE_LIMITED') return { kind: 'rejected', signIn: false, message: 'Wait 10 seconds, then send the test again.' };
  if (code === 'NOT_FOUND') {
    return { kind: 'rejected', signIn: false, message: 'No saved webhook was found. No test was sent. Reload the page.' };
  }
  return unknown;
}

export type SecretPhase =
  | { kind: 'closed' }
  | { kind: 'form'; write: SealingWrite; problem: string | null; offerReplace: boolean }
  | { kind: 'sending'; write: SealingWrite }
  | { kind: 'shown'; write: SealingWrite; secret: string }
  | { kind: 'unknown'; message: string };

export type SecretEvent =
  | { type: 'open'; write: SealingWrite }
  | { type: 'replace' }
  | { type: 'submit' }
  | { type: 'reply'; reply: SaveReply }
  | { type: 'saved' }
  | { type: 'close' };

/** The dialog stays open while a request is in flight and while the one-time secret is on screen. */
export function secretCloseDecision(phase: SecretPhase): 'reopen' | 'close' {
  return phase.kind === 'sending' || phase.kind === 'shown' ? 'reopen' : 'close';
}

export function unloadWarningActive(phase: SecretPhase): boolean {
  return phase.kind === 'shown';
}

/**
 * Secret dialog transitions. The secret exists only in `shown`; only `saved` ("Saved, close") leaves it, and `close`
 * is ignored there. A second submit while sending is ignored. `unknown` has no submit: the owner reloads first.
 */
export function secretAfter(phase: SecretPhase, event: SecretEvent): SecretPhase {
  switch (event.type) {
    case 'open':
      return phase.kind === 'closed' ? { kind: 'form', write: event.write, problem: null, offerReplace: false } : phase;
    case 'replace':
      return phase.kind === 'form' && phase.offerReplace
        ? { kind: 'form', write: 'replace', problem: null, offerReplace: false }
        : phase;
    case 'submit':
      return phase.kind === 'form' ? { kind: 'sending', write: phase.write } : phase;
    case 'reply': {
      if (phase.kind !== 'sending') return phase;
      const { reply } = event;
      if (reply.kind === 'secret') return { kind: 'shown', write: phase.write, secret: reply.secret };
      if (reply.kind === 'unknown') return { kind: 'unknown', message: reply.message };
      // A sealing write never reads as `saved`; if one is passed in, there is no secret to show.
      if (reply.kind === 'saved') return { kind: 'unknown', message: UNKNOWN_SECRET_MESSAGE };
      return { kind: 'form', write: phase.write, problem: reply.message, offerReplace: reply.kind === 'pending' };
    }
    case 'saved':
      return phase.kind === 'shown' ? { kind: 'closed' } : phase;
    case 'close':
      return secretCloseDecision(phase) === 'reopen' ? phase : { kind: 'closed' };
  }
}
