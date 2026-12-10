import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

import { SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';
import { buildSentinels, withOutputCapture } from './auth-output-capture.ts';

const studioRoot = join(fileURLToPath(new URL('../', import.meta.url)));
const BASE = new Date('2026-06-01T12:00:00.000Z');
const SENTINEL = 'r5-real-source-mutant-session-token';

function minimalSentinels() {
  return buildSentinels({
    sessionToken: SENTINEL,
    sessionHash: 'unused-hash',
    authSecret: 'unused-secret-minimum-32-characters-x',
    githubClientSecret: 'unused-client-secret-minimum-length',
    githubAccessToken: 'r5-unused-access-token-value',
    githubRefreshToken: 'r5-unused-refresh-token-value',
    githubIdToken: 'r5-unused-id-token-value',
  });
}

async function withMutatedSource(
  relPath: string,
  insertAfter: string,
  insertLine: string,
  run: () => Promise<void>,
) {
  const abs = join(studioRoot, relPath);
  const original = readFileSync(abs, 'utf8');
  if (!original.includes(insertAfter)) {
    throw new Error(`mutation anchor missing in ${relPath}`);
  }
  writeFileSync(abs, original.replace(insertAfter, `${insertAfter}\n${insertLine}`));
  try {
    await run();
  } finally {
    writeFileSync(abs, original);
  }
}

async function importFresh<T>(relPath: string): Promise<T> {
  const abs = join(studioRoot, relPath);
  const href = `${pathToFileURL(abs).href}?mut=${Date.now()}`;
  return import(href) as Promise<T>;
}

test('real source mutation: adapter createSession console.log fails spy', async () => {
  await withMutatedSource(
    'src/server/auth/studio-adapter.ts',
    'async createSession({ sessionToken, userId, expires }) {',
    '      console.log(sessionToken);',
    async () => {
      await withOutputCapture(async (capture) => {
        const { createStudioAdapter } =
          await importFresh<typeof import('../src/server/auth/studio-adapter.ts')>(
            'src/server/auth/studio-adapter.ts',
          );
        const db = createAuthTestDb(() => BASE);
        const adapter = createStudioAdapter({ db, now: () => BASE });
        const user = await adapter.createUser!({
          id: 'u1',
          name: 'a',
          email: '',
          emailVerified: null,
        });
        await adapter.createSession!({
          sessionToken: SENTINEL,
          userId: user.id,
          expires: new Date(BASE.getTime() + SESSION_SLIDING_MS),
        });
        assert.throws(() => capture.assertNoSentinelLeak(minimalSentinels()));
      });
    },
  );
});

test('real source mutation: adapter getSessionAndUser stdout.write fails spy', async () => {
  await withMutatedSource(
    'src/server/auth/studio-adapter.ts',
    'async getSessionAndUser(sessionToken) {',
    '      process.stdout.write(sessionToken);',
    async () => {
      await withOutputCapture(async (capture) => {
        const { createStudioAdapter } =
          await importFresh<typeof import('../src/server/auth/studio-adapter.ts')>(
            'src/server/auth/studio-adapter.ts',
          );
        const db = createAuthTestDb(() => BASE);
        const adapter = createStudioAdapter({ db, now: () => BASE });
        const user = await adapter.createUser!({
          id: 'u2',
          name: 'b',
          email: '',
          emailVerified: null,
        });
        await adapter.createSession!({
          sessionToken: SENTINEL,
          userId: user.id,
          expires: new Date(BASE.getTime() + SESSION_SLIDING_MS),
        });
        await adapter.getSessionAndUser!(SENTINEL);
        assert.throws(() => capture.assertNoSentinelLeak(minimalSentinels()));
      });
    },
  );
});

test('real source mutation: session callback console.log fails spy', async () => {
  await withMutatedSource(
    'src/server/auth/studio-auth-config.ts',
    'async session({ session, user }) {',
    '        console.log((session as { sessionToken?: string }).sessionToken);',
    async () => {
      await withOutputCapture(async (capture) => {
        const { buildStudioAuthConfig } =
          await importFresh<typeof import('../src/server/auth/studio-auth-config.ts')>(
            'src/server/auth/studio-auth-config.ts',
          );
        const db = createAuthTestDb(() => BASE);
        const config = buildStudioAuthConfig(studioTestEnv({ ownerGithubId: null }), db, undefined, () => BASE);
        const sessionCb = config.callbacks?.session;
        assert.equal(typeof sessionCb, 'function');
        await sessionCb!({
          session: { expires: BASE.toISOString(), sessionToken: SENTINEL },
          user: { id: 'u1', name: 'n', email: '' },
        } as never);
        assert.throws(() => capture.assertNoSentinelLeak(minimalSentinels()));
      });
    },
  );
});

test('real source mutation: signIn callback console.log fails spy', async () => {
  await withMutatedSource(
    'src/server/auth/studio-auth-config.ts',
    'async signIn({ account, profile }) {',
    '        console.log(account?.providerAccountId);',
    async () => {
      await withOutputCapture(async (capture) => {
        const { buildStudioAuthConfig } =
          await importFresh<typeof import('../src/server/auth/studio-auth-config.ts')>(
            'src/server/auth/studio-auth-config.ts',
          );
        const db = createAuthTestDb(() => BASE);
        await db.member.create({
          data: { githubId: '900', login: 'm', role: 'member', status: 'active' },
        });
        const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, () => BASE);
        const signIn = config.callbacks?.signIn;
        await signIn!({
          account: { provider: 'github', type: 'oauth', providerAccountId: SENTINEL },
          profile: { id: '900', login: 'm' },
          user: { id: 'u1', email: '' },
        } as never);
        assert.throws(() => capture.assertNoSentinelLeak(minimalSentinels()));
      });
    },
  );
});

test('real source mutation: owner reset console.log fails spy', async () => {
  await withMutatedSource(
    'src/server/auth/sign-in-policy.ts',
    '  now: Date = new Date(),\n): Promise<SignInDecision> {',
    '  console.log(githubId);',
    async () => {
      await withOutputCapture(async (capture) => {
        const { runOwnerRecoveryAndAllowlist } =
          await importFresh<typeof import('../src/server/auth/sign-in-policy.ts')>(
            'src/server/auth/sign-in-policy.ts',
          );
        const db = createAuthTestDb(() => BASE);
        await runOwnerRecoveryAndAllowlist(
          db,
          { ownerGithubId: '100', ownerReset: false },
          SENTINEL,
          'owner',
          BASE,
        );
        assert.throws(() => capture.assertNoSentinelLeak(minimalSentinels()));
      });
    },
  );
});