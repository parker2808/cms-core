import assert from 'node:assert/strict';
import { test } from 'node:test';

import { csrfCookieName } from '../src/server/auth/auth-env.ts';
import {
  formatClearCsrfCookie,
  formatCsrfSetCookie,
} from '../src/server/http/csrf-cookie.ts';

const BASE = new Date('2026-04-01T00:00:00.000Z');
const SESSION_END = new Date(BASE.getTime() + 3600_000);

test('CSRF cookie uses __Host- prefix and Secure in production', () => {
  const name = csrfCookieName({ nodeEnv: 'production', studioOrigin: 'https://studio.example' });
  assert.equal(name, '__Host-studio.csrf');
  const header = formatCsrfSetCookie('tok', SESSION_END, BASE, {
    nodeEnv: 'production',
    studioOrigin: 'https://studio.example',
  });
  assert.match(header, /^__Host-studio\.csrf=/);
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Secure/);
  assert.match(header, /Max-Age=3600/);
});

test('clear CSRF cookie uses Max-Age=0 with matching name', () => {
  const clearProd = formatClearCsrfCookie({
    nodeEnv: 'production',
    studioOrigin: 'https://studio.example',
  });
  assert.match(clearProd, /^__Host-studio\.csrf=/);
  assert.match(clearProd, /Max-Age=0/);
  assert.match(clearProd, /HttpOnly/);
  const clearLocal = formatClearCsrfCookie({ nodeEnv: 'development' });
  assert.match(clearLocal, /^studio\.csrf=/);
});