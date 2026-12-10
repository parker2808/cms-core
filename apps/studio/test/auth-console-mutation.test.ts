import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import {
  assertRepoAuthTreeClean,
  copyAuthSourcesToSandbox,
  createStudioLintSandbox,
  eslintSandboxMutant,
} from './auth-temp-sandbox.ts';

type MutantTarget = {
  label: string;
  source: string;
  insertAfter: string;
  insertLine: string;
};

const SENTINEL_STDIO = 'r6-eslint-disable-member-stdout-sentinel';

const ESLINT_MUTANTS: MutantTarget[] = [
  {
    label: 'session callback console',
    source: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async session({ session, user }) {',
    insertLine: '        console.log((session as { sessionToken?: string }).sessionToken);',
  },
  {
    label: 'signIn callback console',
    source: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async signIn({ account, profile }) {',
    insertLine: '        console.log(account?.access_token);',
  },
  {
    label: 'createSession console',
    source: 'src/server/auth/studio-adapter.ts',
    insertAfter: 'async createSession({ sessionToken, userId, expires }) {',
    insertLine: '      console.log(sessionToken);',
  },
  {
    label: 'getSessionAndUser console',
    source: 'src/server/auth/studio-adapter.ts',
    insertAfter: 'async getSessionAndUser(sessionToken) {',
    insertLine: '      console.log(sessionToken);',
  },
  {
    label: 'updateSession console',
    source: 'src/server/auth/studio-adapter.ts',
    insertAfter: 'async updateSession({ sessionToken }) {',
    insertLine: '      console.log(sessionToken);',
  },
  {
    label: 'linkAccount console',
    source: 'src/server/auth/studio-adapter.ts',
    insertAfter: 'async linkAccount(account) {',
    insertLine: '      console.log(account.access_token);',
  },
  {
    label: 'createSession stdout.write',
    source: 'src/server/auth/studio-adapter.ts',
    insertAfter: 'async createSession({ sessionToken, userId, expires }) {',
    insertLine: '      process.stdout.write(sessionToken);',
  },
  {
    label: 'owner reset console',
    source: 'src/server/auth/sign-in-policy.ts',
    insertAfter: '  testHooks: OwnerConcurrencyTestHooks = {},\n): Promise<SignInDecision> {',
    insertLine: '  console.log(githubId);',
  },
  {
    label: 'events signIn aliased stdout',
    source: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async signIn({ user, account }) {',
    insertLine:
      '        const w = process.stdout.write.bind(process.stdout);\n        w(String(account?.access_token ?? ""));',
  },
  {
    label: 'events signOut aliased stdout',
    source: 'src/server/auth/studio-auth-config.ts',
    insertAfter: 'async signOut(message) {',
    insertLine:
      '        const w = process.stdout.write.bind(process.stdout);\n        w(String(message && typeof message === "object" ? "x" : ""));',
  },
  {
    label: 'disableMember aliased stdout',
    source: 'src/server/auth/member-status-service.ts',
    insertAfter: '): Promise<void> {\n  await setMemberStatus',
    insertLine: `  const w = process.stdout.write.bind(process.stdout);\n  w("${SENTINEL_STDIO}");\n`,
  },
];

function eslintOnSandboxCopy(target: MutantTarget): { status: number; output: string } {
  const sandbox = createStudioLintSandbox();
  try {
    copyAuthSourcesToSandbox(sandbox, [target.source]);
    return eslintSandboxMutant(sandbox, target.source, target.insertAfter, target.insertLine);
  } finally {
    sandbox.cleanup();
  }
}

for (const target of ESLINT_MUTANTS) {
  test(`eslint kills sandbox mutation: ${target.label}`, () => {
    const result = eslintOnSandboxCopy(target);
    assert.notEqual(result.status, 0, `expected eslint failure for ${target.label}`);
    assert.match(result.output, /no-console|restricted/, result.output);
  });
}

after(() => {
  assertRepoAuthTreeClean();
});