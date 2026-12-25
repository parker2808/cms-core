import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  dialogProblemFor,
  EMPTY_PUBLISH_MEMORY,
  memoryAfter,
  notesLocked,
  planSend,
  publishDialogActionsFor,
  type PublishMemory,
  SAME_REQUEST_LABEL,
  shownNotes,
  statusText,
} from '../src/client/publish-memory.ts';
import { bodyFingerprint, PUBLISH_COPY, readPublishReply } from '../src/client/review-actions.ts';

// S5 U2, second review: the publish dialog's one pending record and every transition of it. The dialog runs these same
// functions (publish-dialog.ts useReducer(memoryAfter), planSend, notesLocked, shownNotes, dialogProblemFor, statusText).

const C1 = 'a1'.repeat(32);
const C2 = 'b2'.repeat(32);

function fail(code: string, extra: { status?: number; reason?: string } = {}) {
  return { ok: false as const, error: { code, ...extra } };
}

function keys(): () => string {
  let made = 0;
  return () => `key-${++made}`;
}

/** An attempt whose outcome is unknown: the record it leaves behind, as the dialog builds it. */
function unknownAttempt(notes: string, checksum: string): { memory: PublishMemory; sentKey: string; sentBody: string } {
  const plan = planSend({ memory: EMPTY_PUBLISH_MEMORY, draftSetChecksum: checksum, notes, held: null, make: keys() });
  const memory = memoryAfter(EMPTY_PUBLISH_MEMORY, { type: 'unknown', sent: plan.sent });
  return { memory, sentKey: plan.keyState.key, sentBody: bodyFingerprint(plan.body) };
}

test('unknown, then reopen and send: the notes are the sent ones and read-only, and the send is the same key and the same body', () => {
  const { memory, sentKey, sentBody } = unknownAttempt('Ship the new tone', C1);
  // Closed and reopened against the same review (same checksum): the record stays.
  const reopened = memoryAfter(memory, { type: 'review', draftSetChecksum: C1 });
  assert.equal(reopened, memory, 'the same checksum leaves the record as it was');
  assert.equal(notesLocked(reopened), true);
  assert.equal(shownNotes(reopened, 'typed by the owner'), 'Ship the new tone');
  // The send: exactly the record's key and body, even though the owner's notes differ from what was sent.
  let made = 0;
  const send = planSend({
    memory: reopened,
    draftSetChecksum: C1,
    notes: 'typed by the owner',
    held: null,
    make: () => {
      made += 1;
      return 'a-new-key';
    },
  });
  assert.equal(send.keyState.key, sentKey, 'the same key');
  assert.equal(bodyFingerprint(send.body), sentBody, 'the same body');
  assert.equal(made, 0, 'no new key is made for the same request');
  // A send that is unknown again keeps the same record.
  assert.deepEqual(memoryAfter(reopened, { type: 'unknown', sent: send.sent }).pending, memory.pending);
  // The dialog shows the unknown outcome, and the outside line offers the same request again.
  assert.equal(dialogProblemFor(reopened)?.unknown, true);
  assert.match(statusText(reopened, ''), /Send the same request again/);
  assert.equal(SAME_REQUEST_LABEL, 'Send the same request again');
});

test('unknown, then the drafts changed: the record and its notes are dropped, the owner is told to check Release history, and no same request is offered', () => {
  const { memory } = unknownAttempt('Ship the new tone', C1);
  const dropped = memoryAfter(memory, { type: 'review', draftSetChecksum: C2 });
  assert.equal(dropped.pending, null, 'the record is gone');
  assert.equal(dropped.dropped, true);
  assert.equal(notesLocked(dropped), false, 'the owner may edit the notes again');
  assert.equal(shownNotes(dropped, 'typed by the owner'), 'typed by the owner', 'the old notes are not shown');
  const outside = statusText(dropped, '');
  assert.match(outside, /Check Release history before you publish again/);
  assert.doesNotMatch(outside, /same request/);
  assert.doesNotMatch(dialogProblemFor(dropped)?.message ?? '', /same request/);
  // A send after the drop is a new body with the current checksum and a new key, never the old body.
  const send = planSend({
    memory: dropped,
    draftSetChecksum: C2,
    notes: 'typed by the owner',
    held: null,
    make: () => 'fresh-key',
  });
  assert.equal(send.keyState.key, 'fresh-key');
  assert.equal(send.body.draftSetChecksum, C2);
  // A later unknown outcome for the new body starts a new record, and clears the drop.
  const again = memoryAfter(dropped, { type: 'unknown', sent: send.sent });
  assert.equal(again.dropped, false);
  assert.deepEqual(again.pending, send.sent);
});

test('unknown, then a refusal of the retry: the record is unchanged, the wording says an earlier attempt may have published, and outside never says same request', () => {
  const { memory, sentKey } = unknownAttempt('Ship the new tone', C1);
  const reply = readPublishReply(fail('CONFLICT', { status: 409, reason: 'stale' }), { priorUnknown: memory.pending !== null });
  assert.equal(reply.ok, false);
  if (!reply.ok) {
    assert.match(reply.problem.message, /earlier attempt may have published a release/);
    assert.doesNotMatch(reply.problem.message, /Nothing was published/);
  }
  const refused = memoryAfter(memory, { type: 'refused' });
  assert.deepEqual(refused.pending, memory.pending, 'the record is unchanged by a refusal');
  assert.equal(refused.refusedRetry, true);
  assert.equal(dialogProblemFor(refused)?.message, PUBLISH_COPY.afterUnknown);
  const outside = statusText(refused, '');
  assert.equal(outside, PUBLISH_COPY.afterUnknown);
  assert.doesNotMatch(outside, /same request/);
  // The record still names the same key and body if the owner sends it again.
  const retry = planSend({ memory: refused, draftSetChecksum: C1, notes: 'typed by the owner', held: null, make: () => 'nope' });
  assert.equal(retry.keyState.key, sentKey);
});

test('a stale refusal with no record offers only a reload; the same request is withheld, as the same body would be refused again', () => {
  const stale = readPublishReply(fail('CONFLICT', { status: 409, reason: 'stale' }));
  if (stale.ok) assert.fail('expected a refusal');
  assert.deepEqual(publishDialogActionsFor({ problem: stale.problem, memory: EMPTY_PUBLISH_MEMORY }), { reload: true, send: false });
});

test('an unknown outcome offers the same request and no reload; a stale refusal with a record keeps the record (same request only)', () => {
  const { memory } = unknownAttempt('Ship the new tone', C1);
  assert.deepEqual(publishDialogActionsFor({ problem: dialogProblemFor(memory), memory }), { reload: false, send: true });
  assert.deepEqual(
    publishDialogActionsFor({ problem: { message: 'stale', signIn: false, stale: true, unknown: false }, memory }),
    { reload: false, send: true },
  );
});

test('after a refused retry both "Reload the review" and "Send the same request again" are offered: a reload alone could leave the owner stuck', () => {
  // The reviewer's P2: a refused CSRF or sign-in retry is settled only by sending the same key again. Reload must not replace it.
  const { memory } = unknownAttempt('Ship the new tone', C1);
  const refused = memoryAfter(memory, { type: 'refused' });
  assert.deepEqual(publishDialogActionsFor({ problem: dialogProblemFor(refused), memory: refused }), { reload: true, send: true });
  // The same request is still the only body the record sends, so offering it is safe.
  const sent = planSend({ memory: refused, draftSetChecksum: C1, notes: 'typed by the owner', held: null, make: () => 'nope' });
  assert.equal(sent.keyState.key, memory.pending?.key);
});

test('a refusal with no record changes nothing: the plain refusal is shown by the dialog, and the memory is the same object', () => {
  assert.equal(memoryAfter(EMPTY_PUBLISH_MEMORY, { type: 'refused' }), EMPTY_PUBLISH_MEMORY);
});

test('unknown, then success: everything is cleared, and the next publish is a new request with the owner notes', () => {
  const { memory } = unknownAttempt('Ship the new tone', C1);
  const done = memoryAfter(memory, { type: 'success' });
  assert.deepEqual(done, EMPTY_PUBLISH_MEMORY);
  assert.equal(notesLocked(done), false);
  assert.equal(dialogProblemFor(done), null);
  assert.equal(statusText(done, 'Published r13.'), 'Published r13.');
  const next = planSend({ memory: done, draftSetChecksum: C2, notes: 'a new release', held: null, make: () => 'k-next' });
  assert.equal(next.keyState.key, 'k-next');
  assert.equal(next.body.notes, 'a new release');
});

test('a drop clears by a later success too, so the warning does not outlive the next publish', () => {
  const { memory } = unknownAttempt('Ship the new tone', C1);
  const dropped = memoryAfter(memory, { type: 'review', draftSetChecksum: C2 });
  assert.equal(dropped.dropped, true);
  assert.deepEqual(memoryAfter(dropped, { type: 'success' }), EMPTY_PUBLISH_MEMORY);
});

test('a review checksum change with no record leaves the memory alone', () => {
  assert.equal(memoryAfter(EMPTY_PUBLISH_MEMORY, { type: 'review', draftSetChecksum: C2 }), EMPTY_PUBLISH_MEMORY);
});

test('with no record the owner notes and the held key of the body are used, and the same body keeps its key', () => {
  let made = 0;
  const make = () => `k-${++made}`;
  const first = planSend({ memory: EMPTY_PUBLISH_MEMORY, draftSetChecksum: C1, notes: 'one', held: null, make });
  const again = planSend({ memory: EMPTY_PUBLISH_MEMORY, draftSetChecksum: C1, notes: 'one', held: first.keyState, make });
  assert.equal(again.keyState.key, first.keyState.key);
  const edited = planSend({ memory: EMPTY_PUBLISH_MEMORY, draftSetChecksum: C1, notes: 'two', held: first.keyState, make });
  assert.notEqual(edited.keyState.key, first.keyState.key, 'an edited body gets a new key');
  assert.equal(made, 2);
});
