import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loginStateFromQuery, safeReturnPath } from '../src/client/login-state.ts';
import { invokeStudioAuthHttp } from '../src/server/auth/auth-http.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';

const BASE = new Date('2026-06-01T12:00:00.000Z');
const silentLogger = { error() {}, warn() {}, debug() {} };

const HOSTILE: ReadonlyArray<readonly [string, string]> = [
  ['protocol-relative', '//evil.com'],
  ['triple slash', '///evil.com'],
  ['backslash after slash', '/\\evil.com'],
  ['double backslash', '\\\\evil.com'],
  ['mixed slash and backslash', '/\\/evil.com'],
  ['backslash in path', '/a\\b'],
  ['encoded slashes', '/%2F%2Fevil.com'],
  ['lower-case encoded slashes', '/%2f%2fevil.com'],
  ['encoded backslash', '/%5Cevil.com'],
  ['encoded dots', '/%2e%2e/evil.com'],
  ['encoded dots and slashes', '/%2e%2e%2f%2fevil.com'],
  ['dot-dot then double slash', '/..//evil.com'],
  ['single dot then double slash', '/.//evil.com'],
  ['double slash inside path', '/a//b'],
  ['tab after slash', '/\t/evil.com'],
  ['tab inside path', '/a\tb'],
  ['newline after slash', '/\n/evil.com'],
  ['carriage return after slash', '/\r/evil.com'],
  ['nul', '/\u0000/evil.com'],
  ['DEL', '/a\u007fb'],
  ['non-ASCII letter', '/café'],
  ['non-breaking space', '/ evil.com'],
  ['absolute https URL', 'https://evil.com'],
  ['absolute https URL with slash', 'https://evil.com/'],
  ['javascript scheme', 'javascript:alert(1)'],
  ['colon after slash', '/https:/evil.com'],
  ['userinfo after slash', '/@evil.com'],
  ['userinfo inside path', '/a@example.com'],
  ['no leading slash', 'evil.com'],
  ['leading space', ' /dashboard'],
  ['empty string', ''],
];

const SAFE: ReadonlyArray<string> = [
  '/',
  '/dashboard',
  '/settings/members',
  '/projects/abc-1?tab=2',
  '/a/b#section',
  '/a/./b',
  '/a/b/..',
];

test('safeReturnPath rejects every hostile input with "/"', () => {
  for (const [label, input] of HOSTILE) {
    assert.equal(safeReturnPath(input), '/', label);
  }
});

test('safeReturnPath keeps plain same-origin paths unchanged', () => {
  for (const input of SAFE) {
    assert.equal(safeReturnPath(input), input, input);
  }
});

test('safeReturnPath output never resolves off-origin or to a // prefix', () => {
  const inputs = [...HOSTILE.map(([, input]) => input), ...SAFE];
  for (const input of inputs) {
    const out = safeReturnPath(input);
    const resolved = new URL(out, 'https://studio.invalid');
    assert.equal(resolved.origin, 'https://studio.invalid', input);
    assert.equal(resolved.pathname.startsWith('//'), false, input);
  }
});

test('safeReturnPath length limit is 2048 characters inclusive', () => {
  const atLimit = `/${'a'.repeat(2047)}`;
  assert.equal(atLimit.length, 2048);
  assert.equal(safeReturnPath(atLimit), atLimit);
  const overLimit = `/${'a'.repeat(2048)}`;
  assert.equal(safeReturnPath(overLimit), '/');
  assert.equal(safeReturnPath(`/${'a'.repeat(100_000)}`), '/');
});

test('safeReturnPath rejects non-string values', () => {
  const values: unknown[] = [
    undefined,
    null,
    0,
    1,
    true,
    false,
    ['/dashboard'],
    {},
    { toString: () => '/dashboard' },
    new String('/dashboard'),
  ];
  for (const value of values) {
    assert.equal(safeReturnPath(value), '/', String(value));
  }
});

test('rule: leading slash is required ("evil.com")', () => {
  assert.equal(safeReturnPath('evil.com'), '/');
});

test('rule: no double slash anywhere ("/a//b")', () => {
  assert.equal(safeReturnPath('/a//b'), '/');
});

test('rule: no backslash anywhere ("/a\\b")', () => {
  assert.equal(safeReturnPath('/a\\b'), '/');
});

test('rule: no percent-encoding ("/%2e%2e/evil.com")', () => {
  assert.equal(safeReturnPath('/%2e%2e/evil.com'), '/');
});

test('rule: no colon or at-sign ("/a:b" and "/a@b")', () => {
  assert.equal(safeReturnPath('/a:b'), '/');
  assert.equal(safeReturnPath('/a@b'), '/');
});

test('rule: printable ASCII only ("/a\\tb" and "/café")', () => {
  assert.equal(safeReturnPath('/a\tb'), '/');
  assert.equal(safeReturnPath('/café'), '/');
});

test('rule: at most 2048 characters (2049 rejected)', () => {
  assert.equal(safeReturnPath(`/${'a'.repeat(2048)}`), '/');
});

test('loginStateFromQuery maps the login URL states', () => {
  assert.equal(loginStateFromQuery({}), 'idle');
  assert.equal(loginStateFromQuery({ reason: 'other' }), 'idle');
  assert.equal(loginStateFromQuery({ reason: 'expired' }), 'expired');
  assert.equal(loginStateFromQuery({ error: 'OAuthCallbackError' }), 'cancelled');
  assert.equal(loginStateFromQuery({ error: 'AccessDenied' }), 'unavailable');
  assert.equal(loginStateFromQuery({ error: ['OAuthCallbackError', 'x'] }), 'unavailable');
  assert.equal(loginStateFromQuery({ error: 'OAuthCallbackError', reason: 'expired' }), 'cancelled');
});

test('GitHub cancel (error=access_denied) reaches /login with error=OAuthCallbackError', async () => {
  const res = await invokeStudioAuthHttp(
    new Request(
      'http://127.0.0.1:3000/api/auth/callback/github?error=access_denied&error_description=The+user+has+denied+your+application+access.&state=abc',
    ),
    {
      env: studioTestEnv(),
      db: createAuthTestDb(() => BASE),
      now: () => BASE,
      logger: silentLogger,
    },
  );
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get('location') ?? '', 'http://127.0.0.1:3000');
  assert.equal(location.pathname, '/login');
  assert.equal(location.searchParams.get('error'), 'OAuthCallbackError');
  assert.equal(loginStateFromQuery({ error: location.searchParams.get('error') }), 'cancelled');
});
