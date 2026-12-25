/**
 * The publish dialog's memory (S5 U2, second review). One pending record is kept when a publish outcome is unknown: the
 * key, the notes and the checksum that were sent. It changes only through memoryAfter, the reducer the dialog runs every
 * event through (useReducer in publish-dialog.ts). planSend, notesLocked, shownNotes, dialogProblemFor and statusText read
 * the same memory, so the tests exercise the code the component uses. No React and no next/*.
 *
 * Transitions:
 *   unknown                                   -> the record is the one sent; refusedRetry and dropped are cleared
 *   refused, with a record                    -> refusedRetry is set; the record is unchanged
 *   refused, without a record                 -> nothing changes (the dialog shows that plain refusal)
 *   success                                   -> everything is cleared
 *   review with a checksum that differs from the record's -> the record and its notes are dropped; dropped is set
 *   review with the same checksum             -> unchanged
 *
 * While a record exists the dialog shows its notes read-only and offers only the same request again (its key and body)
 * or close. Nothing else can create a second release from that outcome.
 */

import {
  type ActionProblem,
  afterUnknownProblem,
  bodyFingerprint,
  droppedPublishProblem,
  keyFor,
  type KeyState,
  type PublishBody,
  publishBody,
  unknownPublishProblem,
} from './review-actions.ts';

/** The one pending record: what the unknown attempt sent. */
export type PendingPublish = { key: string; notes: string; draftSetChecksum: string };

export type PublishMemory = {
  /** The record, or null when no publish outcome is unknown. */
  pending: PendingPublish | null;
  /** A refusal came back on a retry of the record: the earlier attempt may have published. */
  refusedRetry: boolean;
  /** The record was dropped because the drafts or channels changed: the owner is told to check Release history. */
  dropped: boolean;
};

export const EMPTY_PUBLISH_MEMORY: PublishMemory = { pending: null, refusedRetry: false, dropped: false };

export type PublishMemoryEvent =
  | { type: 'unknown'; sent: PendingPublish }
  | { type: 'refused' }
  | { type: 'success' }
  | { type: 'review'; draftSetChecksum: string };

/** The reducer. Every change of the dialog's publish memory goes through here. */
export function memoryAfter(memory: PublishMemory, event: PublishMemoryEvent): PublishMemory {
  switch (event.type) {
    case 'unknown':
      return { pending: event.sent, refusedRetry: false, dropped: false };
    case 'refused':
      return memory.pending === null ? memory : { ...memory, refusedRetry: true };
    case 'success':
      return EMPTY_PUBLISH_MEMORY;
    case 'review':
      if (memory.pending === null || memory.pending.draftSetChecksum === event.draftSetChecksum) return memory;
      return { pending: null, refusedRetry: false, dropped: true };
  }
}

/** The label of the only send a record allows. */
export const SAME_REQUEST_LABEL = 'Send the same request again';

export type SendPlan = {
  /** The body that is sent. */
  body: PublishBody;
  /** What the record would hold if this send is unknown. */
  sent: PendingPublish;
  /** The key the send uses, and the held key state to keep. */
  keyState: KeyState;
};

/**
 * What a confirm sends. While a record exists it is exactly the record's key and body (the same request again).
 * Otherwise it is the owner's notes and the publish key for that body (keyFor: the same body keeps its key).
 */
export function planSend(input: {
  memory: PublishMemory;
  draftSetChecksum: string;
  notes: string;
  held: KeyState | null;
  make: () => string;
}): SendPlan {
  const { memory } = input;
  if (memory.pending !== null) {
    const pending = memory.pending;
    const body = publishBody({ draftSetChecksum: pending.draftSetChecksum, notes: pending.notes });
    return { body, sent: pending, keyState: { fingerprint: bodyFingerprint(body), key: pending.key } };
  }
  const body = publishBody({ draftSetChecksum: input.draftSetChecksum, notes: input.notes });
  const keyState = keyFor(input.held, bodyFingerprint(body), input.make);
  return {
    body,
    sent: { key: keyState.key, notes: input.notes, draftSetChecksum: input.draftSetChecksum },
    keyState,
  };
}

/** Whether the notes are read-only: while a record exists they are the record's notes, and cannot change. */
export function notesLocked(memory: PublishMemory): boolean {
  return memory.pending !== null;
}

/** The notes the dialog shows: the record's notes while one exists, otherwise the owner's own text. */
export function shownNotes(memory: PublishMemory, notes: string): string {
  return memory.pending === null ? notes : memory.pending.notes;
}

/** The problem the dialog shows when it is opened, from the memory alone. */
export function dialogProblemFor(memory: PublishMemory): ActionProblem | null {
  if (memory.pending !== null) return memory.refusedRetry ? afterUnknownProblem() : unknownPublishProblem();
  if (memory.dropped) return droppedPublishProblem();
  return null;
}

/**
 * The two actions the dialog offers besides cancel. `reload` (the review is read again) is offered after a stale refusal
 * with no record, and after a refused retry of a record: the refusal said an earlier attempt may have published, so the
 * owner can reload and check Release history. `send` (the same request again, while a record exists, or the publish
 * itself) is withheld only after a stale refusal with no record, where the same body would be refused again. After a
 * refused retry both are offered, so the same request stays available: a reload alone could leave the owner stuck
 * with unchanged drafts (a refused CSRF or sign-in retry is only settled by sending the same key again).
 */
export function publishDialogActionsFor(input: { problem: ActionProblem | null; memory: PublishMemory }): {
  reload: boolean;
  send: boolean;
} {
  const staleWithoutRecord = input.problem?.stale === true && input.memory.pending === null;
  return { reload: input.memory.refusedRetry || staleWithoutRecord, send: !staleWithoutRecord };
}

/**
 * The line outside the dialog. It follows the record: while the record exists and no retry was refused it says the
 * same request can be sent again; after a refused retry, or once the record is dropped, it never does.
 */
export function statusText(memory: PublishMemory, notice: string): string {
  if (memory.pending !== null) return memory.refusedRetry ? afterUnknownProblem().message : unknownPublishProblem().message;
  if (memory.dropped) return droppedPublishProblem().message;
  return notice;
}
