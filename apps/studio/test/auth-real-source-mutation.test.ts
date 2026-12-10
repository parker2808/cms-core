import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';
import { buildSentinels, withOutputCapture } from './auth-output-capture.ts';
import {
  assertRepoAuthTreeClean,
  copyAuthMutationTree,
  createStudioLintSandbox,
  type StudioSandbox,
} from './auth-temp-sandbox.ts';

const BASE = new Date('2026-06-01T12:00:00.000Z');
const SENTINEL = 'r6-real-source-mutant-session-token';

function minimalSentinels() {
  return buildSentinels({
    sessionToken: SENTINEL,
    sessionHash: 'unused-hash',
    authSecret: 'unused-secret-minimum-32-characters-x',
    githubClientSecret: 'unused-client-secret-minimum-length',
    githubAccessToken: 'r6-unused-access-token-value',
    githubRefreshToken: 'r6-unused-refresh-token-value',
    githubIdToken: 'r6-unused-id-token-value',
  });
}

async function importSandboxModule<T>(sandbox: StudioSandbox, relPath: string): Promise<T> {
  const abs = join(sandbox.studioDir, relPath);
  const href = `${pathToFileURL(abs).href}?sandbox=${Date.now()}`;
  return import(href) as Promise<T>;
}

async function withSandboxMutatedSource(
  relPath: string,
  insertAfter: string,
  insertLine: string,
  run: (sandbox: StudioSandbox) => Promise<void>,
) {
  const sandbox = createStudioLintSandbox();
  copyAuthMutationTree(sandbox);
  const abs = join(sandbox.studioDir, relPath);
  const original = readFileSync(abs, 'utf8');
  if (!original.includes(insertAfter)) {
    sandbox.cleanup();
    throw new Error(`mutation anchor missing in sandbox ${relPath}`);
  }
  writeFileSync(abs, original.replace(insertAfter, `${insertAfter}\n${insertLine}`));
  try {
    await run(sandbox);
  } finally {
    sandbox.cleanup();
  }
}

const SPY_MUTANTS: Array<{
  name: string;
  relPath: string;
  insertAfter: string;
  insertLine: string;
  run: (sandbox: StudioSandbox) => Promise<void>;
}> = [
  {
    name: 'adapter createSession console.log',
    relPath: 'src/server/auth/studio-adapter.ts',
    insertAfter: 'async createSession({ sessionToken, userId, expires }) {',
    insertLine: '      console.log(sessionToken);',
    run: async (sandbox) => {
      await withOutputCapture(async (capture) => {
        const { createStudioAdapter } =
          await importSandboxModule<typeof import('../src/server/auth/studio-adapter.ts')>(
            sandbox,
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
  },
  {
    name: 'adapter getSessionAndUser stdout.write',
    relPath: 'src/server/auth/studio-adapter.ts',
    insertAfter: 'async getSessionAndUser(sessionToken) {',
    insertLine: '      process.stdout.write(sessionToken);',
    run: async (sandbox) => {
      await withOutputCapture(async (capture) => {
        const { createStudioAdapter } =
          await importSandboxModule<typeof import('../src/server/auth/studio-adapter.ts')>(
            sandbox,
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
  },
  {
    name: 'session callback console.log',
    relPath: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async session({ session, user }) {',
    insertLine: '        console.log((session as { sessionToken?: string }).sessionToken);',
    run: async (sandbox) => {
      await withOutputCapture(async (capture) => {
        const { buildStudioAuthConfig } =
          await importSandboxModule<typeof import('../src/server/auth/studio-auth-config.ts')>(
            sandbox,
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
  },
  {
    name: 'signIn callback console.log',
    relPath: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async signIn({ account, profile }) {',
    insertLine: '        console.log(account?.providerAccountId);',
    run: async (sandbox) => {
      await withOutputCapture(async (capture) => {
        const { buildStudioAuthConfig } =
          await importSandboxModule<typeof import('../src/server/auth/studio-auth-config.ts')>(
            sandbox,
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
  },
  {
    name: 'owner reset console.log',
    relPath: 'src/server/auth/sign-in-policy.ts',
    insertAfter: '  testHooks: OwnerConcurrencyTestHooks = {},\n): Promise<SignInDecision> {',
    insertLine: '  console.log(githubId);',
    run: async (sandbox) => {
      await withOutputCapture(async (capture) => {
        const { runOwnerRecoveryAndAllowlist } =
          await importSandboxModule<typeof import('../src/server/auth/sign-in-policy.ts')>(
            sandbox,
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
  },
  {
    name: 'events signIn aliased stdout',
    relPath: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async signIn({ user, account }) {',
    insertLine:
      '        const w = process.stdout.write.bind(process.stdout);\n        w(String(account?.access_token ?? SENTINEL));',
    run: async (sandbox) => {
      await withOutputCapture(async (capture) => {
        const { buildStudioAuthConfig } =
          await importSandboxModule<typeof import('../src/server/auth/studio-auth-config.ts')>(
            sandbox,
            'src/server/auth/studio-auth-config.ts',
          );
        const db = createAuthTestDb(() => BASE);
        const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, () => BASE);
        const signInEvent = config.events?.signIn;
        assert.equal(typeof signInEvent, 'function');
        await signInEvent!({
          user: { id: 'u-ev', name: 'n' },
          account: {
            provider: 'github',
            type: 'oauth',
            providerAccountId: '1',
            access_token: SENTINEL,
          },
        } as never);
        assert.throws(() => capture.assertNoSentinelLeak(minimalSentinels()));
      });
    },
  },
  {
    name: 'events signOut aliased stdout',
    relPath: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async signOut(message) {',
    insertLine: `        const w = process.stdout.write.bind(process.stdout);\n        w("${SENTINEL}");`,
    run: async (sandbox) => {
      await withOutputCapture(async (capture) => {
        const { buildStudioAuthConfig } =
          await importSandboxModule<typeof import('../src/server/auth/studio-auth-config.ts')>(
            sandbox,
            'src/server/auth/studio-auth-config.ts',
          );
        const db = createAuthTestDb(() => BASE);
        const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, () => BASE);
        const signOutEvent = config.events?.signOut;
        assert.equal(typeof signOutEvent, 'function');
        await signOutEvent!({ session: { userId: 'u-out' } } as never);
        assert.throws(() => capture.assertNoSentinelLeak(minimalSentinels()));
      });
    },
  },
  {
    name: 'disableMember aliased stdout',
    relPath: 'src/server/auth/member-status-service.ts',
    insertAfter: '): Promise<void> {\n  await setMemberStatus',
    insertLine: `  const w = process.stdout.write.bind(process.stdout);\n  w("${SENTINEL}");\n`,
    run: async (sandbox) => {
      await withOutputCapture(async (capture) => {
        const { disableMember } =
          await importSandboxModule<typeof import('../src/server/auth/member-status-service.ts')>(
            sandbox,
            'src/server/auth/member-status-service.ts',
          );
        const db = createAuthTestDb(() => BASE);
        const member = await db.member.create({
          data: { githubId: '77', login: 'v', role: 'member', status: 'active' },
        });
        const owner = await db.member.create({
          data: { githubId: '78', login: 'o', role: 'owner', status: 'active' },
        });
        await disableMember(db, member.id, owner.id, BASE);
        assert.throws(() => capture.assertNoSentinelLeak(minimalSentinels()));
      });
    },
  },
];

for (const mutant of SPY_MUTANTS) {
  test(`sandbox source mutation spy kills: ${mutant.name}`, async () => {
    await withSandboxMutatedSource(mutant.relPath, mutant.insertAfter, mutant.insertLine, mutant.run);
  });
}

after(() => {
  assertRepoAuthTreeClean();
});