import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createSandboxLinter,
  createStudioLintSandbox,
  runSandboxEslintStdin,
} from './auth-temp-sandbox.ts';

const studioRoot = join(fileURLToPath(new URL('../', import.meta.url)));

type ParityCase = { id: string; relPath: string; source: string };

const TRAP_HEADER = `type Db = { auditLog: { update: (args: unknown) => Promise<unknown> }; $executeRawUnsafe: (sql: string) => Promise<unknown> };
export async function lintTrap(db: Db): Promise<void> {
`;
const TRAP_FOOTER = '}\n';

const PARITY_CASES: ParityCase[] = [
  {
    id: 'clean-export',
    relPath: 'src/server/auth/owner-active-lock.ts',
    source: 'export function noop(): void {}\n',
  },
  {
    id: 'raw-sql-unsafe',
    relPath: 'src/server/audit/audit-repository.ts',
    source: `${TRAP_HEADER}  await db.$executeRawUnsafe("DELETE FROM AuditLog");\n${TRAP_FOOTER}`,
  },
  {
    id: 'restricted-console',
    relPath: 'src/server/auth/sign-in-policy.ts',
    source: 'console.log("probe");\n',
  },
  {
    id: 'restricted-import-node-console',
    relPath: 'src/server/auth/studio-adapter.ts',
    source: "import { log } from 'node:console';\nlog('probe');\n",
  },
  {
    id: 'reflect-get-guard',
    relPath: 'src/server/db/create-db.ts',
    source: 'const x = Reflect.get({}, "auditLog");\nvoid x;\n',
  },
  {
    id: 'eslint-disable-next-line',
    relPath: 'src/server/auth/member-status-service.ts',
    source: '// eslint-disable-next-line no-console\nconsole.log("probe");\n',
  },
  {
    id: 'fatal-parse',
    relPath: 'src/server/audit/login-denied.ts',
    source: 'export const broken = (\n',
  },
  {
    id: 'unused-disable-directive',
    relPath: 'src/server/ratelimit/rate-limit-bucket.ts',
    source: '/* eslint-disable no-console -- unused */\nexport const x = 1;\n',
  },
  {
    id: 'bracket-raw-call',
    relPath: 'src/server/structured-log/__matrix-lint-probe.ts',
    source: `${TRAP_HEADER}  await db['$executeRawUnsafe']('DELETE FROM AuditLog');\n${TRAP_FOOTER}`,
  },
  {
    id: 'prisma-sql-tag',
    relPath: 'app/api/auth/session/route.ts',
    source: `${TRAP_HEADER}  await db.$executeRawUnsafe("DELETE FROM AuditLog");\n${TRAP_FOOTER}`,
  },
  {
    id: 'alias-console',
    relPath: 'src/server/auth/sign-in-policy.ts',
    source: 'const c = console;\nc.log("probe");\n',
  },
  {
    id: 'globalThis-console',
    relPath: 'src/server/auth/sign-in-policy.ts',
    source: 'globalThis.console.log("probe");\n',
  },
];

const IGNORED_REL = 'src/generated/__parity-ignore-probe.ts';

function ruleLineSetFromJson(stdout: string): Set<string> {
  const parsed = JSON.parse(stdout) as Array<{
    messages: Array<{ ruleId: string | null; line: number; severity: number; message: string }>;
  }>;
  const set = new Set<string>();
  for (const file of parsed) {
    for (const msg of file.messages) {
      if (msg.severity < 2) {
        continue;
      }
      const ruleId =
        msg.ruleId ??
        (msg.message.includes('Parsing error') ? 'parsing-error' : 'error-no-rule');
      set.add(`${ruleId}@${msg.line}`);
    }
  }
  return set;
}

function ruleLineSetFromStylish(output: string): Set<string> {
  const set = new Set<string>();
  for (const line of output.replace(/\r\n/g, '\n').split('\n')) {
    const parsing = line.match(/^\s*(\d+):\d+\s+error\s+Parsing error/i);
    if (parsing) {
      set.add(`parsing-error@${parsing[1]}`);
      continue;
    }
    const withRule = line.match(/^\s*(\d+):\d+\s+error\s+.+\s+([\w@/-]+)\s*$/);
    if (withRule) {
      set.add(`${withRule[2]}@${withRule[1]}`);
    }
  }
  return set;
}

function normalizeStylish(output: string): string {
  const lines = output.replace(/\r\n/g, '\n').split('\n');
  const kept = lines.filter(
    (line) => !/^\/.*\/apps\/studio\//.test(line) && line.trim() !== '',
  );
  return kept.join('\n').replace(/\n$/, '');
}

function unsetForceColorEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.FORCE_COLOR;
  return env;
}

test('ESLint API parity vs CLI on fixed probe sample', async () => {
  const lockVersion = JSON.parse(
    readFileSync(join(studioRoot, 'node_modules/eslint/package.json'), 'utf8'),
  ).version as string;
  assert.equal(lockVersion, '10.13.0');

  const sandbox = createStudioLintSandbox();
  try {
    mkdirSync(join(sandbox.studioDir, 'src/generated'), { recursive: true });
    writeFileSync(join(sandbox.studioDir, IGNORED_REL), 'export const ignored = 1;\n');

    const linter = await createSandboxLinter(sandbox);
    const { ESLint } = await import('eslint');
    assert.equal(ESLint.version, '10.13.0');

    const prevEnv = process.env;
    process.env = unsetForceColorEnv();
    try {
      for (const probe of PARITY_CASES) {
        const apiResult = await linter.lintText(probe.source, probe.relPath);
        const cliJson = runSandboxEslintStdin(sandbox, probe.relPath, probe.source, [
          '--format',
          'json',
        ]);
        const cliStylish = runSandboxEslintStdin(sandbox, probe.relPath, probe.source);
        assert.equal(apiResult.status, cliJson.status, `status ${probe.id}`);
        const apiRules = ruleLineSetFromStylish(apiResult.output);
        const cliRules = ruleLineSetFromJson(cliJson.output);
        assert.deepEqual(apiRules, cliRules, `rule lines ${probe.id}`);
        assert.equal(
          normalizeStylish(apiResult.output),
          normalizeStylish(cliStylish.output),
          `stylish body ${probe.id}`,
        );
      }

      const ignoredSource = 'export const ignored = 1;\n';
      const cliIgnored = runSandboxEslintStdin(sandbox, IGNORED_REL, ignoredSource);
      assert.equal(cliIgnored.status, 0, 'CLI warns on ignored paths with exit 0');
      await assert.rejects(
        () => linter.lintText(ignoredSource, IGNORED_REL),
        /ignored|vacuity/i,
        'API must throw on ignored path',
      );
    } finally {
      process.env = prevEnv;
    }
  } finally {
    sandbox.cleanup();
  }
});