import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  generateCsrfToken,
  hashCsrfToken,
  timingSafeEqualHex,
  verifyCsrfTokenAgainstHash,
} from '../src/server/auth/csrf-token.ts';

test('csrf hash stored; verify uses timingSafeEqual path', () => {
  const token = generateCsrfToken();
  const hash = hashCsrfToken(token);
  assert.equal(hash.length, 64);
  assert.ok(verifyCsrfTokenAgainstHash(token, hash));
  assert.equal(verifyCsrfTokenAgainstHash(token + 'x', hash), false);
});

test('timingSafeEqualHex rejects length mismatch', () => {
  assert.equal(timingSafeEqualHex('aa', 'aabb'), false);
});