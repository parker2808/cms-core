/**
 * Pure client rules for the owner's rollback and restore dialogs on /releases (S5 U4, WF-8.2). No React and no next/*:
 * the tests call these directly, and the dialogs (release-action-dialogs.ts) only wire them to the API.
 *
 * Neither action has a key, and neither may be re-sent after an unknown outcome. Both are compare-and-swap writes:
 * a channel move needs the channel revision the page read, and a restore needs the draft-set checksum the page read.
 * A successful write changes that value, so the same request would be refused as stale. A refusal after an unknown
 * outcome therefore says an earlier attempt may have happened, and the owner reloads before acting again. A reload
 * (fresh server data) is the only thing that lifts the lock; the dialog never offers a blind second send.
 */

import type { ActionProblem } from './review-actions.ts';
import type { StudioClientResult } from './studio-csrf.ts';

// ---- View types (built on the server, src/server/releases/release-actions-screen.ts) ---------------------------------

export type RollbackOptionView = {
  /** `projectKey/channelName`: project keys and channel names hold no slash, so the value is unambiguous. */
  value: string;
  /** "lil-p production". */
  label: string;
  /** The sentence the dialog shows for this channel: where it moves from and to, and what its policy does. */
  summary: string;
  /** The channel revision the page read: the move is refused as stale when the channel has changed since. */
  revision: number;
};

export type RollbackView = {
  /** "r12". */
  targetLabel: string;
  options: readonly RollbackOptionView[];
  /** Shown instead of the trigger when no channel can be moved, or the channels could not be read. */
  unavailableText: string | null;
};

export type RestoreLineView = {
  /** "Shared" or the project key. */
  scope: string;
  /** "Overwritten with the r12 values" or "Emptied: r12 holds no values for it". */
  effect: string;
  /** Names the restore drops from this scope's document, or null. */
  dropped: string | null;
};

export type RestoreView = {
  targetLabel: string;
  lines: readonly RestoreLineView[];
  /** The archived projects that are not restored, as text, or null when there are none. */
  archivedText: string | null;
  /** The checksum restore sends. Null when the drafts could not be read: restore is then unavailable. */
  expectedDraftSetChecksum: string | null;
  unavailableText: string | null;
};

export type OwnerActionsView = { rollback: RollbackView; restore: RestoreView };

// ---- Requests --------------------------------------------------------------------------------------------------------

/** The move route for one channel. Both segments are encoded; the route checks the shape itself. */
export function rollbackPath(projectKey: string, channelName: string): `/api/studio/${string}` {
  return `/api/studio/projects/${encodeURIComponent(projectKey)}/channels/${encodeURIComponent(channelName)}/move`;
}

export function rollbackBody(input: { toReleaseId: string; expectedRevision: number }): {
  toReleaseId: string;
  reason: 'rollback';
  expectedRevision: number;
} {
  return { toReleaseId: input.toReleaseId, reason: 'rollback', expectedRevision: input.expectedRevision };
}

export function restorePath(releaseId: string): `/api/studio/${string}` {
  return `/api/studio/releases/${encodeURIComponent(releaseId)}/restore-to-draft`;
}

export function restoreBody(expectedDraftSetChecksum: string): { expectedDraftSetChecksum: string } {
  return { expectedDraftSetChecksum };
}

/** Splits a rollback option value back into its project key and channel name. Null for anything else. */
export function parseRollbackValue(value: string): { projectKey: string; channelName: string } | null {
  const slash = value.indexOf('/');
  if (slash <= 0 || slash === value.length - 1) return null;
  return { projectKey: value.slice(0, slash), channelName: value.slice(slash + 1) };
}

// ---- Copy ------------------------------------------------------------------------------------------------------------

export const ROLLBACK_COPY = {
  unauthorized: 'Your session has ended. Sign in again. Nothing was moved.',
  csrf: 'Your page is out of date. Reload the page and try again. Nothing was moved.',
  forbidden: 'You do not have permission to move a channel. Nothing was moved.',
  notFound: 'That channel is no longer listed. Reload the page to see the current channels. Nothing was moved.',
  stale: 'Nothing was moved. This channel changed after the page loaded. Reload the page and check it again.',
  archived: 'Nothing was moved. The project was archived after the page loaded.',
  invalid: 'Nothing was moved. The server did not accept the request. Reload the page and try again.',
  unknown:
    'Could not confirm whether the channel moved. Reload this page and check its channels before you act again.',
  afterUnknown:
    'This request was refused. An earlier attempt may have moved the channel, so reload this page and check its channels before you act again.',
} as const;

export const RESTORE_COPY = {
  unauthorized: 'Your session has ended. Sign in again. Nothing was restored.',
  csrf: 'Your page is out of date. Reload the page and try again. Nothing was restored.',
  forbidden: 'You do not have permission to restore drafts. Nothing was restored.',
  notFound: 'That release could not be found. Reload the page. Nothing was restored.',
  stale:
    'Nothing was restored. The drafts or a live channel changed after the page loaded. Reload the page and check it again.',
  invalid: 'Nothing was restored. The server did not accept the request. Reload the page and try again.',
  unknown:
    'Could not confirm whether the drafts were restored. Reload this page and check Review before you act again.',
  afterUnknown:
    'This request was refused. An earlier attempt may have restored the drafts, so reload this page and check Review before you act again.',
} as const;

/** The line shown after a channel move succeeds. An unchanged channel says so rather than claiming a move. */
export function rollbackDoneText(input: { label: string; targetLabel: string; changed: boolean }): string {
  if (!input.changed) return `No change: ${input.label} already points at ${input.targetLabel}.`;
  return `Moved ${input.label} to ${input.targetLabel}. Nothing was published.`;
}

/** The line shown after a restore succeeds: the drafts written, the names dropped and the archived projects skipped. */
export function restoreDoneText(input: {
  targetLabel: string;
  changed: number;
  dropped: ReadonlyArray<{ scope: string; orphans: readonly string[]; invalid: readonly string[] }>;
  skippedArchived: readonly string[];
}): string {
  const drafts =
    input.changed === 0
      ? `No draft changed: every non-archived draft already matches ${input.targetLabel}.`
      : `Restored ${input.targetLabel} to drafts: ${input.changed} ${input.changed === 1 ? 'draft' : 'drafts'} changed.`;
  const dropped = input.dropped
    .filter((row) => row.orphans.length > 0 || row.invalid.length > 0)
    .map((row) => `${row.scope}: ${[...row.orphans, ...row.invalid].join(', ')}`);
  const parts = [drafts];
  if (dropped.length > 0) parts.push(`Names not carried over: ${dropped.join('; ')}.`);
  if (input.skippedArchived.length > 0) parts.push(`Archived, not restored: ${input.skippedArchived.join(', ')}.`);
  parts.push('Nothing was published.');
  return parts.join(' ');
}

// ---- Replies ---------------------------------------------------------------------------------------------------------

export type ActionReply<T> = { ok: true; value: T } | { ok: false; problem: ActionProblem };

function problem(message: string, options: Partial<Omit<ActionProblem, 'message'>> = {}): ActionProblem {
  return { message, signIn: options.signIn ?? false, stale: options.stale ?? false, unknown: options.unknown ?? false };
}

type Failure = { code: string; status?: number; reason?: string };

/**
 * A refusal, or an unknown outcome. Only the named refusals say nothing happened. After an unknown outcome the copy
 * changes to say an earlier attempt may have happened; stale and sign-in flags are kept so the right control shows.
 */
function refusal(
  failure: { message: string; signIn?: boolean; stale?: boolean },
  priorUnknown: boolean,
  afterUnknown: string,
): ActionProblem {
  return problem(priorUnknown ? afterUnknown : failure.message, { signIn: failure.signIn, stale: failure.stale });
}

function unknownOutcome(message: string): ActionProblem {
  return problem(message, { unknown: true });
}

/** Maps a failed channel move. Busy, a 5xx, a network failure and any unknown status are unknown outcomes. */
function moveFailure(error: Failure, priorUnknown: boolean): ActionProblem {
  const { code, status, reason } = error;
  if (code === 'UNAUTHORIZED') return refusal({ message: ROLLBACK_COPY.unauthorized, signIn: true }, priorUnknown, ROLLBACK_COPY.afterUnknown);
  if (code === 'CSRF_INVALID') return refusal({ message: ROLLBACK_COPY.csrf }, priorUnknown, ROLLBACK_COPY.afterUnknown);
  if (code === 'FORBIDDEN') return refusal({ message: ROLLBACK_COPY.forbidden }, priorUnknown, ROLLBACK_COPY.afterUnknown);
  if (code === 'NOT_FOUND') return refusal({ message: ROLLBACK_COPY.notFound }, priorUnknown, ROLLBACK_COPY.afterUnknown);
  if (code === 'CONFLICT' && reason === 'stale') {
    return refusal({ message: ROLLBACK_COPY.stale, stale: true }, priorUnknown, ROLLBACK_COPY.afterUnknown);
  }
  if (code === 'CONFLICT' && reason === 'project_archived') {
    return refusal({ message: ROLLBACK_COPY.archived }, priorUnknown, ROLLBACK_COPY.afterUnknown);
  }
  if (code === 'VALIDATION_ERROR' || status === 422) {
    return refusal({ message: ROLLBACK_COPY.invalid }, priorUnknown, ROLLBACK_COPY.afterUnknown);
  }
  return unknownOutcome(ROLLBACK_COPY.unknown);
}

/** Maps a failed restore. Busy, a 5xx, a network failure and any unknown status are unknown outcomes. */
function restoreFailure(error: Failure, priorUnknown: boolean): ActionProblem {
  const { code, status, reason } = error;
  if (code === 'UNAUTHORIZED') return refusal({ message: RESTORE_COPY.unauthorized, signIn: true }, priorUnknown, RESTORE_COPY.afterUnknown);
  if (code === 'CSRF_INVALID') return refusal({ message: RESTORE_COPY.csrf }, priorUnknown, RESTORE_COPY.afterUnknown);
  if (code === 'FORBIDDEN') return refusal({ message: RESTORE_COPY.forbidden }, priorUnknown, RESTORE_COPY.afterUnknown);
  if (code === 'NOT_FOUND') return refusal({ message: RESTORE_COPY.notFound }, priorUnknown, RESTORE_COPY.afterUnknown);
  if (code === 'CONFLICT' && reason === 'stale') {
    return refusal({ message: RESTORE_COPY.stale, stale: true }, priorUnknown, RESTORE_COPY.afterUnknown);
  }
  if (code === 'VALIDATION_ERROR' || status === 422) {
    return refusal({ message: RESTORE_COPY.invalid }, priorUnknown, RESTORE_COPY.afterUnknown);
  }
  return unknownOutcome(RESTORE_COPY.unknown);
}

/** Reads a channel move reply. Only a 200 with the name, revision and changed flag is success; anything else is unknown. */
export function readRollbackReply(
  result: StudioClientResult<unknown>,
  options: { priorUnknown?: boolean } = {},
): ActionReply<{ name: string; revision: number; changed: boolean }> {
  const priorUnknown = options.priorUnknown === true;
  if (!result.ok) return { ok: false, problem: moveFailure(result.error, priorUnknown) };
  const data = result.data as { name?: unknown; revision?: unknown; changed?: unknown } | null;
  if (
    typeof data !== 'object' ||
    data === null ||
    typeof data.name !== 'string' ||
    typeof data.revision !== 'number' ||
    !Number.isInteger(data.revision) ||
    typeof data.changed !== 'boolean'
  ) {
    return { ok: false, problem: unknownOutcome(ROLLBACK_COPY.unknown) };
  }
  return { ok: true, value: { name: data.name, revision: data.revision, changed: data.changed } };
}

export type RestoreDoneValue = {
  seq: number;
  changed: number;
  dropped: Array<{ scope: string; orphans: string[]; invalid: string[] }>;
  skippedArchived: string[];
};

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** Reads a restore reply. Only a 200 with the full result is success; a reply without it is unknown. */
export function readRestoreReply(
  result: StudioClientResult<unknown>,
  options: { priorUnknown?: boolean } = {},
): ActionReply<RestoreDoneValue> {
  const priorUnknown = options.priorUnknown === true;
  if (!result.ok) return { ok: false, problem: restoreFailure(result.error, priorUnknown) };
  const data = result.data as Partial<RestoreDoneValue> | null;
  if (
    typeof data !== 'object' ||
    data === null ||
    typeof data.seq !== 'number' ||
    !Number.isInteger(data.seq) ||
    typeof data.changed !== 'number' ||
    !Number.isInteger(data.changed) ||
    data.changed < 0 ||
    !Array.isArray(data.dropped) ||
    !isStringArray(data.skippedArchived)
  ) {
    return { ok: false, problem: unknownOutcome(RESTORE_COPY.unknown) };
  }
  const dropped = data.dropped.map((row) => ({
    scope: String((row as { scope?: unknown }).scope),
    orphans: isStringArray((row as { orphans?: unknown }).orphans) ? (row as { orphans: string[] }).orphans : [],
    invalid: isStringArray((row as { invalid?: unknown }).invalid) ? (row as { invalid: string[] }).invalid : [],
  }));
  return { ok: true, value: { seq: data.seq, changed: data.changed, dropped, skippedArchived: data.skippedArchived } };
}

// ---- Held outcome and locks ----------------------------------------------------------------------------------------

/** The outcome the owner actions section holds above its controls, so it survives the refresh that follows. */
export type HeldOutcome = { text: string; alert: boolean };

export type OwnerActionsState = { held: HeldOutcome | null; priorUnknown: boolean };

export const OWNER_ACTIONS_INITIAL: OwnerActionsState = { held: null, priorUnknown: false };

export type OwnerActionEvent =
  | { type: 'done'; text: string }
  | { type: 'unknown'; text: string }
  | { type: 'refused'; text: string }
  | { type: 'reloaded' };

/**
 * done clears the lock; unknown sets it (no send until a reload); a refusal shows its text and keeps whatever lock there
 * is; reloaded (fresh server data arrived) lifts the lock and clears the held text, which told the owner to reload. A
 * held text otherwise stays until the next action replaces it.
 */
export function ownerActionAfter(state: OwnerActionsState, event: OwnerActionEvent): OwnerActionsState {
  switch (event.type) {
    case 'done':
      return { held: { text: event.text, alert: false }, priorUnknown: false };
    case 'unknown':
      return { held: { text: event.text, alert: true }, priorUnknown: true };
    case 'refused':
      return { held: { text: event.text, alert: true }, priorUnknown: state.priorUnknown };
    case 'reloaded':
      return { held: null, priorUnknown: false };
  }
}

/** The control that acted, which takes focus when the refreshed page is in place. */
export type ActedControl = 'rollback' | 'restore';

/**
 * Where focus goes after the page refreshes following an action: the control that acted, when it is still in the
 * page, otherwise the section heading. Focus never falls to the other control: after a restore it stays on restore.
 */
export function focusAfterChange(input: {
  acted: ActedControl;
  rollbackInPage: boolean;
  restoreInPage: boolean;
}): ActedControl | 'heading' {
  const inPage = input.acted === 'rollback' ? input.rollbackInPage : input.restoreInPage;
  return inPage ? input.acted : 'heading';
}

/**
 * Confirm is on only with a choice, when no request is pending, when no earlier outcome is unknown (the page must be
 * reloaded first), and after no refusal that a reload must settle (stale).
 */
export function actionConfirmEnabled(input: {
  sending: boolean;
  problem: ActionProblem | null;
  priorUnknown: boolean;
  hasChoice: boolean;
}): boolean {
  return (
    !input.sending &&
    input.hasChoice &&
    !input.priorUnknown &&
    input.problem?.unknown !== true &&
    input.problem?.stale !== true
  );
}

/** The dialog offers a reload instead of a send when the outcome is unknown, or the page is stale or locked. */
export function actionNeedsReload(input: { problem: ActionProblem | null; priorUnknown: boolean }): boolean {
  return input.priorUnknown || input.problem?.unknown === true || input.problem?.stale === true;
}
