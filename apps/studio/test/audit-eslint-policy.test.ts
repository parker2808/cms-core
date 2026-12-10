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
  };
  auditIp: {
    update: (args: unknown) => Promise<unknown>;
    delete: (args: unknown) => Promise<unknown>;
    deleteMany: (args: unknown) => Promise<unknown>;
  };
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
    name: 'prisma extends',
    line: '  void db.$extends({});\n',
  },
  {
    name: 'executeRawUnsafe',
    line: '  await db.$executeRawUnsafe("DELETE FROM AuditLog");\n',
  },
];

for (const dir of SCOPED_LINT_DIRS) {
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
}

for (const dir of SCOPED_LINT_DIRS) {
  for (const trap of AUDIT_MUTATION_TRAPS) {
    test(`lint blocks ${trap.name} in ${dir} (P1-1 sandbox)`, () => {
      const sandbox = createStudioLintSandbox();
      try {
        const rel = `${dir}/__lint-trap-${trap.name.replaceAll(/[^a-z0-9]+/gi, '-')}.ts`;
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