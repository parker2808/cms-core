import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import {
  createStudioLintSandbox,
  eslintSandboxProbeAt,
  studioRoot,
} from './auth-temp-sandbox.ts';

const TRAP_HEADER = `type Db = {
  auditLog: {
    create: (args: unknown) => Promise<unknown>;
    update: (args: unknown) => Promise<unknown>;
    updateMany: (args: unknown) => Promise<unknown>;
    delete: (args: unknown) => Promise<unknown>;
    deleteMany: (args: unknown) => Promise<unknown>;
    upsert: (args: unknown) => Promise<unknown>;
    createMany: (args: unknown) => Promise<unknown>;
  };
  auditIp: {
    update: (args: unknown) => Promise<unknown>;
    delete: (args: unknown) => Promise<unknown>;
    deleteMany: (args: unknown) => Promise<unknown>;
  };
  rateLimitBucket: {
    upsert: (args: unknown) => Promise<unknown>;
    deleteMany: (args: unknown) => Promise<unknown>;
  };
  $executeRaw: (strings: TemplateStringsArray, ...args: unknown[]) => Promise<unknown>;
  $queryRaw: (strings: TemplateStringsArray, ...args: unknown[]) => Promise<unknown>;
  $executeRawUnsafe: (sql: string, ...args: unknown[]) => Promise<unknown>;
  $queryRawUnsafe: (sql: string, ...args: unknown[]) => Promise<unknown>;
};
export async function lintTrap(db: Db): Promise<void> {
`;

const TRAP_FOOTER = '}\n';

const Prisma = { sql: (strings: TemplateStringsArray) => strings };

const SCOPED_LINT_DIRS = [
  'src/server/auth',
  'src/server/db',
  'src/server/audit',
  'src/server/ratelimit',
] as const;

const APP_WIDE_LINT_DIR = 'app/__lint-trap-route';
const SRC_WIDE_LINT_DIR = 'src/server/structured-log';

const STDIO_TRAP_CASES: Array<{ name: string; body: string }> = [
  { name: 'emitWarning', body: "process.emitWarning('trap');\n" },
  {
    name: 'console destructure',
    body: 'const { log } = console;\nlog("trap");\n',
  },
  { name: 'process alias stdout', body: "const p = process;\np.stdout.write('trap');\n" },
];

function firstSyntaxErrorLine(output: string): number {
  const match =
    output.match(/\n\s*(\d+):\d+\s+error\s+.*no-restricted-syntax/) ??
    output.match(/^\s*(\d+):\d+\s+error\s+.*no-restricted-syntax/m);
  return match ? Number(match[1]) : 0;
}

function lintTrapBody(inner: string): string {
  return `${TRAP_HEADER}${inner}${TRAP_FOOTER}`;
}

function lineNumberOfTrapLine(trapLine: string, body: string): number {
  const trimmed = trapLine.trim();
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.trim() === trimmed) {
      return i + 1;
    }
  }
  return 0;
}

function expectLintFail(sandbox: ReturnType<typeof createStudioLintSandbox>, rel: string, body: string) {
  const result = eslintSandboxProbeAt(sandbox, rel, body);
  assert.notEqual(result.status, 0, `expected eslint failure for ${rel}`);
  assert.match(result.output, /append-only|restricted|AuditLog|Raw SQL/i);
  return result;
}

const DESTRUCTURE_TRAP_CASES: Array<{ name: string; line: string; needle: string }> = [
  {
    name: 'destructure $queryRawUnsafe only',
    line: "  const { $queryRawUnsafe } = db;\n",
    needle: '$queryRawUnsafe',
  },
  {
    name: 'destructure renamed auditIp',
    line: '  const { auditIp: ip } = db;\n',
    needle: 'auditIp',
  },
  {
    name: 'destructure auditLog only',
    line: '  const { auditLog } = db;\n',
    needle: 'auditLog',
  },
  {
    name: 'assignment destructure auditLog',
    line: '  ({ auditLog } = db);\n',
    needle: 'auditLog',
  },
];

const BRACKET_TRAP_CASES: Array<{ name: string; line: string }> = [
  {
    name: 'nested bracket update call',
    line: "  await db['auditLog']['update']({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
  },
  {
    name: 'bracket model dot update',
    line: "  await db['auditLog'].update({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
  },
  {
    name: 'dot model bracket update',
    line: "  await db.auditLog['update']({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
  },
];

const RAW_SQL_TRAP_CASES: Array<{ name: string; line: string }> = [
  {
    name: 'executeRawUnsafe AuditLog',
    line: '  await db.$executeRawUnsafe("DELETE FROM AuditLog");\n',
  },
  {
    name: 'bracket executeRaw template',
    line: "  await db['$executeRaw']`DELETE FROM AuditLog`;\n",
  },
  {
    name: 'Prisma.sql executeRaw',
    line: '  await db.$executeRaw(Prisma.sql`DELETE FROM AuditLog`);\n',
  },
  {
    name: 'Prisma.raw queryRaw',
    line: "  await db.$queryRaw(Prisma.raw('DELETE FROM AuditIp'));\n",
  },
  {
    name: 'tagged Prisma.sql',
    line: '  const _x = Prisma.sql`DELETE FROM AuditLog`;\n',
  },
];

const AUDIT_MUTATION_TRAPS: Array<{ name: string; line: string }> = [
  { name: 'auditLog.update', line: '  await db.auditLog.update({ where: { id: "x" }, data: { outcome: "ok" } });\n' },
  {
    name: 'auditLog.createMany',
    line: '  await db.auditLog.createMany({ data: [{ action: "x", outcome: "ok" }] });\n',
  },
  {
    name: 'variable model key update',
    line: "  const k = 'auditLog' as const;\n  await db[k].update({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
  },
];

function runScopedTrapSuite(dir: string) {
  for (const trap of STDIO_TRAP_CASES) {
    test(`lint blocks ${trap.name} in ${dir} (S2e + audit scope)`, () => {
      const sandbox = createStudioLintSandbox();
      try {
        const rel = `${dir}/__lint-trap-${trap.name.replaceAll(/\s+/g, '-')}.ts`;
        const result = expectLintFail(sandbox, rel, trap.body);
        assert.match(result.output, /restricted|no-console/i);
      } finally {
        sandbox.cleanup();
      }
    });
  }

  for (const trap of DESTRUCTURE_TRAP_CASES) {
    test(`lint flags destructure line: ${trap.name} in ${dir}`, () => {
      const sandbox = createStudioLintSandbox();
      try {
        const rel = `${dir}/__lint-trap-destructure-${trap.name.replaceAll(/[^a-z0-9]+/gi, '-')}.ts`;
        const body = lintTrapBody(trap.line);
        const result = expectLintFail(sandbox, rel, body);
        const expectedLine = lineNumberOfTrapLine(trap.line, body);
        assert.equal(
          firstSyntaxErrorLine(result.output),
          expectedLine,
          `destructure violation must report on line ${expectedLine}, got:\n${result.output}`,
        );
      } finally {
        sandbox.cleanup();
      }
    });
  }

  for (const trap of BRACKET_TRAP_CASES) {
    test(`lint blocks ${trap.name} in ${dir}`, () => {
      const sandbox = createStudioLintSandbox();
      try {
        const rel = `${dir}/__lint-trap-bracket-${trap.name.replaceAll(/[^a-z0-9]+/gi, '-')}.ts`;
        expectLintFail(sandbox, rel, lintTrapBody(trap.line));
      } finally {
        sandbox.cleanup();
      }
    });
  }

  for (const trap of AUDIT_MUTATION_TRAPS) {
    test(`lint blocks ${trap.name} in ${dir}`, () => {
      const sandbox = createStudioLintSandbox();
      try {
        const rel = `${dir}/__lint-trap-${trap.name.replaceAll(/[^a-z0-9]+/gi, '-')}.ts`;
        expectLintFail(sandbox, rel, lintTrapBody(trap.line));
      } finally {
        sandbox.cleanup();
      }
    });
  }
}

for (const dir of SCOPED_LINT_DIRS) {
  runScopedTrapSuite(dir);
}

for (const trap of RAW_SQL_TRAP_CASES) {
  test(`lint blocks wide raw SQL: ${trap.name} in ${SRC_WIDE_LINT_DIR}`, () => {
    const sandbox = createStudioLintSandbox();
    try {
      const rel = `${SRC_WIDE_LINT_DIR}/__lint-trap-raw-${trap.name.replaceAll(/[^a-z0-9]+/gi, '-')}.ts`;
      const inner =
        trap.name === 'tagged Prisma.sql'
          ? `declare const Prisma: { sql: (s: TemplateStringsArray) => unknown };\n${trap.line}`
          : trap.line.startsWith('  await db.$executeRaw(Prisma')
            ? `declare const Prisma: { sql: (s: TemplateStringsArray) => unknown };\n${trap.line}`
            : trap.line.startsWith('  await db.$queryRaw(Prisma')
              ? `declare const Prisma: { raw: (s: string) => unknown };\n${trap.line}`
              : trap.line;
      expectLintFail(sandbox, rel, lintTrapBody(inner));
    } finally {
      sandbox.cleanup();
      void Prisma;
    }
  });

  test(`lint blocks app raw SQL: ${trap.name} in ${APP_WIDE_LINT_DIR}`, () => {
    const sandbox = createStudioLintSandbox();
    try {
      const rel = `${APP_WIDE_LINT_DIR}/handler.ts`;
      const inner =
        trap.name === 'tagged Prisma.sql'
          ? `declare const Prisma: { sql: (s: TemplateStringsArray) => unknown };\n${trap.line}`
          : trap.line;
      expectLintFail(sandbox, rel, lintTrapBody(inner));
    } finally {
      sandbox.cleanup();
    }
  });
}

test('owner-active-lock exemption passes lint with raw FOR UPDATE (passing proof)', () => {
  const sandbox = createStudioLintSandbox();
  try {
    const rel = 'src/server/auth/owner-active-lock.ts';
    cpSync(join(studioRoot, rel), join(sandbox.studioDir, rel));
    cpSync(join(studioRoot, 'src/server/auth/auth-db.ts'), join(sandbox.studioDir, 'src/server/auth/auth-db.ts'));
    const realSource = readFileSync(join(sandbox.studioDir, rel), 'utf8');
    const realProbe = eslintSandboxProbeAt(sandbox, rel, realSource);
    assert.equal(realProbe.status, 0, realProbe.output);
  } finally {
    sandbox.cleanup();
  }
});

after(() => {
  /* sandbox-only probes; nothing written under repo src */
});