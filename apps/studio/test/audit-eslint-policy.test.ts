import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import {
  createStudioLintSandbox,
  eslintSandboxProbeAt,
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

const SCOPED_LINT_DIRS = [
  'src/server/auth',
  'src/server/db',
  'src/server/audit',
  'src/server/ratelimit',
] as const;

const AUDIT_WIDE_LINT_DIRS = ['src/server/structured-log'] as const;

const STDIO_TRAP_CASES: Array<{ name: string; body: string }> = [
  { name: 'emitWarning', body: "process.emitWarning('trap');\n" },
  {
    name: 'console destructure',
    body: 'const { log } = console;\nlog("trap");\n',
  },
  { name: 'process alias stdout', body: "const p = process;\np.stdout.write('trap');\n" },
];

const AUDIT_MUTATION_TRAPS: Array<{ name: string; line: string }> = [
  { name: 'auditLog.update', line: '  await db.auditLog.update({ where: { id: "x" }, data: { outcome: "ok" } });\n' },
  {
    name: 'auditLog.updateMany',
    line: '  await db.auditLog.updateMany({ where: { id: "x" }, data: { outcome: "ok" } });\n',
  },
  { name: 'auditLog.delete', line: '  await db.auditLog.delete({ where: { id: "x" } });\n' },
  { name: 'auditLog.deleteMany', line: '  await db.auditLog.deleteMany({ where: { id: "x" } });\n' },
  {
    name: 'auditLog.upsert',
    line: '  await db.auditLog.upsert({ where: { id: "x" }, create: {}, update: {} });\n',
  },
  {
    name: 'auditLog.createMany',
    line: '  await db.auditLog.createMany({ data: [{ action: "x", outcome: "ok" }] });\n',
  },
  { name: 'auditIp.update', line: '  await db.auditIp.update({ where: { auditId: "x" }, data: { keyVer: 1 } });\n' },
  {
    name: 'auditIp.delete',
    line: '  await db.auditIp.delete({ where: { auditId: "x" } });\n',
  },
  {
    name: 'auditIp.deleteMany',
    line: '  await db.auditIp.deleteMany({ where: { auditId: "x" } });\n',
  },
  {
    name: 'aliased auditLog update',
    line: '  const a = db.auditLog;\n  await a.update({ where: { id: "x" }, data: { outcome: "ok" } });\n',
  },
  {
    name: 'destructured auditLog',
    line: '  const { auditLog } = db;\n  await auditLog.update({ where: { id: "x" }, data: { outcome: "ok" } });\n',
  },
  {
    name: 'bracket auditLog update',
    line: "  await db['auditLog'].update({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
  },
  {
    name: 'literal computed auditLog update',
    line: "  await db.auditLog['update']({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
  },
  {
    name: 'variable model key update',
    line: "  const k = 'auditLog' as const;\n  await db[k].update({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
  },
  {
    name: 'variable method key update',
    line: "  const m = 'update' as const;\n  await db.auditLog[m]({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
  },
  {
    name: 'auditLog update method reference',
    line: '  const f = db.auditLog.update;\n  await f({ where: { id: "x" }, data: { outcome: "ok" } });\n',
  },
  {
    name: 'prisma extends',
    line: '  void db.$extends({});\n',
  },
  {
    name: 'executeRawUnsafe AuditLog',
    line: '  await db.$executeRawUnsafe("DELETE FROM AuditLog");\n',
  },
  {
    name: 'queryRawUnsafe AuditIp',
    line: '  await db.$queryRawUnsafe("DELETE FROM AuditIp");\n',
  },
  {
    name: 'executeRaw template AuditLog',
    line: '  await db.$executeRaw`UPDATE AuditLog SET outcome = ${"ok"} WHERE id = ${"x"}`;\n',
  },
  {
    name: 'queryRaw template AuditIp',
    line: '  await db.$queryRaw`DELETE FROM AuditIp WHERE auditId = ${"x"}`;\n',
  },
  {
    name: 'destructured executeRaw',
    line: '  const { $executeRaw } = db;\n  await $executeRaw`DELETE FROM AuditLog`;\n',
  },
];

function runTrapSuite(dir: string) {
  for (const trap of STDIO_TRAP_CASES) {
    test(`lint blocks ${trap.name} in ${dir} (S2e + audit scope)`, () => {
      const sandbox = createStudioLintSandbox();
      try {
        const rel = `${dir}/__lint-trap-${trap.name.replaceAll(/\s+/g, '-')}.ts`;
        const result = eslintSandboxProbeAt(sandbox, rel, trap.body);
        assert.notEqual(result.status, 0, `expected eslint failure for ${trap.name} in ${dir}`);
        assert.match(result.output, /restricted|no-console/i);
      } finally {
        sandbox.cleanup();
      }
    });
  }

  for (const trap of AUDIT_MUTATION_TRAPS) {
    test(`lint blocks ${trap.name} in ${dir} (P1-1 sandbox)`, () => {
      const sandbox = createStudioLintSandbox();
      try {
        const rel = `${dir}/__lint-trap-${trap.name.replaceAll(/[^a-z0-9]+/gi, '-')}.ts`;
        const body = `${TRAP_HEADER}${trap.line}${TRAP_FOOTER}`;
        const result = eslintSandboxProbeAt(sandbox, rel, body);
        assert.notEqual(result.status, 0, `expected eslint failure for ${trap.name} in ${dir}`);
        assert.match(result.output, /append-only|restricted|AuditLog|Raw SQL/i);
      } finally {
        sandbox.cleanup();
      }
    });
  }
}

for (const dir of SCOPED_LINT_DIRS) {
  runTrapSuite(dir);
}

for (const dir of AUDIT_WIDE_LINT_DIRS) {
  const wideTraps = AUDIT_MUTATION_TRAPS.filter(
    (trap) => !/Raw|executeRaw|queryRaw/i.test(trap.name),
  );
  for (const trap of wideTraps) {
    test(`lint blocks ${trap.name} in ${dir} (audit wide scope)`, () => {
      const sandbox = createStudioLintSandbox();
      try {
        const rel = `${dir}/__lint-trap-wide-${trap.name.replaceAll(/[^a-z0-9]+/gi, '-')}.ts`;
        const body = `${TRAP_HEADER}${trap.line}${TRAP_FOOTER}`;
        const result = eslintSandboxProbeAt(sandbox, rel, body);
        assert.notEqual(result.status, 0, `expected eslint failure for ${trap.name} in ${dir}`);
        assert.match(result.output, /append-only|restricted|AuditLog/i);
      } finally {
        sandbox.cleanup();
      }
    });
  }
}

after(() => {
  /* sandbox-only probes; nothing written under repo src */
});