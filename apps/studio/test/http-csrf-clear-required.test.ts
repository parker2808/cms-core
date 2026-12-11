import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { csrfCookieName } from '../src/server/auth/auth-env.ts';
import { applySignOutCsrfCookieCleanup } from '../src/server/auth/signout-csrf-cleanup.ts';
import { formatClearCsrfCookie } from '../src/server/http/csrf-cookie.ts';
import { buildCsrfIssueResponse } from '../src/server/http/csrf-issue-response.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { copyAuthMutationTree, createStudioLintSandbox } from './auth-temp-sandbox.ts';
import { asStudioRequest, HTTP_TEST_ORIGIN } from './http-test-helpers.ts';

const BASE = new Date('2026-04-04T00:00:00.000Z');

function setCookieHeaders(response: Response): string[] {
  if (typeof response.headers.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  const raw = response.headers.get('set-cookie');
  return raw ? [raw] : [];
}

function hasClearCsrfCookie(headers: string[]): boolean {
  const name = csrfCookieName();
  return headers.some(
    (line) =>
      line.startsWith(`${name}=`) &&
      line.includes('Max-Age=0') &&
      line.includes('HttpOnly'),
  );
}

test('buildCsrfIssueResponse clears CSRF cookie on 401 (no session)', async () => {
  const db = createAuthTestDb(() => BASE);
  const response = await buildCsrfIssueResponse(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/session/csrf`, {
      method: 'GET',
      headers: { origin: HTTP_TEST_ORIGIN },
    }),
    { db, now: BASE, studioOrigin: HTTP_TEST_ORIGIN, mode: 'bootstrap' },
  );
  assert.equal(response.status, 401);
  assert.ok(hasClearCsrfCookie(setCookieHeaders(response)));
  assert.match(formatClearCsrfCookie(), /Max-Age=0/);
});

test('applySignOutCsrfCookieCleanup appends CSRF clear Set-Cookie', () => {
  const response = new Response(null, { status: 200 });
  applySignOutCsrfCookieCleanup(response, 'http://localhost:3000/api/auth/signout');
  assert.ok(hasClearCsrfCookie(setCookieHeaders(response)));
});

function patchFile(sandboxDir: string, relPath: string, from: string, to: string) {
  const abs = join(sandboxDir, relPath);
  const source = readFileSync(abs, 'utf8');
  if (!source.includes(from)) throw new Error(`anchor missing in ${relPath}`);
  writeFileSync(abs, source.replace(from, to));
}

test('mutation: omit 401 CSRF clear allows response without Max-Age=0 cookie', async () => {
  const sandbox = createStudioLintSandbox();
  try {
    copyAuthMutationTree(sandbox);
    patchFile(
      sandbox.studioDir,
      'src/server/http/csrf-issue-response.ts',
      "    response.headers.append('set-cookie', formatClearCsrfCookie());",
      '    void formatClearCsrfCookie;',
    );
    const href = `${pathToFileURL(join(sandbox.studioDir, 'src/server/http/csrf-issue-response.ts')).href}?m=${Date.now()}`;
    const { buildCsrfIssueResponse: buildImpl } = (await import(href)) as typeof import('../src/server/http/csrf-issue-response.ts');
    const db = createAuthTestDb(() => BASE);
    const response = await buildImpl(
      asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/session/csrf`, {
        method: 'GET',
        headers: { origin: HTTP_TEST_ORIGIN },
      }),
      { db, now: BASE, studioOrigin: HTTP_TEST_ORIGIN, mode: 'bootstrap' },
    );
    assert.equal(response.status, 401);
    assert.equal(hasClearCsrfCookie(setCookieHeaders(response)), false);
  } finally {
    sandbox.cleanup();
  }
});

test('mutation: omit signout CSRF clear drops Max-Age=0 cookie', async () => {
  const sandbox = createStudioLintSandbox();
  try {
    copyAuthMutationTree(sandbox);
    patchFile(
      sandbox.studioDir,
      'src/server/auth/signout-csrf-cleanup.ts',
      "    response.headers.append('set-cookie', formatClearCsrfCookie());",
      '    void formatClearCsrfCookie;',
    );
    const href = `${pathToFileURL(join(sandbox.studioDir, 'src/server/auth/signout-csrf-cleanup.ts')).href}?m=${Date.now()}`;
    const { applySignOutCsrfCookieCleanup: applyImpl } = (await import(href)) as typeof import('../src/server/auth/signout-csrf-cleanup.ts');
    const response = new Response(null, { status: 200 });
    applyImpl(response, 'http://localhost:3000/api/auth/signout');
    assert.equal(hasClearCsrfCookie(setCookieHeaders(response)), false);
  } finally {
    sandbox.cleanup();
  }
});