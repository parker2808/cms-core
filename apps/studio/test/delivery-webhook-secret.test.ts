import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import {
  currentWebhookKey,
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  isWebhookSecret,
  WEBHOOK_SECRET_LENGTH,
  type WebhookKeyEnv,
  WebhookSecretError,
  type WebhookSecretErrorCode,
} from '../src/server/delivery/webhook-secret.ts';

// Keys, secrets and projects are generated at run time. Nothing key-shaped is committed. Error text is checked
// for the secret, key and cipher values, which must never appear in a message or a stack.

const PROJECT = 'project_alpha_0001';
const OTHER_PROJECT = 'project_bravo_0002';

function newKeyHex(): string {
  return randomBytes(32).toString('hex');
}

function envWith(entries: Record<string, string | undefined>): WebhookKeyEnv {
  return { ...entries };
}

function assertCode(fn: () => unknown, code: WebhookSecretErrorCode): WebhookSecretError {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof WebhookSecretError, `expected WebhookSecretError ${code}`);
  assert.equal(caught.code, code);
  return caught;
}

function assertNoLeak(err: WebhookSecretError, values: string[]): void {
  for (const value of values) {
    assert.ok(!err.message.includes(value), 'message must not contain a secret, key or cipher');
    assert.ok(!(err.stack ?? '').includes(value), 'stack must not contain a secret, key or cipher');
    assert.ok(!String(err).includes(value), 'string form must not contain a secret, key or cipher');
  }
}

test('generated secret is cmsw_ plus 43 base64url characters', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i += 1) {
    const secret = generateWebhookSecret();
    assert.equal(secret.length, WEBHOOK_SECRET_LENGTH);
    assert.equal(WEBHOOK_SECRET_LENGTH, 48);
    assert.match(secret, /^cmsw_[0-9A-Za-z_-]{43}$/);
    assert.equal(isWebhookSecret(secret), true);
    seen.add(secret);
  }
  assert.equal(seen.size, 200);
  assert.equal(generateWebhookSecret((n) => Buffer.alloc(n, 0xfb)), `cmsw_${Buffer.alloc(32, 0xfb).toString('base64url')}`);
  assert.throws(() => generateWebhookSecret(() => Buffer.alloc(31)), WebhookSecretError);
});

test('round trip returns the secret under the same project and key version', () => {
  const env = envWith({ WEBHOOK_KEY_1: newKeyHex(), WEBHOOK_KEY_CURRENT: '1' });
  const secret = generateWebhookSecret();
  const { cipher, keyVer } = encryptWebhookSecret(secret, PROJECT, env);
  assert.equal(keyVer, 1);
  assert.equal(decryptWebhookSecret(cipher, PROJECT, keyVer, env), secret);
});

test('stored cipher is base64url of iv, tag and ciphertext, and fits VARCHAR(200)', () => {
  const env = envWith({ WEBHOOK_KEY_1: newKeyHex(), WEBHOOK_KEY_CURRENT: '1' });
  const secret = generateWebhookSecret();
  const { cipher } = encryptWebhookSecret(secret, PROJECT, env);
  assert.match(cipher, /^[0-9A-Za-z_-]+$/);
  assert.ok(cipher.length <= 200, 'secretCipher is VARCHAR(200)');
  // 12 bytes IV, 16 bytes tag, 48 bytes of plaintext (no padding in GCM).
  assert.equal(Buffer.from(cipher, 'base64url').length, 12 + 16 + secret.length);
});

test('a fresh IV makes each encryption of the same secret differ', () => {
  const env = envWith({ WEBHOOK_KEY_1: newKeyHex(), WEBHOOK_KEY_CURRENT: '1' });
  const secret = generateWebhookSecret();
  const first = encryptWebhookSecret(secret, PROJECT, env).cipher;
  const second = encryptWebhookSecret(secret, PROJECT, env).cipher;
  assert.notEqual(first, second);
  assert.equal(decryptWebhookSecret(second, PROJECT, 1, env), secret);
});

test('AAD binds the cipher to its project: another project, or another case, fails', () => {
  const env = envWith({ WEBHOOK_KEY_1: newKeyHex(), WEBHOOK_KEY_CURRENT: '1' });
  const secret = generateWebhookSecret();
  const { cipher } = encryptWebhookSecret(secret, PROJECT, env);
  const err = assertCode(() => decryptWebhookSecret(cipher, OTHER_PROJECT, 1, env), 'decrypt_failed');
  assertNoLeak(err, [secret, cipher]);
  assertCode(() => decryptWebhookSecret(cipher, PROJECT.toUpperCase(), 1, env), 'decrypt_failed');
});

test('any changed byte of iv, tag or ciphertext fails decryption', () => {
  const env = envWith({ WEBHOOK_KEY_1: newKeyHex(), WEBHOOK_KEY_CURRENT: '1' });
  const secret = generateWebhookSecret();
  const { cipher } = encryptWebhookSecret(secret, PROJECT, env);
  const blob = Buffer.from(cipher, 'base64url');
  for (const index of [0, 11, 12, 27, 28, blob.length - 1]) {
    const changed = Buffer.from(blob);
    changed[index] = (changed[index] ?? 0) ^ 0x01;
    assertCode(
      () => decryptWebhookSecret(changed.toString('base64url'), PROJECT, 1, env),
      'decrypt_failed',
    );
  }
  const truncated = blob.subarray(0, blob.length - 1).toString('base64url');
  assertCode(() => decryptWebhookSecret(truncated, PROJECT, 1, env), 'decrypt_failed');
});

test('a cipher opened with a key that is not the one that wrote it fails', () => {
  const writer = envWith({ WEBHOOK_KEY_1: newKeyHex(), WEBHOOK_KEY_CURRENT: '1' });
  const other = envWith({ WEBHOOK_KEY_1: newKeyHex(), WEBHOOK_KEY_CURRENT: '1' });
  const secret = generateWebhookSecret();
  const { cipher } = encryptWebhookSecret(secret, PROJECT, writer);
  assertCode(() => decryptWebhookSecret(cipher, PROJECT, 1, other), 'decrypt_failed');
});

test('writes use the current key version; old rows keep their own version after a rotation', () => {
  const oldKey = newKeyHex();
  const newKey = newKeyHex();
  const beforeRotation = envWith({ WEBHOOK_KEY_1: oldKey, WEBHOOK_KEY_CURRENT: '1' });
  const secret = generateWebhookSecret();
  const old = encryptWebhookSecret(secret, PROJECT, beforeRotation);

  const afterRotation = envWith({ WEBHOOK_KEY_1: oldKey, WEBHOOK_KEY_2: newKey, WEBHOOK_KEY_CURRENT: '2' });
  const fresh = encryptWebhookSecret(secret, PROJECT, afterRotation);
  assert.equal(fresh.keyVer, 2);
  assert.equal(decryptWebhookSecret(fresh.cipher, PROJECT, 2, afterRotation), secret);
  assert.equal(decryptWebhookSecret(old.cipher, PROJECT, old.keyVer, afterRotation), secret);

  // Once the old key is removed, its rows cannot be read: the runbook keeps it set until no row uses it.
  const oldKeyRemoved = envWith({ WEBHOOK_KEY_2: newKey, WEBHOOK_KEY_CURRENT: '2' });
  assertCode(() => decryptWebhookSecret(old.cipher, PROJECT, 1, oldKeyRemoved), 'key_missing');
});

test('a missing or unset current key is key_missing, and a malformed selector is key_invalid', () => {
  const secret = generateWebhookSecret();
  assertCode(() => encryptWebhookSecret(secret, PROJECT, envWith({})), 'key_missing');
  assertCode(() => encryptWebhookSecret(secret, PROJECT, envWith({ WEBHOOK_KEY_CURRENT: '   ' })), 'key_missing');
  assertCode(() => encryptWebhookSecret(secret, PROJECT, envWith({ WEBHOOK_KEY_CURRENT: '1' })), 'key_missing');
  for (const selector of ['0', 'abc', '1.0', '-1', '01x', '1'.repeat(10)]) {
    assertCode(
      () => encryptWebhookSecret(secret, PROJECT, envWith({ WEBHOOK_KEY_CURRENT: selector })),
      'key_invalid',
    );
  }
});

test('a malformed current key is key_invalid, and the error never shows it', () => {
  const secret = generateWebhookSecret();
  const good = newKeyHex();
  const badValues = [
    good.slice(0, 62),
    `${good}00`,
    `g${good.slice(1)}`,
    `${good.slice(0, 63)} ${good.slice(63)}`,
    `zz${randomBytes(31).toString('hex')}`.slice(0, 64),
  ];
  for (const value of badValues) {
    const env = envWith({ WEBHOOK_KEY_1: value, WEBHOOK_KEY_CURRENT: '1' });
    const err = assertCode(() => encryptWebhookSecret(secret, PROJECT, env), 'key_invalid');
    assertNoLeak(err, [value, good.slice(0, 16), secret]);
  }
});

test('surrounding whitespace and upper-case hex are accepted for a key', () => {
  const secret = generateWebhookSecret();
  const hex = newKeyHex();
  const padded = envWith({ WEBHOOK_KEY_1: `  ${hex.toUpperCase()}\n`, WEBHOOK_KEY_CURRENT: ' 1 ' });
  const { cipher, keyVer } = encryptWebhookSecret(secret, PROJECT, padded);
  assert.equal(keyVer, 1);
  const plain = envWith({ WEBHOOK_KEY_1: hex, WEBHOOK_KEY_CURRENT: '1' });
  assert.equal(decryptWebhookSecret(cipher, PROJECT, 1, plain), secret);
});

test('an unused malformed old key does not block writes, and reading with it reports key_invalid', () => {
  const current = newKeyHex();
  const secret = generateWebhookSecret();
  const env = envWith({ WEBHOOK_KEY_1: 'not-a-key', WEBHOOK_KEY_2: current, WEBHOOK_KEY_CURRENT: '2' });
  const { cipher, keyVer } = encryptWebhookSecret(secret, PROJECT, env);
  assert.equal(keyVer, 2);
  assert.equal(decryptWebhookSecret(cipher, PROJECT, 2, env), secret);
  assertCode(() => decryptWebhookSecret(cipher, PROJECT, 1, env), 'key_invalid');
});

test('the key is read at call time from the environment, never cached at import', () => {
  const saved = { ...process.env };
  try {
    delete process.env.WEBHOOK_KEY_CURRENT;
    delete process.env.WEBHOOK_KEY_1;
    const secret = generateWebhookSecret();
    assertCode(() => encryptWebhookSecret(secret, PROJECT), 'key_missing');

    process.env.WEBHOOK_KEY_1 = newKeyHex();
    process.env.WEBHOOK_KEY_CURRENT = '1';
    const { cipher, keyVer } = encryptWebhookSecret(secret, PROJECT);
    assert.equal(decryptWebhookSecret(cipher, PROJECT, keyVer), secret);

    delete process.env.WEBHOOK_KEY_CURRENT;
    assertCode(() => currentWebhookKey(), 'key_missing');
  } finally {
    for (const name of ['WEBHOOK_KEY_CURRENT', 'WEBHOOK_KEY_1']) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});

test('inputs are checked: secret shape, project id, key version and cipher text', () => {
  const env = envWith({ WEBHOOK_KEY_1: newKeyHex(), WEBHOOK_KEY_CURRENT: '1' });
  const secret = generateWebhookSecret();
  const wrongShape = `cmsx_${secret.slice(5)}`;
  const err = assertCode(() => encryptWebhookSecret(wrongShape, PROJECT, env), 'input_invalid');
  assertNoLeak(err, [wrongShape, secret.slice(5)]);
  assertCode(() => encryptWebhookSecret(secret.slice(0, -1), PROJECT, env), 'input_invalid');
  assertCode(() => encryptWebhookSecret(secret, '', env), 'input_invalid');

  const { cipher } = encryptWebhookSecret(secret, PROJECT, env);
  assertCode(() => decryptWebhookSecret(cipher, PROJECT, 0, env), 'input_invalid');
  assertCode(() => decryptWebhookSecret(cipher, PROJECT, 1.5, env), 'input_invalid');
  assertCode(() => decryptWebhookSecret(cipher, '', 1, env), 'input_invalid');
  assertCode(() => decryptWebhookSecret(`${cipher}+`, PROJECT, 1, env), 'cipher_invalid');
  assertCode(() => decryptWebhookSecret(`${cipher}==`, PROJECT, 1, env), 'cipher_invalid');
  assertCode(() => decryptWebhookSecret('', PROJECT, 1, env), 'cipher_invalid');
  assertCode(() => decryptWebhookSecret('AAAA', PROJECT, 1, env), 'cipher_invalid');
});

test('decryption errors never contain the cipher, the secret or the key', () => {
  const key = newKeyHex();
  const env = envWith({ WEBHOOK_KEY_1: key, WEBHOOK_KEY_CURRENT: '1' });
  const secret = generateWebhookSecret();
  const { cipher } = encryptWebhookSecret(secret, PROJECT, env);
  const tampered = Buffer.from(cipher, 'base64url');
  tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0x80;
  const changed = tampered.toString('base64url');

  const err = assertCode(() => decryptWebhookSecret(changed, PROJECT, 1, env), 'decrypt_failed');
  assertNoLeak(err, [secret, cipher, changed, key]);
  const missing = assertCode(() => decryptWebhookSecret(cipher, PROJECT, 7, env), 'key_missing');
  assertNoLeak(missing, [secret, cipher, key]);
});
