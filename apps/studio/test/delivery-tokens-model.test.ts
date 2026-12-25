import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import {
  addressPath,
  channelBody,
  copyNotice,
  createAfter,
  createCloseDecision,
  type CreatePhase,
  readCreateReply,
  readRevokeReply,
  revokeAfter,
  revokeCloseDecision,
  revokePath,
  type RevokePhase,
  tokensPath,
  UNKNOWN_CREATE_MESSAGE,
  unloadWarningActive,
  validateLabel,
} from '../src/client/delivery-tokens-model.ts';

// Tokens are built at run time so no token-shaped literal sits in this file.
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function fakeToken(length = 43): string {
  const bytes = randomBytes(length);
  return `cmsd_${Array.from(bytes, (byte) => ALNUM[byte % ALNUM.length]).join('')}`;
}

const err = (code: string, extra: { status?: number; reason?: string } = {}) => ({
  ok: false as const,
  error: { code, ...extra },
});

test('validateLabel trims, refuses empty and over 60 characters, and accepts 60', () => {
  assert.deepEqual(validateLabel('  lil.p production  '), { ok: true, label: 'lil.p production' });
  assert.equal(validateLabel('   ').ok, false);
  assert.equal(validateLabel('').ok, false);
  assert.equal(validateLabel('x'.repeat(61)).ok, false);
  assert.deepEqual(validateLabel('x'.repeat(60)), { ok: true, label: 'x'.repeat(60) });
});

test('channelBody sends null for all channels and the name otherwise', () => {
  assert.deepEqual(channelBody(''), { channelName: null });
  assert.deepEqual(channelBody('staging'), { channelName: 'staging' });
});

test('paths encode every dynamic segment', () => {
  assert.equal(tokensPath('lil-p'), '/api/studio/projects/lil-p/delivery-tokens');
  assert.equal(revokePath('lil-p', 'abc_1-2'), '/api/studio/projects/lil-p/delivery-tokens/abc_1-2/revoke');
  assert.equal(revokePath('a/b', 'x?y'), '/api/studio/projects/a%2Fb/delivery-tokens/x%3Fy/revoke');
  assert.equal(addressPath('lil-p', 'production'), '/api/delivery/v1/lil-p/production');
});

test('a 2xx create answer with a token-shaped value is created', () => {
  const token = fakeToken();
  assert.deepEqual(readCreateReply({ ok: true, data: { token, prefix: token.slice(0, 12) } }), { kind: 'created', token });
});

test('a 2xx create answer without a token of the right shape is unknown, never created', () => {
  for (const data of [{}, { token: 'short' }, { token: fakeToken(42) }, null, 'text']) {
    const reply = readCreateReply({ ok: true, data });
    assert.equal(reply.kind, 'unknown');
  }
});

test('definite create refusals say nothing was created', () => {
  const cases: Array<[string, Parameters<typeof readCreateReply>[0]]> = [
    ['session', { ok: false, error: { code: 'UNAUTHORIZED', status: 401 } }],
    ['owner only', err('FORBIDDEN', { status: 403 })],
    ['not found', err('NOT_FOUND', { status: 404 })],
    ['csrf', err('CSRF_INVALID', { status: 403 })],
    ['cap', err('CONFLICT', { status: 409, reason: 'limit_reached' })],
    ['channel', err('VALIDATION_ERROR', { status: 422, reason: 'channel_not_found' })],
    ['label', err('VALIDATION_ERROR', { status: 422 })],
  ];
  for (const [name, result] of cases) {
    const reply = readCreateReply(result);
    assert.equal(reply.kind, 'rejected', name);
    assert.match(reply.kind === 'rejected' ? reply.message : '', /Nothing was created\./, name);
  }
  const session = readCreateReply({ ok: false, error: { code: 'UNAUTHORIZED', status: 401 } });
  assert.equal(session.kind === 'rejected' && session.signIn, true);
});

test('unclear create outcomes are unknown and never claim nothing happened', () => {
  const cases: Parameters<typeof readCreateReply>[0][] = [
    { ok: false, error: { code: 'UNAVAILABLE' } },
    { ok: false, error: { code: 'UNAVAILABLE', status: 500 } },
    { ok: false, error: { code: 'UNAVAILABLE', status: 504 } },
    err('CONFLICT', { status: 409, reason: 'busy' }),
    err('RATE_LIMITED', { status: 429 }),
    err('INTERNAL_ERROR', { status: 500 }),
    { ok: false, error: { code: 'INVALID_RESPONSE' } },
  ];
  for (const result of cases) {
    const reply = readCreateReply(result);
    assert.equal(reply.kind, 'unknown');
    assert.equal(reply.kind === 'unknown' ? reply.message : '', UNKNOWN_CREATE_MESSAGE);
  }
  assert.match(UNKNOWN_CREATE_MESSAGE, /may have been created/);
  assert.match(UNKNOWN_CREATE_MESSAGE, /check the list/i);
  assert.match(UNKNOWN_CREATE_MESSAGE, /Do not create another/);
  assert.doesNotMatch(UNKNOWN_CREATE_MESSAGE, /Nothing was created|did not happen/);
});

test('revoke: 2xx is revoked; 404 is gone; other refusals are definite; unclear outcomes are unknown', () => {
  assert.deepEqual(readRevokeReply({ ok: true, data: { id: 'x', revokedAt: '2026-12-25' } }), { kind: 'revoked' });
  assert.equal(readRevokeReply(err('NOT_FOUND', { status: 404 })).kind, 'gone');
  assert.equal(readRevokeReply(err('FORBIDDEN', { status: 403 })).kind, 'rejected');
  assert.equal(readRevokeReply(err('CSRF_INVALID', { status: 403 })).kind, 'rejected');
  const unknown = readRevokeReply({ ok: false, error: { code: 'UNAVAILABLE', status: 500 } });
  assert.equal(unknown.kind, 'unknown');
  assert.match(unknown.kind === 'unknown' ? unknown.message : '', /revoking twice is safe/);
});

test('create dialog: open, submit, created shows the token; saved drops it', () => {
  const token = fakeToken();
  let phase: CreatePhase = createAfter({ kind: 'closed' }, { type: 'open' });
  assert.deepEqual(phase, { kind: 'form', problem: null });
  phase = createAfter(phase, { type: 'submit' });
  assert.deepEqual(phase, { kind: 'sending' });
  phase = createAfter(phase, { type: 'reply', reply: { kind: 'created', token }, label: 'lil.p' });
  assert.deepEqual(phase, { kind: 'shown', token, label: 'lil.p' });
  phase = createAfter(phase, { type: 'saved' });
  assert.deepEqual(phase, { kind: 'closed' });
  assert.equal(JSON.stringify(phase).includes(token), false);
});

test('create dialog: a second submit while sending is ignored; closing while sending is ignored', () => {
  const sending: CreatePhase = { kind: 'sending' };
  assert.equal(createAfter(sending, { type: 'submit' }), sending);
  assert.equal(createAfter(sending, { type: 'close' }), sending);
  assert.equal(createAfter({ kind: 'closed' }, { type: 'submit' }).kind, 'closed');
});

test('create dialog: a definite refusal returns to the form with its message and keeps the label', () => {
  const phase = createAfter({ kind: 'sending' }, {
    type: 'reply',
    reply: { kind: 'rejected', message: 'Nothing was created.', signIn: false },
    label: 'lil.p',
  });
  assert.deepEqual(phase, { kind: 'form', problem: 'Nothing was created.' });
});

test('create dialog: an unknown outcome stays on the check message until closed', () => {
  const unknown = createAfter({ kind: 'sending' }, {
    type: 'reply',
    reply: { kind: 'unknown', message: UNKNOWN_CREATE_MESSAGE },
    label: 'lil.p',
  });
  assert.deepEqual(unknown, { kind: 'unknown', message: UNKNOWN_CREATE_MESSAGE, label: 'lil.p' });
  assert.deepEqual(createAfter(unknown, { type: 'close' }), { kind: 'closed' });
});

test('create dialog: close does not drop a shown token (an Escape must not destroy the one-time value)', () => {
  const token = fakeToken();
  const shown: CreatePhase = { kind: 'shown', token, label: 'x' };
  assert.equal(createAfter(shown, { type: 'close' }), shown, 'close is ignored while the token is shown');
  assert.equal(createAfter(shown, { type: 'invalid', message: 'no' }), shown);
  assert.deepEqual(createAfter(shown, { type: 'saved' }), { kind: 'closed' }, 'only saved leaves the shown phase');
});

test('close decisions: reopen while sending or shown, close otherwise', () => {
  const token = fakeToken();
  assert.equal(createCloseDecision({ kind: 'shown', token, label: 'x' }), 'reopen');
  assert.equal(createCloseDecision({ kind: 'sending' }), 'reopen');
  for (const phase of [{ kind: 'closed' }, { kind: 'form', problem: null }, { kind: 'unknown', message: 'm', label: 'x' }] as const) {
    assert.equal(createCloseDecision(phase), 'close');
  }
  assert.equal(revokeCloseDecision({ kind: 'sending' }), 'reopen');
  assert.equal(revokeCloseDecision({ kind: 'confirm', problem: null }), 'close');
  assert.equal(revokeCloseDecision({ kind: 'unknown', message: 'm' }), 'close');
});

test('the unload warning is armed exactly while a one-time token is on screen', () => {
  assert.equal(unloadWarningActive({ kind: 'shown', token: fakeToken(), label: 'x' }), true);
  assert.equal(unloadWarningActive({ kind: 'sending' }), false);
  assert.equal(unloadWarningActive({ kind: 'closed' }), false);
});

test('copy notice never contains a token value', () => {
  const token = fakeToken();
  assert.equal(copyNotice(true).includes(token), false);
  assert.match(copyNotice(false), /Copy did not work/);
});

test('revoke dialog: confirm, submit, revoked closes; unknown stays open and allows a repeat', () => {
  let phase: RevokePhase = revokeAfter({ kind: 'closed' }, { type: 'open' });
  assert.deepEqual(phase, { kind: 'confirm', problem: null });
  phase = revokeAfter(phase, { type: 'submit' });
  assert.deepEqual(phase, { kind: 'sending' });
  assert.deepEqual(revokeAfter(phase, { type: 'reply', reply: { kind: 'revoked' } }), { kind: 'closed' });

  let retry: RevokePhase = revokeAfter({ kind: 'sending' }, { type: 'reply', reply: { kind: 'unknown', message: 'm' } });
  assert.deepEqual(retry, { kind: 'unknown', message: 'm' });
  retry = revokeAfter(retry, { type: 'submit' });
  assert.deepEqual(retry, { kind: 'sending' });
});

test('revoke dialog: a refusal returns to confirm with its message; close while sending is ignored', () => {
  assert.deepEqual(
    revokeAfter({ kind: 'sending' }, { type: 'reply', reply: { kind: 'rejected', message: 'no', signIn: false } }),
    { kind: 'confirm', problem: 'no' },
  );
  assert.deepEqual(revokeAfter({ kind: 'sending' }, { type: 'close' }), { kind: 'sending' });
  assert.deepEqual(revokeAfter({ kind: 'confirm', problem: null }, { type: 'close' }), { kind: 'closed' });
});
