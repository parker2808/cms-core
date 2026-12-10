import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import {
  createStudioLintSandbox,
  eslintSandboxProbeAt,
} from './auth-temp-sandbox.ts';

const TRAP_HEADER = `type Db = {
  auditLog: {
    update: (args: unknown) => Promise<unknown>;
    updateMany: (args: unknown) => Promise<unknown>;
    delete: (args: unknown) => Promise<unknown>;
    deleteMany: (args: unknown) => Promise<unknown>;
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

const AUDIT_MUTATION_TRAPS: Array<{ name: string; line: string }> = [
  { name: 'auditLog.update', line: '  await db.auditLog.update({ where: { id: "x" }, data: { outcome: "ok" } });\n' },
  {
    name: 'auditLog.updateMany',
    line: '  await db.auditLog.updateMany({ where: { id: "x" }, data: { outcome: "ok" } });\n',
  },
  { name: 'auditLog.delete', line: '  await db.auditLog.delete({ where: { id: "x" } });\n' },
  { name: 'auditLog.deleteMany', line: '  await db.auditLog.deleteMany({ where: { id: "x" } });\n' },
  { name: 'auditIp.update', line: '  await db.auditIp.update({ where: { auditId: "x" }, data: { keyVer: 1 } });\n' },
  {
    name: 'auditIp.delete',
    line: '  await db.auditIp.delete({ where: { auditId: "x" } });\n',
  },
  {
    name: 'auditIp.deleteMany',
    line: '  await db.auditIp.deleteMany({ where: { auditId: "x" } });\n',
  },
];

for (const trap of AUDIT_MUTATION_TRAPS) {
  test(`lint blocks ${trap.name} under apps/studio (P2-R46 sandbox)`, () => {
    const sandbox = createStudioLintSandbox();
    try {
      const rel = `src/server/audit/__lint-trap-${trap.name.replaceAll('.', '-')}.ts`;
      const body = `${TRAP_HEADER}${trap.line}${TRAP_FOOTER}`;
      const result = eslintSandboxProbeAt(sandbox, rel, body);
      assert.notEqual(result.status, 0, `expected eslint failure for ${trap.name}`);
      assert.match(result.output, /append-only|restricted|AuditLog/i);
    } finally {
      sandbox.cleanup();
    }
  });
}

after(() => {
  /* sandbox-only probes; nothing written under repo src */
});