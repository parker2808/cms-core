import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  actionConfirmEnabled,
  actionNeedsReload,
  focusAfterChange,
  OWNER_ACTIONS_INITIAL,
  ownerActionAfter,
  parseRollbackValue,
  readRestoreReply,
  readRollbackReply,
  RESTORE_COPY,
  restoreBody,
  restoreDoneText,
  restorePath,
  ROLLBACK_COPY,
  rollbackBody,
  rollbackDoneText,
  rollbackPath,
} from '../src/client/release-actions.ts';
import type { ActionProblem } from '../src/client/review-actions.ts';

// S5 U4: the pure rules of the rollback and restore dialogs. Each named refusal says nothing happened; every other
// failure, and every reply that is not the full success shape, is an unknown outcome. After an unknown outcome no
// refusal may say nothing happened, and the confirm stays off until a reload.

const ok = (data: unknown) => ({ ok: true as const, data });
const fail = (error: { code: string; status?: number; reason?: string }) => ({ ok: false as const, error });

function problemOf(reply: { ok: boolean; problem?: ActionProblem }): ActionProblem {
  assert.equal(reply.ok, false);
  assert.ok(reply.problem);
  return reply.problem;
}

test('requests: the move and restore paths encode their segments, and the bodies carry the value the page read', () => {
  assert.equal(rollbackPath('lil-p', 'production'), '/api/studio/projects/lil-p/channels/production/move');
  assert.equal(rollbackPath('a b', 'x/y'), '/api/studio/projects/a%20b/channels/x%2Fy/move');
  assert.deepEqual(rollbackBody({ toReleaseId: 'rel-12', expectedRevision: 4 }), {
    toReleaseId: 'rel-12',
    reason: 'rollback',
    expectedRevision: 4,
  });
  assert.equal(restorePath('rel-12'), '/api/studio/releases/rel-12/restore-to-draft');
  assert.deepEqual(restoreBody('a'.repeat(64)), { expectedDraftSetChecksum: 'a'.repeat(64) });
});

test('parseRollbackValue splits project/channel and refuses anything else', () => {
  assert.deepEqual(parseRollbackValue('lil-p/production'), { projectKey: 'lil-p', channelName: 'production' });
  assert.equal(parseRollbackValue('production'), null);
  assert.equal(parseRollbackValue('/production'), null);
  assert.equal(parseRollbackValue('lil-p/'), null);
  assert.equal(parseRollbackValue(''), null);
});

test('a channel move success needs the name, the integer revision and the changed flag', () => {
  const reply = readRollbackReply(ok({ name: 'production', revision: 5, changed: true }));
  assert.deepEqual(reply, { ok: true, value: { name: 'production', revision: 5, changed: true } });
  for (const bad of [
    { name: 'production', revision: 5 },
    { name: 'production', revision: 5.5, changed: true },
    { revision: 5, changed: true },
    null,
  ]) {
    const problem = problemOf(readRollbackReply(ok(bad)));
    assert.equal(problem.unknown, true, JSON.stringify(bad));
    assert.equal(problem.message, ROLLBACK_COPY.unknown);
  }
});

test('a channel move refusal names the reason and says nothing was moved', () => {
  assert.equal(problemOf(readRollbackReply(fail({ code: 'UNAUTHORIZED' }))).signIn, true);
  assert.equal(problemOf(readRollbackReply(fail({ code: 'CSRF_INVALID', status: 403 }))).message, ROLLBACK_COPY.csrf);
  assert.equal(problemOf(readRollbackReply(fail({ code: 'FORBIDDEN', status: 403 }))).message, ROLLBACK_COPY.forbidden);
  assert.equal(problemOf(readRollbackReply(fail({ code: 'NOT_FOUND', status: 404 }))).message, ROLLBACK_COPY.notFound);
  const stale = problemOf(readRollbackReply(fail({ code: 'CONFLICT', status: 409, reason: 'stale' })));
  assert.equal(stale.message, ROLLBACK_COPY.stale);
  assert.equal(stale.stale, true);
  assert.equal(problemOf(readRollbackReply(fail({ code: 'CONFLICT', status: 409, reason: 'project_archived' }))).message, ROLLBACK_COPY.archived);
  assert.equal(problemOf(readRollbackReply(fail({ code: 'VALIDATION_ERROR', status: 422, reason: 'release_not_found' }))).message, ROLLBACK_COPY.invalid);
  for (const copy of [ROLLBACK_COPY.csrf, ROLLBACK_COPY.forbidden, ROLLBACK_COPY.notFound, ROLLBACK_COPY.stale, ROLLBACK_COPY.archived, ROLLBACK_COPY.invalid]) {
    assert.match(copy, /Nothing was moved/);
  }
});

test('a channel move that may have happened is unknown: busy, server errors, network and unreadable replies', () => {
  for (const error of [
    { code: 'CONFLICT', status: 409, reason: 'busy' },
    { code: 'INTERNAL_ERROR', status: 500 },
    { code: 'UNAVAILABLE' },
    { code: 'INVALID_RESPONSE' },
  ]) {
    const problem = problemOf(readRollbackReply(fail(error)));
    assert.equal(problem.unknown, true, JSON.stringify(error));
    assert.equal(problem.message, ROLLBACK_COPY.unknown);
    assert.doesNotMatch(problem.message, /Nothing was/);
  }
});

test('after an unknown outcome a refusal never says nothing was moved; stale and sign-in flags are kept', () => {
  const refused = problemOf(readRollbackReply(fail({ code: 'FORBIDDEN', status: 403 }), { priorUnknown: true }));
  assert.equal(refused.message, ROLLBACK_COPY.afterUnknown);
  assert.doesNotMatch(refused.message, /Nothing was/);
  const stale = problemOf(readRollbackReply(fail({ code: 'CONFLICT', status: 409, reason: 'stale' }), { priorUnknown: true }));
  assert.equal(stale.message, ROLLBACK_COPY.afterUnknown);
  assert.equal(stale.stale, true);
  assert.equal(problemOf(readRollbackReply(fail({ code: 'UNAUTHORIZED' }), { priorUnknown: true })).signIn, true);
});

test('a restore success needs the full result; anything less is unknown', () => {
  const full = { seq: 12, changed: 2, dropped: [{ scope: 'alpha', orphans: ['gone'], invalid: [] }], skippedArchived: ['beta-kit'] };
  assert.deepEqual(readRestoreReply(ok(full)), {
    ok: true,
    value: { seq: 12, changed: 2, dropped: [{ scope: 'alpha', orphans: ['gone'], invalid: [] }], skippedArchived: ['beta-kit'] },
  });
  for (const bad of [
    { seq: 12, changed: 2, skippedArchived: [] },
    { seq: 12, changed: -1, dropped: [], skippedArchived: [] },
    { seq: 12, changed: 2, dropped: [], skippedArchived: 'beta-kit' },
    null,
  ]) {
    assert.equal(problemOf(readRestoreReply(ok(bad))).unknown, true, JSON.stringify(bad));
  }
});

test('a restore refusal names its reason; busy and server errors are unknown', () => {
  assert.equal(problemOf(readRestoreReply(fail({ code: 'FORBIDDEN', status: 403 }))).message, RESTORE_COPY.forbidden);
  assert.equal(problemOf(readRestoreReply(fail({ code: 'NOT_FOUND', status: 404 }))).message, RESTORE_COPY.notFound);
  const stale = problemOf(readRestoreReply(fail({ code: 'CONFLICT', status: 409, reason: 'stale' })));
  assert.equal(stale.message, RESTORE_COPY.stale);
  assert.equal(stale.stale, true);
  assert.equal(problemOf(readRestoreReply(fail({ code: 'VALIDATION_ERROR', status: 422 }))).message, RESTORE_COPY.invalid);
  assert.equal(problemOf(readRestoreReply(fail({ code: 'CONFLICT', status: 409, reason: 'busy' }))).unknown, true);
  assert.equal(problemOf(readRestoreReply(fail({ code: 'INTERNAL_ERROR', status: 500 }))).unknown, true);
});

test('after an unknown restore, a refusal says an earlier attempt may have restored the drafts', () => {
  const refused = problemOf(readRestoreReply(fail({ code: 'CONFLICT', status: 409, reason: 'stale' }), { priorUnknown: true }));
  assert.equal(refused.message, RESTORE_COPY.afterUnknown);
  assert.equal(refused.stale, true);
  assert.doesNotMatch(refused.message, /Nothing was/);
});

test('done lines say what changed and that nothing was published', () => {
  assert.equal(
    rollbackDoneText({ label: 'lil-p production', targetLabel: 'r12', changed: true }),
    'Moved lil-p production to r12. Nothing was published.',
  );
  assert.equal(
    rollbackDoneText({ label: 'lil-p production', targetLabel: 'r12', changed: false }),
    'No change: lil-p production already points at r12.',
  );
  assert.equal(
    restoreDoneText({ targetLabel: 'r12', changed: 0, dropped: [], skippedArchived: [] }),
    'No draft changed: every non-archived draft already matches r12. Nothing was published.',
  );
  const text = restoreDoneText({
    targetLabel: 'r12',
    changed: 2,
    dropped: [{ scope: 'alpha', orphans: ['builder-gone'], invalid: [] }, { scope: 'shared', orphans: [], invalid: [] }],
    skippedArchived: ['beta-kit'],
  });
  assert.match(text, /^Restored r12 to drafts: 2 drafts changed\./);
  assert.match(text, /Names not carried over: alpha: builder-gone\./);
  assert.doesNotMatch(text, /shared:/);
  assert.match(text, /Archived, not restored: beta-kit\./);
  assert.match(text, /Nothing was published\.$/);
  assert.match(restoreDoneText({ targetLabel: 'r12', changed: 1, dropped: [], skippedArchived: [] }), /1 draft changed\./);
});

test('the held outcome: done clears the lock; unknown sets it; a refusal keeps it; a reload lifts it and clears the text', () => {
  const unknown = ownerActionAfter(OWNER_ACTIONS_INITIAL, { type: 'unknown', text: ROLLBACK_COPY.unknown });
  assert.deepEqual(unknown, { held: { text: ROLLBACK_COPY.unknown, alert: true }, priorUnknown: true });

  const refused = ownerActionAfter(unknown, { type: 'refused', text: ROLLBACK_COPY.afterUnknown });
  assert.equal(refused.priorUnknown, true, 'a refusal does not lift the lock');
  assert.equal(refused.held?.alert, true);

  const reloaded = ownerActionAfter(refused, { type: 'reloaded' });
  assert.equal(reloaded.priorUnknown, false);
  // Item 2: the alert said to reload this page. After the reload the fresh page has its own state, so the alert goes.
  assert.equal(reloaded.held, null, 'the reload alert does not remain after the reload');

  const acted = ownerActionAfter(reloaded, { type: 'done', text: 'Moved lil-p production to r12. Nothing was published.' });
  assert.equal(acted.held?.alert, false, 'the next action still holds its own text');

  const done = ownerActionAfter(unknown, { type: 'done', text: 'Moved lil-p production to r12. Nothing was published.' });
  assert.deepEqual(done, { held: { text: 'Moved lil-p production to r12. Nothing was published.', alert: false }, priorUnknown: false });
});

test('focus after a change goes to the control that acted, when it is still in the page; never to the other control', () => {
  // Item 2: a restore used to send focus to the rollback trigger, which is in the page whenever a channel can move.
  assert.equal(focusAfterChange({ acted: 'restore', rollbackInPage: true, restoreInPage: true }), 'restore');
  assert.equal(focusAfterChange({ acted: 'rollback', rollbackInPage: true, restoreInPage: true }), 'rollback');
  assert.equal(focusAfterChange({ acted: 'restore', rollbackInPage: true, restoreInPage: false }), 'heading');
  assert.equal(focusAfterChange({ acted: 'rollback', rollbackInPage: false, restoreInPage: true }), 'heading');
});

test('confirm is on only with a choice, no request pending, no unknown outcome and no stale refusal', () => {
  const base = { sending: false, problem: null as ActionProblem | null, priorUnknown: false, hasChoice: true };
  assert.equal(actionConfirmEnabled(base), true);
  assert.equal(actionConfirmEnabled({ ...base, hasChoice: false }), false);
  assert.equal(actionConfirmEnabled({ ...base, sending: true }), false);
  assert.equal(actionConfirmEnabled({ ...base, priorUnknown: true }), false);
  assert.equal(actionConfirmEnabled({ ...base, problem: { message: 'x', signIn: false, stale: false, unknown: true } }), false);
  assert.equal(actionConfirmEnabled({ ...base, problem: { message: 'x', signIn: false, stale: true, unknown: false } }), false);
  assert.equal(actionConfirmEnabled({ ...base, problem: { message: 'x', signIn: false, stale: false, unknown: false } }), true);
});

test('a reload is offered instead of a send after an unknown outcome, a stale refusal, or while locked', () => {
  assert.equal(actionNeedsReload({ problem: null, priorUnknown: false }), false);
  assert.equal(actionNeedsReload({ problem: null, priorUnknown: true }), true);
  assert.equal(actionNeedsReload({ problem: { message: 'x', signIn: false, stale: false, unknown: true }, priorUnknown: false }), true);
  assert.equal(actionNeedsReload({ problem: { message: 'x', signIn: false, stale: true, unknown: false }, priorUnknown: false }), true);
  assert.equal(actionNeedsReload({ problem: { message: 'x', signIn: false, stale: false, unknown: false }, priorUnknown: false }), false);
});
