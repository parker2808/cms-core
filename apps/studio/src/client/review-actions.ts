/**
 * Pure client rules for the review actions (S5 U2, WF-8.1): the publish body and its Idempotency-Key, the state of the
 * two confirm dialogs, and the readers of the publish and revert replies. No React and no next/*, so the tests call
 * these directly. The components (publish-dialog.ts, revert-dialog.ts) only wire them to the API.
 *
 * Publish key rule: the key is created when the dialog opens and kept for every send of the same body (keyFor). A
 * changed body (new checksum, edited notes) gets a new key. An unknown outcome (network failure, a 5xx, busy, or a
 * reply that is not a release) is never read as "nothing was written": the same key is sent again, and the server
 * returns the release it made or makes one. Only a clear refusal (a 4xx with its reason) says nothing was written.
 *
 * Revert has no key. Its unknown outcome says so, and the dialog offers no second send: the owner reloads the review.
 */

import type { StudioClientResult } from './studio-csrf.ts';

export const PUBLISH_PATH = '/api/studio/releases';
/** The notes column is VARCHAR(2000) and counts characters (code points), as the server schema does. */
export const PUBLISH_NOTES_MAX_CHARS = 2000;

export type PublishBody = { draftSetChecksum: string; notes?: string };

/** The publish body. Blank notes are left out, so an absent note and a blank one send the same body. */
export function publishBody(input: { draftSetChecksum: string; notes: string }): PublishBody {
  const notes = input.notes.trim();
  return notes === '' ? { draftSetChecksum: input.draftSetChecksum } : { draftSetChecksum: input.draftSetChecksum, notes };
}

/** The body as sent, as one string: the same body always gives the same fingerprint, so a retry reuses its key. */
export function bodyFingerprint(body: PublishBody): string {
  return JSON.stringify(body);
}

export type KeyState = { fingerprint: string; key: string };

/** The key for this body: the one already held when the body is unchanged, otherwise a new one from make(). */
export function keyFor(held: KeyState | null, fingerprint: string, make: () => string): KeyState {
  if (held !== null && held.fingerprint === fingerprint) return held;
  return { fingerprint, key: make() };
}

/** Notes over the limit, as text, or null. The server counts the notes it receives, so the client counts the same way. */
export function notesProblem(notes: string): string | null {
  return Array.from(notes).length > PUBLISH_NOTES_MAX_CHARS
    ? `The notes are longer than ${PUBLISH_NOTES_MAX_CHARS} characters. Shorten them to publish.`
    : null;
}

/** A failed action, with fixed copy. `unknown` marks an outcome that is not known; `stale` a draft or channel that changed. */
export type ActionProblem = { message: string; signIn: boolean; stale: boolean; unknown: boolean };

function problem(message: string, options: Partial<Omit<ActionProblem, 'message'>> = {}): ActionProblem {
  return { message, signIn: options.signIn ?? false, stale: options.stale ?? false, unknown: options.unknown ?? false };
}

// ---- Dialog state machine --------------------------------------------------------------------------------------
//
// closed --open--> open{problem}          (the dialog opens; a fresh key is kept for the body if it is new)
// open --edit--> open{null}               (a changed field clears the last problem)
// open --send--> sending                  (the one submit: a second send while sending is ignored)
// sending --failed(p)--> open{p}          (refused, or unknown: the dialog stays open with the message)
// sending --done(v)--> done{v}            (success: the dialog closes and the result is announced outside it)
// sending --close--> sending              (a close while a request is pending is refused)
// done or open --close--> closed

export type DialogPhase<T> =
  | { kind: 'closed' }
  | { kind: 'open'; problem: ActionProblem | null }
  | { kind: 'sending' }
  | { kind: 'done'; value: T };

export type DialogEvent<T> =
  | { type: 'open' }
  | { type: 'close' }
  | { type: 'edit' }
  | { type: 'send' }
  | { type: 'failed'; problem: ActionProblem }
  | { type: 'done'; value: T };

export function dialogAfter<T>(phase: DialogPhase<T>, event: DialogEvent<T>): DialogPhase<T> {
  switch (event.type) {
    case 'open':
      return phase.kind === 'closed' ? { kind: 'open', problem: null } : phase;
    case 'close':
      return phase.kind === 'sending' ? phase : { kind: 'closed' };
    case 'edit':
      return phase.kind === 'open' ? { kind: 'open', problem: null } : phase;
    case 'send':
      return phase.kind === 'open' ? { kind: 'sending' } : phase;
    case 'failed':
      return phase.kind === 'sending' ? { kind: 'open', problem: event.problem } : phase;
    case 'done':
      return phase.kind === 'sending' ? { kind: 'done', value: event.value } : phase;
  }
}

/** Escape or any close while a request is pending reopens the dialog, so the result is never written into a closed one. */
export function closeDecision(pending: boolean): 'reopen' | 'close' {
  return pending ? 'reopen' : 'close';
}

/**
 * Publish confirm: off while sending, over the notes limit, or after a stale refusal (the same body would be refused
 * again, so the dialog offers a reload instead). An unknown outcome leaves it on: the same key is sent again.
 */
export function publishConfirmEnabled(input: { sending: boolean; problem: ActionProblem | null; notesTooLong: boolean }): boolean {
  return !input.sending && !input.notesTooLong && input.problem?.stale !== true;
}

/**
 * Revert confirm: off while sending, after an unknown outcome (the revert may have been written, so the owner reloads
 * the review first), or after a stale refusal. Revert has no key, so a second send is never offered after unknown.
 */
export function revertConfirmEnabled(input: { sending: boolean; problem: ActionProblem | null }): boolean {
  return !input.sending && input.problem?.unknown !== true && input.problem?.stale !== true;
}

/** The copy and flags of an unknown publish outcome, as the dialog shows it when it is reopened. */
export function unknownPublishProblem(): ActionProblem {
  return problem(PUBLISH_COPY.unknown, { unknown: true });
}

/** A refusal of a retry of an unknown publish, as the dialog shows it. It never claims that nothing was published. */
export function afterUnknownProblem(): ActionProblem {
  return problem(PUBLISH_COPY.afterUnknown);
}

/** The record was dropped because the drafts or channels changed: the owner is told to check Release history. */
export function droppedPublishProblem(): ActionProblem {
  return problem(PUBLISH_COPY.dropped);
}

/**
 * Whether focus must move to the Changes heading after the review screen changed. It moves only when a revert outcome
 * is held, no dialog is open (an open modal keeps focus inside itself), and focus is not still on a control in the page.
 * The screen calls this after every change of its view, so a refresh that removes a row (and the focused control with it)
 * lands focus on the heading, whatever the dialog's own close handler did.
 */
export function focusMovesToChanges(input: { outcomeHeld: boolean; dialogOpen: boolean; focusInPage: boolean }): boolean {
  return input.outcomeHeld && !input.dialogOpen && !input.focusInPage;
}

/** A revert outcome, held by the review screen above the changes table so it survives the row leaving the table. */
export type RevertOutcome = { text: string; alert: boolean };

/** What changes the held revert outcome: a revert reports one, and a successful publish clears it. */
export type RevertOutcomeEvent = { type: 'revert'; outcome: RevertOutcome } | { type: 'published' };

/**
 * The held revert outcome after an event. A revert replaces it. A successful publish clears it: the outcome describes a
 * draft against the release that was latest before the publish, so once the publish has made a new latest release the
 * notice would describe an earlier state. A reload does not clear it.
 */
export function revertOutcomeAfter(outcome: RevertOutcome | null, event: RevertOutcomeEvent): RevertOutcome | null {
  return event.type === 'revert' ? event.outcome : null;
}

/** The id of the Changes heading: the stable focus target when a row, and its controls, leave the table. */
export const CHANGES_HEADING_ID = 'review-changes-heading';

// ---- Publish replies -------------------------------------------------------------------------------------------

export const PUBLISH_COPY = {
  unauthorized: 'Your session has ended. Sign in again. Nothing was published.',
  csrf: 'Your page is out of date. Reload the page and try again. Nothing was published.',
  forbidden: 'You do not have permission to publish. Nothing was published.',
  stale:
    'Nothing was published. A draft or a live channel changed after this review opened. Reload the review and check it again.',
  noChanges: 'Nothing was published. No draft differs from the latest release. Reload the review.',
  checks: 'Nothing was published. A blocking check fails. Fix the blocking issues in Checks, then reload the review.',
  mismatch:
    'Nothing was published. This request does not match an earlier attempt. Reload the review and publish again.',
  invalid: 'Nothing was published. The server did not accept the request. Reload the review and try again.',
  unknown:
    'Could not confirm whether the release was created. Send the same request again: it creates at most one release.',
  afterUnknown:
    'This request was refused. An earlier attempt may have published a release, so reload the review and check Release history before you publish again.',
  dropped:
    'An earlier attempt may have published a release, because the drafts or channels changed after it. Check Release history before you publish again.',
} as const;

export type PublishReply =
  | { ok: true; id: string; seq: number }
  /** newKey: the key the request used cannot be reused, so the next send makes a new one. */
  | { ok: false; problem: ActionProblem; newKey: boolean };

/** Maps a failed publish request. Only the refusals below say nothing was published; every other failure is unknown. */
function publishFailure(error: { code: string; status?: number; reason?: string }): PublishReply {
  const { code, status, reason } = error;
  if (code === 'UNAUTHORIZED') return { ok: false, problem: problem(PUBLISH_COPY.unauthorized, { signIn: true }), newKey: false };
  if (code === 'CSRF_INVALID') return { ok: false, problem: problem(PUBLISH_COPY.csrf), newKey: false };
  if (code === 'FORBIDDEN') return { ok: false, problem: problem(PUBLISH_COPY.forbidden), newKey: false };
  if (code === 'CONFLICT' && reason === 'stale') {
    return { ok: false, problem: problem(PUBLISH_COPY.stale, { stale: true }), newKey: false };
  }
  if (code === 'VALIDATION_ERROR') {
    if (reason === 'no_changes') return { ok: false, problem: problem(PUBLISH_COPY.noChanges, { stale: true }), newKey: false };
    if (reason === 'checks_failed') return { ok: false, problem: problem(PUBLISH_COPY.checks), newKey: false };
    if (reason === 'idempotency_mismatch') return { ok: false, problem: problem(PUBLISH_COPY.mismatch), newKey: true };
    // invalid_body, a body error with no reason (the schema answers that way), or 413: the request was refused before any write.
    return { ok: false, problem: problem(PUBLISH_COPY.invalid), newKey: false };
  }
  if (status === 422) return { ok: false, problem: problem(PUBLISH_COPY.invalid), newKey: false };
  // Busy, a 5xx, a network failure, or a status the client does not know: the write may have happened.
  return { ok: false, problem: problem(PUBLISH_COPY.unknown, { unknown: true }), newKey: false };
}

/**
 * Reads a publish reply. Only a 201 with a release id and seq is success; any other 2xx is an unknown outcome.
 * priorUnknown: an earlier attempt of this dialog had an unknown outcome. A refusal of this request then says the
 * earlier attempt may have published, and never that nothing was published.
 */
export function readPublishReply(result: StudioClientResult<unknown>, options: { priorUnknown?: boolean } = {}): PublishReply {
  if (!result.ok) {
    const reply = publishFailure(result.error);
    if (!reply.ok && options.priorUnknown === true && !reply.problem.unknown) {
      return { ok: false, problem: { ...reply.problem, message: PUBLISH_COPY.afterUnknown }, newKey: reply.newKey };
    }
    return reply;
  }
  const data = result.data as { id?: unknown; seq?: unknown } | null;
  if (typeof data !== 'object' || data === null || typeof data.id !== 'string' || typeof data.seq !== 'number' || !Number.isInteger(data.seq)) {
    return { ok: false, problem: problem(PUBLISH_COPY.unknown, { unknown: true }), newKey: false };
  }
  return { ok: true, id: data.id, seq: data.seq };
}

/** The line announced after a publish succeeds, outside the dialog. */
export function publishedNotice(seq: number): string {
  return `Published r${seq}.`;
}

// ---- Revert ----------------------------------------------------------------------------------------------------

export const REVERT_COPY = {
  unauthorized: 'Your session has ended. Sign in again. Nothing was reverted.',
  csrf: 'Your page is out of date. Reload the page and try again. Nothing was reverted.',
  forbidden: 'You do not have permission to revert this draft. Nothing was reverted.',
  notFound: 'This project is no longer visible to you. Reload to see the current list. Nothing was reverted.',
  stale:
    'Nothing was reverted. This draft changed after the review opened. Reload the review and check it again.',
  archived: 'Nothing was reverted. This project was archived after the review opened.',
  noRelease: 'Nothing was reverted: there is no release to revert to yet.',
  invalid: 'Nothing was reverted. The server did not accept the request. Reload the review and try again.',
  unknown:
    'Could not confirm whether the revert was saved. Reload the review to see the current draft before you try again.',
} as const;

export type RevertResult = { revision: number; changed: boolean };
export type RevertReply = { ok: true; value: RevertResult } | { ok: false; problem: ActionProblem };

function revertFailure(error: { code: string; status?: number; reason?: string }): RevertReply {
  const { code, status, reason } = error;
  const refused = (message: string, options: Partial<Omit<ActionProblem, 'message'>> = {}): RevertReply => ({
    ok: false,
    problem: problem(message, options),
  });
  if (code === 'UNAUTHORIZED') return refused(REVERT_COPY.unauthorized, { signIn: true });
  if (code === 'CSRF_INVALID') return refused(REVERT_COPY.csrf);
  if (code === 'FORBIDDEN') return refused(REVERT_COPY.forbidden);
  if (code === 'NOT_FOUND') return refused(REVERT_COPY.notFound);
  if (code === 'CONFLICT' && reason === 'stale') return refused(REVERT_COPY.stale, { stale: true });
  if (code === 'CONFLICT' && reason === 'project_archived') return refused(REVERT_COPY.archived);
  if (code === 'VALIDATION_ERROR' && reason === 'no_release') return refused(REVERT_COPY.noRelease);
  if (code === 'VALIDATION_ERROR' || status === 422) return refused(REVERT_COPY.invalid);
  // Busy, a 5xx, a network failure or an unknown status: the revert may have been written.
  return refused(REVERT_COPY.unknown, { unknown: true });
}

/** Reads a revert reply. A reply without the revision and the changed flag is an unknown outcome, never a success. */
export function readRevertReply(result: StudioClientResult<unknown>): RevertReply {
  if (!result.ok) return revertFailure(result.error);
  const data = result.data as { revision?: unknown; changed?: unknown } | null;
  if (typeof data !== 'object' || data === null || typeof data.revision !== 'number' || typeof data.changed !== 'boolean') {
    return { ok: false, problem: problem(REVERT_COPY.unknown, { unknown: true }) };
  }
  return { ok: true, value: { revision: data.revision, changed: data.changed } };
}

/** The line announced after a revert succeeds. An unchanged draft says so, rather than claiming a change. */
export function revertedNotice(input: { item: string; scope: string; result: RevertResult }): string {
  const { item, scope, result } = input;
  if (!result.changed) return `No change: the draft for ${item} in ${scope} already matches the latest release. Draft r${result.revision}.`;
  return `Reverted ${item} in ${scope}. Draft r${result.revision}.`;
}

/** The draft revert route for one scope: the shared layer, or a project's key (encoded). */
export function revertPath(scopeKey: string | null): `/api/studio/${string}` {
  return scopeKey === null
    ? '/api/studio/drafts/tokens/shared/default/revert'
    : `/api/studio/drafts/tokens/${encodeURIComponent(scopeKey)}/default/revert`;
}
