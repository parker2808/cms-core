import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readStudioAuthEnv, redactSentinels } from '../src/server/auth/auth-env.ts';

test('lazy config: importing auth-env without env does not throw', () => {
  assert.doesNotThrow(() => {
    const env = readStudioAuthEnv({ getEnv: () => undefined });
    assert.equal(env.authSecret, '');
  });
});

test('sentinel secrets never appear in redacted messages (P2-R27)', () => {
  const secret = 'studio-sentinel-secret-value-12345';
  const clientSecret = 'studio-sentinel-client-secret-67890';
  const message = `failure: ${secret} and ${clientSecret}`;
  const redacted = redactSentinels(message, {
    AUTH_SECRET: secret,
    AUTH_GITHUB_SECRET: clientSecret,
  });
  assert.ok(!redacted.includes(secret));
  assert.ok(!redacted.includes(clientSecret));
  assert.match(redacted, /\[redacted:AUTH_SECRET\]/);
});