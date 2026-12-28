import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import {
  readSaveReply,
  readTestReply,
  readWebhookReply,
  REPLACE_HOST_STEPS,
  ROTATE_HOST_STEPS,
  rotateBody,
  type SaveReply,
  secretAfter,
  secretCloseDecision,
  type SecretPhase,
  seenUnknownAfter,
  UNKNOWN_SECRET_MESSAGE,
  UNKNOWN_UPDATE_MESSAGE,
  unloadWarningActive,
  webhookPath,
  webhookTestPath,
  type WebhookWrite,
} from '../src/client/webhook-model.ts';

// Secrets are built at run time so no secret-shaped literal sits in this file.
const fakeSecret = (bytes = 32): string => `cmsw_${randomBytes(bytes).toString('base64url')}`;
const view = { url: 'https://host.example/hook', enabled: true, previousSecretActive: false, previousExpiresAt: null };
const ok = (data: unknown) => ({ ok: true as const, data });
const err = (code: string, status?: number, reason?: string) => ({ ok: false as const, error: { code, status, reason } });
const WRITES: WebhookWrite[] = ['create', 'rotate', 'replace', 'update'];
const messageOf = (reply: object): string => ('message' in reply ? String(reply.message) : '');

test('paths encode the key and a rotation body drops the previous secret only on replace', () => {
  assert.equal(webhookPath('a/b'), '/api/studio/projects/a%2Fb/webhook');
  assert.equal(webhookTestPath('lil-p'), '/api/studio/projects/lil-p/webhook/test');
  assert.deepEqual(rotateBody('rotate'), { rotateSecret: true });
  assert.deepEqual(rotateBody('replace'), { rotateSecret: true, dropPrevious: true });
  assert.match(ROTATE_HOST_STEPS, /`secret`.*`previousSecret`.*24 hours/);
  assert.match(REPLACE_HOST_STEPS, /do not verify until/);
});

test('GET: null and a full view load; anything else fails', () => {
  assert.deepEqual(readWebhookReply(ok({ webhook: null })), { kind: 'loaded', webhook: null });
  assert.deepEqual(readWebhookReply(ok({ webhook: view })), { kind: 'loaded', webhook: view });
  const broken = [null, {}, { webhook: { ...view, enabled: 'yes' } }, { webhook: { ...view, previousExpiresAt: 1 } }];
  for (const data of broken) assert.equal(readWebhookReply(ok(data)).kind, 'failed');
  const signedOut = readWebhookReply(err('UNAUTHORIZED', 401));
  assert.equal(signedOut.kind === 'failed' && signedOut.signIn, true);
  assert.match(messageOf(readWebhookReply(err('NOT_FOUND', 404))), /not found/);
});

test('PUT: a sealing write needs a well-shaped secret; an update needs only the view', () => {
  const secret = fakeSecret();
  for (const write of ['create', 'rotate', 'replace'] as const) {
    assert.deepEqual(readSaveReply(ok({ webhook: view, secret }), write, false), { kind: 'secret', webhook: view, secret });
    for (const data of [{ webhook: view }, { webhook: view, secret: fakeSecret(31) }, { secret }, null]) {
      assert.deepEqual(readSaveReply(ok(data), write, false), { kind: 'unknown', message: UNKNOWN_SECRET_MESSAGE });
    }
  }
  assert.deepEqual(readSaveReply(ok({ webhook: view }), 'update', false), { kind: 'saved', webhook: view });
  assert.equal(readSaveReply(ok({}), 'update', false).kind, 'unknown');
});

test('PUT: network, 5xx, busy and unreadable answers are unknown and never say nothing changed', () => {
  const unclear = [
    err('UNAVAILABLE'),
    err('UNAVAILABLE', 500),
    err('UNAVAILABLE', 504),
    err('INTERNAL_ERROR', 500),
    err('CONFLICT', 409, 'busy'),
    err('CONFLICT', 409),
    err('RATE_LIMITED', 429),
    err('INVALID_RESPONSE'),
  ];
  for (const write of WRITES) {
    for (const result of unclear) {
      const reply = readSaveReply(result, write, false);
      assert.equal(reply.kind, 'unknown', `${write} ${result.error.code} ${result.error.status}`);
      assert.doesNotMatch(messageOf(reply), /[Nn]othing/);
    }
  }
  assert.match(UNKNOWN_SECRET_MESSAGE, /secret is lost.*Reload.*Rotate and replace now.*host's `secret`/);
  assert.match(UNKNOWN_UPDATE_MESSAGE, /may or may not/);
  assert.equal(readSaveReply(err('UNAVAILABLE', 503), 'update', false).kind, 'unknown');
});

test('PUT: named refusals say nothing changed, or after an unknown that an earlier attempt may have happened', () => {
  const refusals = [
    err('UNAUTHORIZED', 401),
    err('FORBIDDEN', 403),
    err('CSRF_INVALID', 403),
    err('NOT_FOUND', 404),
    err('VALIDATION_ERROR', 422, 'invalid_body'),
    err('CONFLICT', 409, 'stale'),
    err('CONFLICT', 409, 'rotation_pending'),
    err('UNAVAILABLE', 503),
  ];
  for (const result of refusals) {
    const first = messageOf(readSaveReply(result, 'rotate', false));
    assert.match(first, /Nothing was changed\./);
    assert.doesNotMatch(first, /earlier attempt/);
    const later = messageOf(readSaveReply(result, 'rotate', true));
    assert.match(later, /earlier attempt may have happened/);
    assert.doesNotMatch(later, /Nothing was changed/);
  }
  const stale = readSaveReply(err('CONFLICT', 409, 'stale'), 'update', false);
  assert.equal(stale.kind === 'rejected' && stale.reload, true);
  assert.match(messageOf(stale), /Reload/);
  assert.match(messageOf(readSaveReply(err('UNAVAILABLE', 503), 'create', false)), /no webhook key, so nothing was saved/);
  const pending = readSaveReply(err('CONFLICT', 409, 'rotation_pending'), 'rotate', false);
  assert.equal(pending.kind, 'pending');
  assert.match(messageOf(pending), /still active until the time shown.*Rotate and replace now/);
});

test('an unknown answer is remembered through refusals until a write is confirmed', () => {
  const rejected: SaveReply = { kind: 'rejected', message: 'm', signIn: false, reload: false };
  assert.equal(seenUnknownAfter(false, { kind: 'unknown', message: 'm' }), true);
  assert.equal(seenUnknownAfter(true, rejected), true);
  assert.equal(seenUnknownAfter(false, rejected), false);
  assert.equal(seenUnknownAfter(true, { kind: 'saved', webhook: view }), false);
  assert.equal(seenUnknownAfter(true, { kind: 'secret', webhook: view, secret: fakeSecret() }), false);
});

test('test send: accepted, the fixed failure codes, 429, and unknown', () => {
  assert.match(messageOf(readTestReply(ok({ ok: true }))), /accepted/);
  for (const code of ['dns', 'blocked_address', 'tls', 'timeout', 'connect', 'invalid_url', 'http_302']) {
    assert.equal(readTestReply(ok({ ok: false, code })).kind, 'failed', code);
  }
  assert.match(messageOf(readTestReply(ok({ ok: false, code: 'http_500' }))), /500/);
  for (const data of [null, {}, { ok: false }, { ok: false, code: 'toString' }, { ok: false, code: 'http_x' }]) {
    assert.equal(readTestReply(ok(data)).kind, 'unknown');
  }
  assert.match(messageOf(readTestReply(err('RATE_LIMITED', 429))), /Wait 10 seconds/);
  assert.equal(readTestReply(err('NOT_FOUND', 404)).kind, 'rejected');
  assert.equal(readTestReply(err('FORBIDDEN', 403)).kind, 'rejected');
  for (const result of [err('UNAVAILABLE'), err('UNAVAILABLE', 503), err('CONFLICT', 409, 'busy')]) {
    assert.equal(readTestReply(result).kind, 'unknown');
  }
});

test('secret dialog: a shown secret is left only by saved', () => {
  const secret = fakeSecret();
  let phase: SecretPhase = secretAfter({ kind: 'closed' }, { type: 'open', write: 'create' });
  phase = secretAfter(phase, { type: 'submit' });
  assert.deepEqual(phase, { kind: 'sending', write: 'create' });
  assert.equal(secretAfter(phase, { type: 'submit' }), phase);
  assert.equal(secretAfter(phase, { type: 'close' }), phase);
  phase = secretAfter(phase, { type: 'reply', reply: { kind: 'secret', webhook: view, secret } });
  assert.deepEqual(phase, { kind: 'shown', write: 'create', secret });
  assert.equal(secretAfter(phase, { type: 'close' }), phase);
  assert.equal(secretAfter(phase, { type: 'open', write: 'rotate' }), phase);
  assert.equal(secretCloseDecision(phase), 'reopen');
  assert.equal(unloadWarningActive(phase), true);
  const closed = secretAfter(phase, { type: 'saved' });
  assert.deepEqual(closed, { kind: 'closed' });
  assert.equal(unloadWarningActive(closed), false);
});

test('secret dialog: unknown cannot resubmit; a pending rotation offers the replace path', () => {
  const sending: SecretPhase = { kind: 'sending', write: 'rotate' };
  const unknown = secretAfter(sending, { type: 'reply', reply: { kind: 'unknown', message: 'm' } });
  assert.equal(secretAfter(unknown, { type: 'submit' }), unknown);
  assert.equal(secretAfter(unknown, { type: 'replace' }), unknown);
  assert.deepEqual(secretAfter(unknown, { type: 'close' }), { kind: 'closed' });

  const pending = secretAfter(sending, { type: 'reply', reply: { kind: 'pending', message: 'p' } });
  assert.deepEqual(pending, { kind: 'form', write: 'rotate', problem: 'p', offerReplace: true });
  assert.deepEqual(secretAfter(pending, { type: 'replace' }), { kind: 'form', write: 'replace', problem: null, offerReplace: false });

  const refused = secretAfter(sending, { type: 'reply', reply: { kind: 'rejected', message: 'r', signIn: false, reload: false } });
  assert.deepEqual(refused, { kind: 'form', write: 'rotate', problem: 'r', offerReplace: false });
  assert.equal(secretAfter(refused, { type: 'replace' }), refused);
});
