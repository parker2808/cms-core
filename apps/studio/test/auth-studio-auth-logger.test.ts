import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildStudioAuthConfig } from '../src/server/auth/studio-auth-config.ts';
import { createStudioAuthLogger } from '../src/server/auth/studio-auth-logger.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';
import { withOutputCapture } from './auth-output-capture.ts';

const BASE = new Date('2026-06-01T12:00:00.000Z');
const SENTINEL = 'r5-auth-logger-sentinel-do-not-emit';

test('buildStudioAuthConfig sets debug false', () => {
  const db = createAuthTestDb(() => BASE);
  const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, () => BASE);
  assert.equal(config.debug, false);
});

test('studio auth logger emits allowlisted code only, never error payload', () => {
  const lines: string[] = [];
  const logger = createStudioAuthLogger((line) => {
    lines.push(line);
  });
  logger.error('SignInError', { message: SENTINEL, stack: SENTINEL, cause: SENTINEL });
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]!) as { event?: string; code?: string };
  assert.equal(parsed.event, 'auth.error');
  assert.equal(parsed.code, 'SignInError');
  const blob = lines.join('');
  assert.ok(!blob.includes(SENTINEL));
  assert.ok(!blob.includes('stack'));
  assert.ok(!blob.includes('message'));
});

test('harness catches process.stdout.write sentinel', async () => {
  const sentinel = 'r5-harness-stdout-sentinel-token';
  await withOutputCapture(async (capture) => {
    process.stdout.write(sentinel);
    assert.throws(() =>
      capture.assertNoSentinelLeak({
        sessionToken: sentinel,
        sessionHash: 'x',
        authSecret: 'x'.repeat(32),
        githubClientSecret: 'x'.repeat(32),
        githubAccessToken: 'x',
        githubRefreshToken: 'x',
        githubIdToken: 'x',
      }),
    );
  });
});

test('harness catches process.stderr.write sentinel', async () => {
  const sentinel = 'r5-harness-stderr-sentinel-token';
  await withOutputCapture(async (capture) => {
    process.stderr.write(sentinel);
    assert.throws(() =>
      capture.assertNoSentinelLeak({
        sessionToken: sentinel,
        sessionHash: 'x',
        authSecret: 'x'.repeat(32),
        githubClientSecret: 'x'.repeat(32),
        githubAccessToken: 'x',
        githubRefreshToken: 'x',
        githubIdToken: 'x',
      }),
    );
  });
});