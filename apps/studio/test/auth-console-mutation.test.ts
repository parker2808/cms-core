import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const studioRoot = join(fileURLToPath(new URL('../', import.meta.url)));

type MutantTarget = {
  label: string;
  source: string;
  insertAfter: string;
  insertLine: string;
};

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
    insertAfter: '  now: Date = new Date(),\n): Promise<SignInDecision> {',
    insertLine: '  console.log(githubId);',
  },
];

function eslintOnTmpCopy(target: MutantTarget): { status: number; output: string; tmpPath: string } {
  const original = readFileSync(join(studioRoot, target.source), 'utf8');
  const mutated = original.replace(
    target.insertAfter,
    `${target.insertAfter}\n${target.insertLine}`,
  );
  const tmpDir = mkdtempSync(join(tmpdir(), 'cms-r5-eslint-mutant-'));
  const tmpPath = join(tmpDir, target.source.split('/').pop() ?? 'mutant.ts');
  writeFileSync(tmpPath, mutated);
  const scopedProbe = join(
    studioRoot,
    'src/server/auth',
    `__eslint-mutant-${target.label.replaceAll(/[^a-z0-9]+/gi, '-')}.ts`,
  );
  writeFileSync(scopedProbe, mutated);
  let status = 0;
  let output = '';
  try {
    execFileSync('pnpm', ['exec', 'eslint', scopedProbe], {
      cwd: studioRoot,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    status = err.status ?? 1;
    output = `${err.stdout ?? ''}${err.stderr ?? ''}`;
  } finally {
    rmSync(scopedProbe, { force: true });
    rmSync(tmpDir, { recursive: true, force: true });
  }
  return { status, output, tmpPath };
}

for (const target of ESLINT_MUTANTS) {
  test(`eslint kills real-source mutation: ${target.label}`, () => {
    const result = eslintOnTmpCopy(target);
    assert.notEqual(result.status, 0, `expected eslint failure for ${target.label}`);
    assert.match(result.output, /no-console|restricted/, result.output);
  });
}