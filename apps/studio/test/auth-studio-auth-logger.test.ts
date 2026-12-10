import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

import { sessionCookieName } from '../src/server/auth/auth-env.ts';
import { invokeStudioAuthHttp } from '../src/server/auth/auth-http.ts';
import { buildStudioAuthConfig } from '../src/server/auth/studio-auth-config.ts';
import { createStudioAuthLogger } from '../src/server/auth/studio-auth-logger.ts';
import { hashSessionToken } from '../src/server/auth/token-hash.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';
import { buildSentinels, withOutputCapture } from './auth-output-capture.ts';
import { copyAuthSourcesToSandbox, createStudioLintSandbox } from './auth-temp-sandbox.ts';

const BASE = new Date('2026-06-01T12:00:00.000Z');
const SENTINEL = 'r6-auth-logger-sentinel-do-not-emit';
const ATTACK_CODE = 'EvilNotListed';

const studioRootFromTest = join(fileURLToPath(new URL('../', import.meta.url)));

function parseLogCode(line: string): string {
  return (JSON.parse(line) as { code?: string }).code ?? '';
}

test('buildStudioAuthConfig sets debug false and wires studio logger', () => {
  const db = createAuthTestDb(() => BASE);
  const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, () => BASE);
  assert.equal(config.debug, false);
  const src = readFileSync(join(studioRootFromTest, 'src/server/auth/studio-auth-config.ts'), 'utf8');
  assert.match(src, /logger:\s*options\.logger\s*\?\?\s*createStudioAuthLogger\(\)/);
  assert.equal(typeof config.logger?.error, 'function');
  assert.equal(typeof config.logger?.debug, 'function');
});

test('studio auth logger maps allowlisted string codes', () => {
  const lines: string[] = [];
  const logger = createStudioAuthLogger((line) => lines.push(line));
  (logger.error as (code: unknown) => void)('SignInError');
  assert.equal(parseLogCode(lines[0]!), 'SignInError');
  const blob = lines.join('');
  assert.ok(!blob.includes(SENTINEL));
  assert.ok(!blob.includes('stack'));
});

test('studio auth logger maps attacker-chosen and unknown codes to unknown', () => {
  const lines: string[] = [];
  const logger = createStudioAuthLogger((line) => lines.push(line));
  (logger.error as (code: unknown) => void)(ATTACK_CODE);
  assert.equal(parseLogCode(lines[0]!), 'unknown');
  lines.length = 0;
  (logger.error as (code: unknown) => void)(null);
  assert.equal(parseLogCode(lines[0]!), 'unknown');
  lines.length = 0;
  (logger.error as (code: unknown) => void)('AccessDenied');
  assert.equal(parseLogCode(lines[0]!), 'AccessDenied');
  assert.ok(!lines.join('').includes(SENTINEL));
  lines.length = 0;
  (logger.error as (code: unknown) => void)('AdapterError');
  assert.equal(parseLogCode(lines[0]!), 'AdapterError');
  assert.ok(!lines.join('').includes(SENTINEL));
});

test('studio auth logger maps Error name sentinel to unknown', () => {
  const lines: string[] = [];
  const logger = createStudioAuthLogger((line) => lines.push(line));
  const err = new Error('payload must not appear');
  err.name = SENTINEL;
  logger.error(err);
  assert.equal(parseLogCode(lines[0]!), 'unknown');
  assert.ok(!lines.join('').includes(SENTINEL));
  assert.ok(!lines.join('').includes('payload must not appear'));
});

test('audit append failure uses structured logger without options.logger', async () => {
  await withOutputCapture(async (capture) => {
    const db = createAuthTestDb(() => BASE);
    db.auditLog.create = (async () => {
      throw new Error('audit down');
    }) as unknown as typeof db.auditLog.create;
    const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, () => BASE);
    await config.events!.signIn!({
      user: { id: 'u1' },
      account: { providerAccountId: '1' },
    } as never);
    const blob = capture.blob();
    assert.ok(blob.includes('audit-append-failed'));
    assert.ok(!blob.includes('audit down'));
  });
});

test('studio auth logger warn keeps Auth.js warning codes', () => {
  const lines: string[] = [];
  const logger = createStudioAuthLogger((line) => lines.push(line));
  logger.warn('debug-enabled');
  assert.equal((JSON.parse(lines[0]!) as { event?: string }).event, 'auth.warn');
  assert.equal(parseLogCode(lines[0]!), 'debug-enabled');
  lines.length = 0;
  (logger.warn as (code: unknown) => void)(ATTACK_CODE);
  assert.equal(parseLogCode(lines[0]!), 'unknown');
});

test('buildStudioAuthConfig without options uses structured logger on Error sentinel name', async () => {
  await withOutputCapture(async (capture) => {
    const db = createAuthTestDb(() => BASE);
    const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, () => BASE);
    const err = new Error('inner');
    err.name = SENTINEL;
    const logger = config.logger;
    assert.equal(typeof logger?.error, 'function');
    logger!.error!(err);
    capture.assertNoSentinelLeak(
      buildSentinels({
        sessionToken: SENTINEL,
        sessionHash: 'x',
        authSecret: 'x'.repeat(32),
        githubClientSecret: 'x'.repeat(32),
        githubAccessToken: 'x',
        githubRefreshToken: 'x',
        githubIdToken: 'x',
      }),
    );
    const blob = capture.blob();
    assert.ok(blob.includes('unknown'));
    assert.ok(!blob.includes(SENTINEL));
    assert.ok(!blob.includes('inner'));
  });
});

test('Auth default logger on db failure does not emit sentinel', async () => {
  await withOutputCapture(async (capture) => {
    const db = createAuthTestDb(() => BASE);
    await db.member.create({
      data: { githubId: '42', login: 'a', role: 'owner', status: 'active' },
    });
    const member = [...db.__members.values()][0]!;
    const userId = 'u-sess';
    await db.member.update({ where: { id: member.id }, data: { userId } });
    Reflect.set(db.member, 'findUnique', async () => {
      throw Object.assign(new Error(SENTINEL), { name: 'AdapterError' });
    });
    const env = studioTestEnv({ ownerGithubId: null });
    const token = 'r6-session-token-for-http-path';
    const tokenHash = hashSessionToken(token);
    await db.session.create({
      data: {
        tokenHash,
        csrfHash: 'csrf',
        userId,
        expires: new Date(BASE.getTime() + 60_000),
        createdAt: BASE,
        lastSeenAt: BASE,
        uaLabel: null,
      },
    });
    const res = await invokeStudioAuthHttp(
      new Request('http://127.0.0.1:3000/api/auth/session', {
        headers: { cookie: `${sessionCookieName()}=${token}` },
      }),
      { env, db, now: () => BASE },
    );
    assert.ok(res.status >= 400 || res.status === 200);
    const blob = capture.blob();
    assert.ok(!blob.includes(SENTINEL));
    assert.ok(!blob.includes('inner'));
  });
});

test('mutant allowlist bypass in sandbox logger emits attacker code', async () => {
  const sandbox = createStudioLintSandbox();
  try {
    copyAuthSourcesToSandbox(sandbox, ['src/server/auth/studio-auth-logger.ts']);
    const structuredDest = join(sandbox.studioDir, 'src/server/structured-log.ts');
    mkdirSync(dirname(structuredDest), { recursive: true });
    cpSync(join(studioRootFromTest, 'src/server/structured-log.ts'), structuredDest);
    const abs = join(sandbox.studioDir, 'src/server/auth/studio-auth-logger.ts');
    let text = readFileSync(abs, 'utf8');
    text = text.replace(
      /return ALLOWED_AUTH_ERROR_CODES\.has\(code\) \? code : 'unknown';/,
      "return code;",
    );
    writeFileSync(abs, text);
    const mod = await import(
      `${pathToFileURL(abs).href}?mutant=${Date.now()}`
    );
    const lines: string[] = [];
    mod.createStudioAuthLogger((line: string) => lines.push(line)).error(ATTACK_CODE);
    assert.equal(parseLogCode(lines[0]!), ATTACK_CODE);
  } finally {
    sandbox.cleanup();
  }
});

test('harness catches process.stdout.write sentinel', async () => {
  const sentinel = 'r6-harness-stdout-sentinel-token';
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
  const sentinel = 'r6-harness-stderr-sentinel-token';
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