import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { failureKeyFor } from '../src/server/delivery/service.ts';

// S6 P6 failure-limiter key (design section 4): HMAC with the audit IP pepper over `delivery.fail:<ip>`. The pepper is
// generated at run time. The first test runs with no pepper, because the loaded config is cached inside service.ts after
// the first successful load; the file runs tests in order.

const PEPPER_ENV = ['AUDIT_IP_PEPPER_CURRENT', 'AUDIT_IP_PEPPER_1'] as const;
const CLIENT_IP = '203.0.113.7';

function clearPepperEnv(): void {
  for (const key of PEPPER_ENV) delete process.env[key];
}

test('with no pepper configured, the key is null and nothing throws', () => {
  clearPepperEnv();
  assert.equal(failureKeyFor(CLIENT_IP), null);
});

test('with a pepper and a client IP, the key is a 64-character hex HMAC, stable per IP, and differs per IP', () => {
  process.env.AUDIT_IP_PEPPER_CURRENT = '1';
  process.env.AUDIT_IP_PEPPER_1 = randomBytes(32).toString('hex');
  try {
    const key = failureKeyFor(CLIENT_IP);
    assert.ok(key !== null, 'a key is returned');
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.equal(failureKeyFor(CLIENT_IP), key, 'the same IP gives the same key');
    assert.notEqual(failureKeyFor('198.51.100.9'), key, 'another IP gives another key');
  } finally {
    clearPepperEnv();
  }
});

test('an IP that cannot be normalized gets a null key, never a raw-IP key', () => {
  assert.equal(failureKeyFor('not-an-address'), null);
  assert.equal(failureKeyFor(`${CLIENT_IP}:8080`), null, 'ip:port forms are refused');
});
