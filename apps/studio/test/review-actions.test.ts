import assert from 'node:assert/strict';
import { test } from 'node:test';

import { channelsSentence } from '../src/client/publish-dialog.ts';
import {
  bodyFingerprint,
  closeDecision,
  confirmEnabled,
  dialogAfter,
  type DialogPhase,
  keyFor,
  notesProblem,
  PUBLISH_NOTES_MAX_CHARS,
  PUBLISH_PATH,
  publishBody,
  publishedNotice,
  readPublishReply,
  readRevertReply,
  revertedNotice,
  revertPath,
} from '../src/client/review-actions.ts';

// S5 U2: the pure rules of the review actions. The publish key, the dialog state machine, and each reply reader.
// Unknown outcomes are never read as refusals; only the named refusals say nothing was written.

const CHECKSUM = 'a1'.repeat(32);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function fail(code: string, extra: { status?: number; reason?: string } = {}) {
  return { ok: false as const, error: { code, ...extra } };
}

test('publish body: blank or absent notes send the same body; notes are trimmed', () => {
  const none = publishBody({ draftSetChecksum: CHECKSUM, notes: '' });
  const blank = publishBody({ draftSetChecksum: CHECKSUM, notes: '   ' });
  assert.deepEqual(none, { draftSetChecksum: CHECKSUM });
  assert.equal(bodyFingerprint(none), bodyFingerprint(blank));
  assert.deepEqual(publishBody({ draftSetChecksum: CHECKSUM, notes: '  First  ' }), {
    draftSetChecksum: CHECKSUM,
    notes: 'First',
  });
});

test('keyFor: the same body keeps its key; a changed body gets a new one; make runs only when needed', () => {
  let made = 0;
  const make = () => `key-${++made}`;
  const first = keyFor(null, bodyFingerprint({ draftSetChecksum: CHECKSUM }), make);
  assert.equal(first.key, 'key-1');
  const again = keyFor(first, bodyFingerprint({ draftSetChecksum: CHECKSUM }), make);
  assert.equal(again.key, 'key-1', 'a retry of the same body reuses its key');
  const changedNotes = keyFor(again, bodyFingerprint({ draftSetChecksum: CHECKSUM, notes: 'x' }), make);
  assert.equal(changedNotes.key, 'key-2', 'edited notes make a new key');
  const changedChecksum = keyFor(changedNotes, bodyFingerprint({ draftSetChecksum: 'b2'.repeat(32), notes: 'x' }), make);
  assert.equal(changedChecksum.key, 'key-3', 'a new checksum makes a new key');
  assert.equal(made, 3);
});

test('keys the browser makes are lowercase UUIDs, the only shape the server accepts', () => {
  for (let index = 0; index < 5; index += 1) {
    assert.match(globalThis.crypto.randomUUID(), UUID_RE);
  }
});

test('notes: the limit counts characters, not UTF-16 units, as the server schema does', () => {
  assert.equal(notesProblem('a'.repeat(PUBLISH_NOTES_MAX_CHARS)), null);
  assert.match(notesProblem('a'.repeat(PUBLISH_NOTES_MAX_CHARS + 1)) ?? '', /longer than 2000 characters/);
  // One emoji is one character but two UTF-16 units: 2000 of them are within the limit.
  assert.equal(notesProblem('😀'.repeat(PUBLISH_NOTES_MAX_CHARS)), null);
  assert.notEqual(notesProblem('😀'.repeat(PUBLISH_NOTES_MAX_CHARS + 1)), null);
});

test('dialog: open, send, failure, edit clears the problem, and a second send while sending is ignored', () => {
  let phase: DialogPhase<number> = { kind: 'closed' };
  phase = dialogAfter(phase, { type: 'open' });
  assert.deepEqual(phase, { kind: 'open', problem: null });
  phase = dialogAfter(phase, { type: 'send' });
  assert.deepEqual(phase, { kind: 'sending' });
  assert.deepEqual(dialogAfter(phase, { type: 'send' }), phase, 'no second send while sending');
  const problem = { message: 'm', signIn: false, stale: true, unknown: false };
  phase = dialogAfter(phase, { type: 'failed', problem });
  assert.deepEqual(phase, { kind: 'open', problem });
  assert.deepEqual(dialogAfter(phase, { type: 'edit' }), { kind: 'open', problem: null });
});

test('dialog: a close while sending is refused; done closes the dialog with the value', () => {
  const sending: DialogPhase<number> = { kind: 'sending' };
  assert.deepEqual(dialogAfter(sending, { type: 'close' }), sending);
  assert.deepEqual(dialogAfter({ kind: 'open', problem: null }, { type: 'close' }), { kind: 'closed' });
  assert.deepEqual(dialogAfter(sending, { type: 'done', value: 13 }), { kind: 'done', value: 13 });
});

test('dialog: an event that does not fit the phase changes nothing', () => {
  assert.deepEqual(dialogAfter({ kind: 'closed' }, { type: 'send' }), { kind: 'closed' });
  assert.deepEqual(dialogAfter({ kind: 'closed' }, { type: 'failed', problem: { message: 'm', signIn: false, stale: false, unknown: true } }), { kind: 'closed' });
  assert.deepEqual(dialogAfter({ kind: 'open', problem: null }, { type: 'done', value: 1 }), { kind: 'open', problem: null });
});

test('closeDecision: pending reopens, otherwise the dialog closes', () => {
  assert.equal(closeDecision(true), 'reopen');
  assert.equal(closeDecision(false), 'close');
});

test('confirmEnabled: off while sending, after an unknown revert, or when blocked; on otherwise', () => {
  assert.equal(confirmEnabled({ sending: false, problem: null, blocked: false }), true);
  assert.equal(confirmEnabled({ sending: true, problem: null, blocked: false }), false);
  assert.equal(confirmEnabled({ sending: false, problem: null, blocked: true }), false);
  const unknown = { message: 'm', signIn: false, stale: false, unknown: true };
  assert.equal(confirmEnabled({ sending: false, problem: unknown, blocked: false }), false);
  const refused = { message: 'm', signIn: false, stale: true, unknown: false };
  assert.equal(confirmEnabled({ sending: false, problem: refused, blocked: false }), true, 'a clear refusal may be sent again');
});

test('publish reply: a 201 with an id and seq is success', () => {
  assert.deepEqual(readPublishReply({ ok: true, data: { id: 'rel-13', seq: 13 } }), { ok: true, id: 'rel-13', seq: 13 });
  assert.equal(publishedNotice(13), 'Published r13.');
});

test('publish reply: a 2xx that is not a release is an unknown outcome, never a success', () => {
  for (const data of [null, {}, { id: 'x' }, { id: 1, seq: 2 }, { id: 'x', seq: 1.5 }]) {
    const reply = readPublishReply({ ok: true, data });
    assert.equal(reply.ok, false);
    if (!reply.ok) assert.equal(reply.problem.unknown, true, JSON.stringify(data));
  }
});

test('publish reply: a stale draft or channel is a clear refusal that names nothing was published', () => {
  const reply = readPublishReply(fail('CONFLICT', { status: 409, reason: 'stale' }));
  assert.equal(reply.ok, false);
  if (!reply.ok) {
    assert.equal(reply.problem.stale, true);
    assert.equal(reply.problem.unknown, false);
    assert.match(reply.problem.message, /^Nothing was published\./);
    assert.match(reply.problem.message, /Reload the review/);
    assert.equal(reply.newKey, false);
  }
});

test('publish reply: busy is an unknown outcome that tells the owner to publish again with the same request', () => {
  const reply = readPublishReply(fail('CONFLICT', { status: 409, reason: 'busy' }));
  assert.equal(reply.ok, false);
  if (!reply.ok) {
    assert.equal(reply.problem.unknown, true);
    assert.doesNotMatch(reply.problem.message, /Nothing was/);
    assert.match(reply.problem.message, /Could not confirm whether the release was created/);
    assert.match(reply.problem.message, /creates at most one release/);
  }
});

test('publish reply: each named 422 has its own truthful message; idempotency_mismatch makes a new key next time', () => {
  const noChanges = readPublishReply(fail('VALIDATION_ERROR', { status: 422, reason: 'no_changes' }));
  const checks = readPublishReply(fail('VALIDATION_ERROR', { status: 422, reason: 'checks_failed' }));
  const mismatch = readPublishReply(fail('VALIDATION_ERROR', { status: 422, reason: 'idempotency_mismatch' }));
  assert.equal(noChanges.ok, false);
  assert.equal(checks.ok, false);
  assert.equal(mismatch.ok, false);
  if (!noChanges.ok && !checks.ok && !mismatch.ok) {
    assert.match(noChanges.problem.message, /No draft differs/);
    assert.match(checks.problem.message, /blocking check fails/);
    assert.match(mismatch.problem.message, /does not match an earlier attempt/);
    assert.equal(noChanges.newKey, false);
    assert.equal(checks.newKey, false);
    assert.equal(mismatch.newKey, true);
    for (const reply of [noChanges, checks, mismatch]) assert.equal(reply.problem.unknown, false);
  }
});

test('publish reply: a body validation 422 with NO reason is still a refusal (it does not depend on invalid_body)', () => {
  const reply = readPublishReply(fail('VALIDATION_ERROR', { status: 422 }));
  assert.equal(reply.ok, false);
  if (!reply.ok) {
    assert.equal(reply.problem.unknown, false);
    assert.match(reply.problem.message, /^Nothing was published\. The server did not accept the request/);
  }
  const named = readPublishReply(fail('VALIDATION_ERROR', { status: 422, reason: 'invalid_body' }));
  if (!named.ok) assert.equal(named.problem.unknown, false);
});

test('publish reply: session, CSRF and permission refusals say nothing was published; sign-in is offered', () => {
  const unauthorized = readPublishReply(fail('UNAUTHORIZED', { status: 401 }));
  const csrf = readPublishReply(fail('CSRF_INVALID', { status: 403 }));
  const forbidden = readPublishReply(fail('FORBIDDEN', { status: 403 }));
  if (unauthorized.ok || csrf.ok || forbidden.ok) assert.fail('expected refusals');
  assert.equal(unauthorized.problem.signIn, true);
  for (const reply of [unauthorized, csrf, forbidden]) {
    assert.equal(reply.problem.unknown, false);
    assert.match(reply.problem.message, /Nothing was published/);
  }
});

test('publish reply: a network failure, a 5xx, an unknown code or a status with no body is an unknown outcome', () => {
  for (const result of [fail('UNAVAILABLE', { status: 500 }), fail('UNAVAILABLE'), fail('SOMETHING_NEW', { status: 418 })]) {
    const reply = readPublishReply(result);
    assert.equal(reply.ok, false);
    if (!reply.ok) {
      assert.equal(reply.problem.unknown, true);
      assert.doesNotMatch(reply.problem.message, /Nothing was published/);
    }
  }
});

test('publish path is the one collection route; the checksum never appears in a message', () => {
  assert.equal(PUBLISH_PATH, '/api/studio/releases');
  const reply = readPublishReply(fail('CONFLICT', { status: 409, reason: 'stale' }));
  if (!reply.ok) assert.doesNotMatch(reply.problem.message, new RegExp(CHECKSUM));
});

test('revert reply: a reply with a revision and a changed flag is success, with the notice naming the draft', () => {
  const reply = readRevertReply({ ok: true, data: { scope: 'shared', revision: 4, changed: true } });
  assert.deepEqual(reply, { ok: true, value: { revision: 4, changed: true } });
  if (reply.ok) {
    assert.equal(
      revertedNotice({ item: 'tokens/default', scope: 'Shared', result: reply.value }),
      'Reverted tokens/default in Shared. Draft r4.',
    );
  }
});

test('revert notice: an unchanged draft says it already matches, instead of claiming a change', () => {
  assert.equal(
    revertedNotice({ item: 'tokens/default', scope: 'lil-p', result: { revision: 2, changed: false } }),
    'No change: the draft for tokens/default in lil-p already matches the latest release. Draft r2.',
  );
});

test('revert reply: stale, archived, no release and not found are refusals with fixed copy', () => {
  const stale = readRevertReply(fail('CONFLICT', { status: 409, reason: 'stale' }));
  const archived = readRevertReply(fail('CONFLICT', { status: 409, reason: 'project_archived' }));
  const noRelease = readRevertReply(fail('VALIDATION_ERROR', { status: 422, reason: 'no_release' }));
  const notFound = readRevertReply(fail('NOT_FOUND', { status: 404 }));
  for (const reply of [stale, archived, noRelease, notFound]) {
    assert.equal(reply.ok, false);
    if (!reply.ok) {
      assert.equal(reply.problem.unknown, false);
      assert.match(reply.problem.message, /Nothing was reverted|no release to revert to/);
    }
  }
  if (!stale.ok) assert.equal(stale.problem.stale, true);
});

test('revert reply: busy, a 5xx, a thrown request and a malformed success are unknown; the copy says reload first', () => {
  for (const result of [
    fail('CONFLICT', { status: 409, reason: 'busy' }),
    fail('UNAVAILABLE', { status: 500 }),
    { ok: true as const, data: { revision: 'x' } },
  ]) {
    const reply = readRevertReply(result);
    assert.equal(reply.ok, false);
    if (!reply.ok) {
      assert.equal(reply.problem.unknown, true);
      assert.match(reply.problem.message, /Could not confirm whether the revert was saved/);
      assert.match(reply.problem.message, /Reload the review/);
    }
  }
});

test('revert path: the shared layer, and a project key encoded as one segment', () => {
  assert.equal(revertPath(null), '/api/studio/drafts/tokens/shared/default/revert');
  assert.equal(revertPath('lil-p'), '/api/studio/drafts/tokens/lil-p/default/revert');
  assert.equal(revertPath('a/b'), '/api/studio/drafts/tokens/a%2Fb/default/revert');
});

test('channels sentence: names the release when channels move, and says none moves otherwise', () => {
  assert.equal(channelsSentence(['lil-p production'], 13), 'It moves these live channels to r13:');
  assert.equal(channelsSentence([], 13), 'No live channel is on the latest pointer, so no channel moves.');
});
