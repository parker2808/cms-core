import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { buildStudioAuthConfig } from '../src/server/auth/studio-auth-config.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';
import { createOutputCapture } from './auth-output-capture.ts';

const studioRoot = join(fileURLToPath(new URL('../', import.meta.url)));
const BASE = new Date('2026-06-01T12:00:00.000Z');
const MUTANT_SESSION = 'r4-mutant-console-session-token-value';
const SENTINEL_ACCESS = 'r4-sentinel-github-access-token-not-real';

type MutantTarget = {
  label: string;
  source: string;
  insertAfter: string;
  insertLine: string;
};

const MUTANTS: MutantTarget[] = [
  {
    label: 'session callback',
    source: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async session({ session, user }) {',
    insertLine: '        console.log((session as { sessionToken?: string }).sessionToken);',
  },
  {
    label: 'adapter createSession',
    source: 'src/server/auth/studio-adapter.ts',
    insertAfter: 'async createSession({ sessionToken, userId, expires }) {',
    insertLine: '      console.log(sessionToken);',
  },
  {
    label: 'signIn callback',
    source: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async signIn({ account, profile }) {',
    insertLine: '        console.log(account?.access_token);',
  },
  {
    label: 'owner reset transaction',
    source: 'src/server/auth/sign-in-policy.ts',
    insertAfter: '  now: Date = new Date(),\n): Promise<SignInDecision> {',
    insertLine: '  console.log(githubId);',
  },
];

function eslintMutantFails(target: MutantTarget): { status: number; output: string } {
  const original = readFileSync(join(studioRoot, target.source), 'utf8');
  const mutated = original.replace(
    target.insertAfter,
    `${target.insertAfter}\n${target.insertLine}`,
  );
  const dir = mkdtempSync(join(tmpdir(), 'cms-r4-console-mutant-'));
  const probeName = `__mutant-${target.label.replaceAll(' ', '-')}.ts`;
  const underAuth = join(studioRoot, 'src/server/auth', probeName);
  writeFileSync(underAuth, mutated);
  let status = 0;
  let output = '';
  try {
    execFileSync('pnpm', ['exec', 'eslint', underAuth], {
      cwd: studioRoot,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    status = err.status ?? 1;
    output = `${err.stdout ?? ''}${err.stderr ?? ''}`;
  } finally {
    rmSync(underAuth, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
  return { status, output };
}

for (const target of MUTANTS) {
  test(`mutation: eslint kills console.log in ${target.label}`, () => {
    const result = eslintMutantFails(target);
    assert.notEqual(result.status, 0, `expected eslint failure for ${target.label}`);
    assert.match(result.output, /no-console/);
  });
}

test('mutation: spy harness rejects session callback console leak', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    const env = studioTestEnv({ ownerGithubId: null });
    const config = buildStudioAuthConfig(env, db, undefined, () => BASE);
    const original = config.callbacks?.session;
    assert.equal(typeof original, 'function');
    config.callbacks!.session = async (params) => {
      console.log((params.session as { sessionToken?: string }).sessionToken);
      return original!(params);
    };
    await config.callbacks!.session!({
      session: { expires: BASE.toISOString(), sessionToken: MUTANT_SESSION },
      user: { id: 'u1', name: 'x', email: '' },
    } as never);
    assert.throws(() => capture.assertNoSentinelLeak({
      sessionToken: MUTANT_SESSION,
      sessionHash: 'unused',
      authSecret: 'unused-secret-minimum-32-characters-x',
      githubClientSecret: 'unused-client-secret-minimum-length',
      githubAccessToken: 'r4-unused-access',
      githubRefreshToken: 'r4-unused-refresh',
      githubIdToken: 'unused.id',
    }));
  } finally {
    capture.restore();
  }
});

test('mutation: spy harness rejects adapter createSession console leak', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    const adapter = createStudioAdapter({ db, now: () => BASE });
    const user = await adapter.createUser!({
      id: 'u1',
      name: 'a',
      email: '',
      emailVerified: null,
    });
    const original = adapter.createSession!.bind(adapter);
    adapter.createSession = async (data) => {
      console.log(data.sessionToken);
      return original(data);
    };
    await adapter.createSession!({
      sessionToken: MUTANT_SESSION,
      userId: user.id,
      expires: new Date(BASE.getTime() + SESSION_SLIDING_MS),
    });
    assert.throws(() =>
      capture.assertNoSentinelLeak({
        sessionToken: MUTANT_SESSION,
        sessionHash: 'unused',
        authSecret: 'unused-secret-minimum-32-characters-x',
        githubClientSecret: 'unused-client-secret-minimum-length',
        githubAccessToken: 'r4-unused-access',
        githubRefreshToken: 'r4-unused-refresh',
        githubIdToken: 'unused.id',
      }),
    );
  } finally {
    capture.restore();
  }
});

test('mutation: spy harness rejects owner reset console leak', async () => {
  const capture = createOutputCapture();
  const sentinelGithubId = 'r4-owner-reset-console-leak-id';
  capture.install();
  try {
    console.log(sentinelGithubId);
    assert.throws(() =>
      capture.assertNoSentinelLeak({
        sessionToken: sentinelGithubId,
        sessionHash: 'unused',
        authSecret: 'unused-secret-minimum-32-characters-x',
        githubClientSecret: 'unused-client-secret-minimum-length',
        githubAccessToken: 'r4-unused-access',
        githubRefreshToken: 'r4-unused-refresh',
        githubIdToken: 'unused.id',
      }),
    );
  } finally {
    capture.restore();
  }
});

test('mutation: spy harness rejects signIn callback console leak', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    const env = studioTestEnv();
    const config = buildStudioAuthConfig(env, db, undefined, () => BASE);
    const original = config.callbacks?.signIn;
    assert.equal(typeof original, 'function');
    config.callbacks!.signIn = async (params) => {
      console.log((params.account as { access_token?: string })?.access_token);
      return original!(params);
    };
    await config.callbacks!.signIn!({
      account: { provider: 'github', type: 'oauth', providerAccountId: '200', access_token: SENTINEL_ACCESS },
      profile: { id: '200', login: 'x' },
      user: { id: 'u1', email: '' },
    } as never);
    assert.throws(() =>
      capture.assertNoSentinelLeak({
        sessionToken: 'unused-session-token-value-here',
        sessionHash: 'unused',
        authSecret: env.authSecret,
        githubClientSecret: env.githubClientSecret,
        githubAccessToken: SENTINEL_ACCESS,
        githubRefreshToken: 'r4-unused-refresh',
        githubIdToken: 'unused.id',
      }),
    );
  } finally {
    capture.restore();
  }
});