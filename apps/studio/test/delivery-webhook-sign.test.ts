import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { verifyWebhook } from '@parker2808/cms-core/release';

import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  WebhookSecretError,
  type WebhookSecretErrorCode,
} from '../src/server/delivery/webhook-secret.ts';
import {
  selectSigningSecret,
  signWebhookBody,
  WEBHOOK_SIGNATURE_HEADER,
  type WebhookSigningSecrets,
} from '../src/server/delivery/webhook-sign.ts';

// Signatures are checked against the published verifyWebhook (package ./release), never only against this
// module. The expected value is computed here with node:crypto, independently of the signer.

const PROJECT = 'project_alpha_0001';
const BODY = JSON.stringify({
  event: 'release.published',
  project: 'alpha',
  channel: 'production',
  releaseSeq: 3,
  channelRevision: 4,
});
// Whole seconds, then 750 ms, so flooring the clock is exercised.
const NOW_SEC = Date.UTC(2026, 11, 25, 12) / 1000;
const NOW_MS = NOW_SEC * 1000 + 750;
const HOUR_MS = 3600000;

function oracleV1(secret: string, timestampSec: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestampSec}.${body}`, 'utf8').digest('hex');
}

function requestWith(header: string, body: string = BODY) {
  return { headers: { 'x-cms-signature': header }, rawBody: body };
}

function assertInputInvalid(fn: () => unknown, leaks: string[]): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof WebhookSecretError);
  const code: WebhookSecretErrorCode = caught.code;
  assert.equal(code, 'input_invalid');
  for (const value of leaks) {
    assert.ok(!caught.message.includes(value), 'message must not echo a secret');
    assert.ok(!(caught.stack ?? '').includes(value), 'stack must not echo a secret');
  }
}

test('header is t=<whole seconds>,v1=<64 hex> with exactly one v1, and matches an independent HMAC', () => {
  const secret = generateWebhookSecret();
  const header = signWebhookBody(BODY, { secret }, NOW_MS);
  assert.match(header, /^t=\d+,v1=[0-9a-f]{64}$/);
  assert.equal(header.split('v1=').length - 1, 1);
  assert.equal(header, `t=${NOW_SEC},v1=${oracleV1(secret, NOW_SEC, BODY)}`);
  assert.equal(WEBHOOK_SIGNATURE_HEADER, 'X-CMS-Signature');
});

test('signer output passes the published verifyWebhook, from a record and from a Headers object', () => {
  const secret = generateWebhookSecret();
  const header = signWebhookBody(BODY, { secret }, NOW_MS);
  assert.equal(verifyWebhook(requestWith(header), secret, NOW_SEC), true);
  const headers = new Headers({ [WEBHOOK_SIGNATURE_HEADER]: header });
  assert.equal(verifyWebhook({ headers, rawBody: BODY }, secret, NOW_SEC), true);
  assert.equal(verifyWebhook({ headers, rawBody: BODY }, generateWebhookSecret(), NOW_SEC), false);
});

test('during the overlap the previous secret signs: a new-only holder fails, an old-only or both-secret holder passes', () => {
  const previous = generateWebhookSecret();
  const current = generateWebhookSecret();
  const header = signWebhookBody(
    BODY,
    { secret: current, previousSecret: previous, previousExpiresAt: new Date(NOW_MS + 24 * HOUR_MS) },
    NOW_MS,
  );
  assert.equal(header, `t=${NOW_SEC},v1=${oracleV1(previous, NOW_SEC, BODY)}`);
  assert.equal(verifyWebhook(requestWith(header), current, NOW_SEC), false);
  assert.equal(verifyWebhook(requestWith(header), previous, NOW_SEC), true);
  assert.equal(verifyWebhook(requestWith(header), current, NOW_SEC, { previousSecret: previous }), true);
});

test('after the window, with no previous secret, or with a cleared previous secret, the current secret signs', () => {
  const previous = generateWebhookSecret();
  const current = generateWebhookSecret();
  const cases: Array<Partial<WebhookSigningSecrets>> = [
    { previousSecret: previous, previousExpiresAt: new Date(NOW_MS) },
    { previousSecret: previous, previousExpiresAt: new Date(NOW_MS - 1) },
    { previousSecret: previous, previousExpiresAt: null },
    { previousSecret: previous, previousExpiresAt: undefined },
    { previousSecret: previous, previousExpiresAt: new Date('not a date') },
    { previousSecret: null, previousExpiresAt: new Date(NOW_MS + HOUR_MS) },
    { previousSecret: undefined, previousExpiresAt: null },
    {},
  ];
  for (const extra of cases) {
    const header = signWebhookBody(BODY, { secret: current, ...extra }, NOW_MS);
    assert.equal(header, `t=${NOW_SEC},v1=${oracleV1(current, NOW_SEC, BODY)}`);
    assert.equal(verifyWebhook(requestWith(header), current, NOW_SEC), true);
    assert.equal(verifyWebhook(requestWith(header), previous, NOW_SEC), false);
  }
});

test('selectSigningSecret switches exactly at previousExpiresAt', () => {
  const previous = generateWebhookSecret();
  const current = generateWebhookSecret();
  const secrets: WebhookSigningSecrets = {
    secret: current,
    previousSecret: previous,
    previousExpiresAt: new Date(NOW_MS + 1),
  };
  assert.equal(selectSigningSecret(secrets, NOW_MS), previous);
  assert.equal(selectSigningSecret(secrets, NOW_MS + 1), current);
});

test('a changed body, a changed timestamp, a drift past 300 s, or another secret fails verification', () => {
  const secret = generateWebhookSecret();
  const header = signWebhookBody(BODY, { secret }, NOW_MS);
  assert.equal(verifyWebhook(requestWith(header, `${BODY} `), secret, NOW_SEC), false);
  assert.equal(verifyWebhook(requestWith(header.replace(`t=${NOW_SEC}`, `t=${NOW_SEC + 1}`)), secret, NOW_SEC + 1), false);
  assert.equal(verifyWebhook(requestWith(header), secret, NOW_SEC + 300), true);
  assert.equal(verifyWebhook(requestWith(header), secret, NOW_SEC + 301), false);
  assert.equal(verifyWebhook(requestWith(header), secret, NOW_SEC - 301), false);
  assert.equal(verifyWebhook(requestWith(header), generateWebhookSecret(), NOW_SEC), false);
});

test('signing refuses a malformed secret, a malformed previous secret, a bad clock or a non-string body, without echoing them', () => {
  const secret = generateWebhookSecret();
  const malformed = `cmsw_${secret.slice(5, -1)}!`;
  const future = new Date(NOW_MS + HOUR_MS);
  assertInputInvalid(() => signWebhookBody(BODY, { secret: malformed }, NOW_MS), [malformed, secret.slice(5)]);
  assertInputInvalid(
    () => signWebhookBody(BODY, { secret, previousSecret: malformed, previousExpiresAt: future }, NOW_MS),
    [malformed, secret.slice(5)],
  );
  assertInputInvalid(() => signWebhookBody(BODY, { secret }, Number.NaN), [secret]);
  assertInputInvalid(() => signWebhookBody(BODY, { secret }, Number.POSITIVE_INFINITY), [secret]);
  assertInputInvalid(() => signWebhookBody(42 as unknown as string, { secret }, NOW_MS), [secret]);
});

test('a secret stored by the encryption module signs and verifies after it is opened', () => {
  const env = { WEBHOOK_KEY_1: randomBytes(32).toString('hex'), WEBHOOK_KEY_CURRENT: '1' };
  const secret = generateWebhookSecret();
  const { cipher, keyVer } = encryptWebhookSecret(secret, PROJECT, env);
  const opened = decryptWebhookSecret(cipher, PROJECT, keyVer, env);
  const header = signWebhookBody(BODY, { secret: opened }, NOW_MS);
  assert.equal(verifyWebhook(requestWith(header), secret, NOW_SEC), true);
});
