import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';

import {
  DELIVERY_TOKEN_LENGTH,
  DeliveryTokenError,
  deliveryTokenMatchesHash,
  deliveryTokenPrefix,
  formatDeliveryToken,
  generateDeliveryToken,
  hashDeliveryToken,
  isDeliveryToken,
  parseBearerToken,
} from '../src/server/delivery/token-format.ts';

// Tokens are generated at run time, so no token-shaped literal is committed. Fixed bytes below are test vectors.

const BASE62 =
  Array.from({ length: 10 }, (_, digit) => String(digit)).join('') +
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

// Independent oracle: the base62 body back to 32 bytes of hex, to check that the encoding is a bijection.
function base62BodyToHex(body: string): string {
  let value = 0n;
  for (const ch of body) {
    const digit = BASE62.indexOf(ch);
    assert.notEqual(digit, -1, `not a base62 character: ${ch}`);
    value = value * 62n + BigInt(digit);
  }
  return value.toString(16).padStart(64, '0');
}

function zeroBytesEndingWith(last: number): Buffer {
  const bytes = Buffer.alloc(32, 0);
  bytes[31] = last;
  return bytes;
}

test('generated tokens have the documented shape and are distinct', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 500; i += 1) {
    const token = generateDeliveryToken();
    assert.equal(token.length, DELIVERY_TOKEN_LENGTH);
    assert.equal(DELIVERY_TOKEN_LENGTH, 48);
    assert.match(token, /^cmsd_[0-9A-Za-z]{43}$/);
    assert.equal(isDeliveryToken(token), true);
    seen.add(token);
  }
  assert.equal(seen.size, 500);
});

test('generation reads exactly 32 bytes from the injected source and encodes them', () => {
  const requested: number[] = [];
  const fixed = Buffer.alloc(32, 0x2a);
  const token = generateDeliveryToken((size) => {
    requested.push(size);
    return fixed;
  });
  assert.deepEqual(requested, [32]);
  assert.equal(token, formatDeliveryToken(Buffer.from(fixed)));
});

test('base62 body is left-padded and round-trips to the source bytes', () => {
  assert.equal(formatDeliveryToken(Buffer.alloc(32, 0)), `cmsd_${'0'.repeat(43)}`);
  assert.equal(formatDeliveryToken(zeroBytesEndingWith(1)), `cmsd_${'0'.repeat(42)}1`);
  assert.equal(formatDeliveryToken(zeroBytesEndingWith(62)), `cmsd_${'0'.repeat(41)}10`);
  assert.equal(formatDeliveryToken(zeroBytesEndingWith(61)), `cmsd_${'0'.repeat(42)}z`);

  const maximum = Buffer.alloc(32, 0xff);
  assert.equal(base62BodyToHex(formatDeliveryToken(maximum).slice(5)), 'ff'.repeat(32));

  for (let i = 0; i < 200; i += 1) {
    const bytes = randomBytes(32);
    const body = formatDeliveryToken(bytes).slice(5);
    assert.equal(body.length, 43);
    assert.equal(base62BodyToHex(body), bytes.toString('hex'));
  }
});

test('formatting rejects any entropy length without echoing the bytes', () => {
  for (const size of [0, 31, 33]) {
    const bytes = Buffer.alloc(size, 0x07);
    assert.throws(
      () => formatDeliveryToken(bytes),
      (err: unknown) => {
        assert.ok(err instanceof DeliveryTokenError);
        assert.equal(err.message, 'token entropy must be 32 bytes');
        assert.ok(!err.message.includes('07'));
        return true;
      },
    );
  }
  assert.throws(() => formatDeliveryToken('not bytes' as unknown as Buffer), DeliveryTokenError);
});

test('the header parser accepts exactly "Bearer <token>" and nothing else', () => {
  const token = generateDeliveryToken();
  assert.equal(parseBearerToken(`Bearer ${token}`), token);

  const rejected: unknown[] = [
    `bearer ${token}`,
    `Bearer  ${token}`,
    `Bearer ${token} `,
    `Bearer ${token}\n`,
    ` Bearer ${token}`,
    `Basic ${token}`,
    token,
    `Bearer ${token.slice(0, -1)}`,
    `Bearer ${token}0`,
    `Bearer ${token.slice(0, -1)}-`,
    `Bearer ${token.slice(0, -1)}_`,
    `Bearer cmsx_${token.slice(5)}`,
    `?token=${token}`,
    `https://example.test/feed?token=${token}`,
    '',
    undefined,
    null,
    42,
    [`Bearer ${token}`],
  ];
  for (const value of rejected) {
    assert.equal(parseBearerToken(value), null, `must reject ${JSON.stringify(value)?.slice(0, 20)}`);
  }
});

test('prefix is the first 12 characters of a well-formed token', () => {
  const token = generateDeliveryToken();
  const prefix = deliveryTokenPrefix(token);
  assert.equal(prefix.length, 12);
  assert.equal(prefix, token.slice(0, 12));
  assert.ok(prefix.startsWith('cmsd_'));
});

test('prefix and hash refuse a malformed token, and the error does not echo it', () => {
  const token = generateDeliveryToken();
  const malformed = token.slice(0, -2);
  for (const fn of [deliveryTokenPrefix, hashDeliveryToken]) {
    assert.throws(
      () => fn(malformed),
      (err: unknown) => {
        assert.ok(err instanceof DeliveryTokenError);
        assert.ok(!err.message.includes(malformed));
        assert.ok(!(err.stack ?? '').includes(malformed));
        return true;
      },
    );
  }
});

test('stored hash is lowercase sha256 hex of the whole token', () => {
  const token = generateDeliveryToken();
  const hash = hashDeliveryToken(token);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, createHash('sha256').update(token, 'utf8').digest('hex'));
  assert.notEqual(hash, hashDeliveryToken(generateDeliveryToken()));
});

test('hash match accepts the right token and rejects any other input', () => {
  const token = generateDeliveryToken();
  const hash = hashDeliveryToken(token);
  assert.equal(deliveryTokenMatchesHash(token, hash), true);

  // One character changed, in the body and in the prefix.
  const flipped = token.slice(0, 20) + (token[20] === 'A' ? 'B' : 'A') + token.slice(21);
  assert.equal(deliveryTokenMatchesHash(flipped, hash), false);
  const flippedPrefix = (token[6] === 'A' ? 'B' : 'A') + token.slice(7);
  assert.equal(deliveryTokenMatchesHash(`cmsd_${flippedPrefix}`, hash), false);

  assert.equal(deliveryTokenMatchesHash(token, hash.toUpperCase()), false);
  assert.equal(deliveryTokenMatchesHash(token, hash.slice(0, 63)), false);
  assert.equal(deliveryTokenMatchesHash(token, `g${hash.slice(1)}`), false);
  assert.equal(deliveryTokenMatchesHash(token, undefined as unknown as string), false);
  assert.equal(deliveryTokenMatchesHash(token.slice(0, -1), hash), false);
  assert.equal(deliveryTokenMatchesHash(token, ''), false);
});

test('a hash of a token from another draw never matches', () => {
  const first = generateDeliveryToken();
  const second = generateDeliveryToken();
  assert.equal(deliveryTokenMatchesHash(second, hashDeliveryToken(first)), false);
});
