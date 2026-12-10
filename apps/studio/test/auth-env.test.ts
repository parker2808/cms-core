import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  isLocalDevSessionCookie,
  readStudioAuthEnv,
  redactSentinels,
  sessionCookieName,
  sessionCookieOptions,
} from '../src/server/auth/auth-env.ts';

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

test('cookie: production default is __Host- and secure (P2-1)', () => {
  assert.equal(isLocalDevSessionCookie({ nodeEnv: 'production', studioOrigin: null }), false);
  const name = sessionCookieName({ nodeEnv: 'production', studioOrigin: null });
  assert.equal(name, '__Host-studio.session');
  const opts = sessionCookieOptions({ nodeEnv: 'production', studioOrigin: null });
  assert.equal(opts.secure, true);
  assert.equal(opts.httpOnly, true);
  assert.equal(opts.sameSite, 'lax');
  assert.equal(opts.path, '/');
});

test('cookie: Vercel preview without STUDIO_ORIGIN stays secure', () => {
  const name = sessionCookieName({ nodeEnv: 'production', studioOrigin: null });
  assert.equal(name, '__Host-studio.session');
  assert.equal(sessionCookieOptions({ nodeEnv: 'production', studioOrigin: null }).secure, true);
});

test('cookie: production with http non-localhost origin stays secure', () => {
  assert.equal(
    isLocalDevSessionCookie({
      nodeEnv: 'production',
      studioOrigin: 'http://studio.example.com',
    }),
    false,
  );
  assert.equal(
    sessionCookieName({ nodeEnv: 'production', studioOrigin: 'http://studio.example.com' }),
    '__Host-studio.session',
  );
});

test('cookie: local dev http localhost uses plain name', () => {
  assert.equal(
    isLocalDevSessionCookie({ nodeEnv: 'production', studioOrigin: 'http://localhost:3000' }),
    true,
  );
  const name = sessionCookieName({ nodeEnv: 'development', studioOrigin: 'http://localhost:3000' });
  assert.equal(name, 'studio.session');
  assert.equal(sessionCookieOptions({ nodeEnv: 'development' }).secure, false);
});

test('mutation: flipping secure default would change preview cookie', () => {
  const name = sessionCookieName({ nodeEnv: 'production', studioOrigin: null });
  assert.notEqual(name, 'studio.session');
});