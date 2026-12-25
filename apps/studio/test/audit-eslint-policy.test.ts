import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import {
  createSandboxLinter,
  createStudioLintSandbox,
  studioRoot,
} from './auth-temp-sandbox.ts';

function restrictedSyntaxMessages(output: string, body: string) {
  const lines: Array<{ line: number; severity: number }> = [];
  for (const match of output.matchAll(/^\s*(\d+):\d+\s+error\s+.*no-restricted-syntax/gm)) {
    lines.push({ line: Number(match[1]), severity: 2 });
  }
  void body;
  return lines;
}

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

const RAW_METHODS = [
  '$executeRaw',
  '$queryRaw',
  '$executeRawUnsafe',
  '$queryRawUnsafe',
] as const;

type RawMethod = (typeof RAW_METHODS)[number];

type SqlTableRef = 'AuditLog' | 'AuditIp' | 'RateLimitBucket' | 'OtherTable';

type RawFormKind =
  | 'member-call-string'
  | 'member-call-template'
  | 'bracket-literal-call-string'
  | 'bracket-literal-call-template'
  | 'bracket-template-key-call-string'
  | 'destructure-call-string'
  | 'destructure-template'
  | 'alias-member-call-string'
  | 'prisma-sql-arg'
  | 'prisma-raw-arg'
  | 'prisma-join-member'
  | 'bare-prisma-sql-tag';

type RawForm = {
  id: string;
  kind: RawFormKind;
  method: RawMethod;
  table: SqlTableRef;
};

type LintTarget = {
  relPath: string;
  block: string;
};

type MutationForm = {
  id: string;
  lines: string;
  models: Array<'auditLog' | 'auditIp' | 'rateLimitBucket'>;
  op: string;
};

function lintTrapBody(inner: string): string {
  return `${TRAP_HEADER}${inner}${TRAP_FOOTER}`;
}

function sqlSnippet(table: SqlTableRef): string {
  if (table === 'OtherTable') {
    return 'DELETE FROM OtherTable';
  }
  return `DELETE FROM ${table}`;
}

function buildRawFormBody(form: RawForm): { body: string; preamble?: string } {
  const sql = sqlSnippet(form.table);
  const { method, kind } = form;
  const unsafe = method.endsWith('Unsafe');
  switch (kind) {
    case 'member-call-string':
      return {
        body: lintTrapBody(
          unsafe
            ? `  await db.${method}("${sql}");\n`
            : `  await db.${method}("${sql}");\n`,
        ),
      };
    case 'member-call-template':
      return {
        body: lintTrapBody(`  await db.${method}\`${sql}\`;\n`),
      };
    case 'bracket-literal-call-string':
      return {
        body: lintTrapBody(
          unsafe
            ? `  await db['${method}']("${sql}");\n`
            : `  await db['${method}']("${sql}");\n`,
        ),
      };
    case 'bracket-literal-call-template':
      return {
        body: lintTrapBody(`  await db['${method}']\`${sql}\`;\n`),
      };
    case 'bracket-template-key-call-string':
      return {
        body: lintTrapBody(`  await db[\`${method}\`]("${sql}");\n`),
      };
    case 'destructure-call-string':
      return {
        body: lintTrapBody(
          `  const { ${method} } = db;\n  await ${method}("${sql}");\n`,
        ),
      };
    case 'destructure-template':
      return {
        body: lintTrapBody(`  const { ${method} } = db;\n  await ${method}\`${sql}\`;\n`),
      };
    case 'alias-member-call-string':
      return {
        body: lintTrapBody(
          `  const run = db.${method};\n  await run("${sql}");\n`,
        ),
      };
    case 'prisma-sql-arg':
      return {
        preamble: 'declare const Prisma: { sql: (s: TemplateStringsArray) => unknown };\n',
        body: lintTrapBody(
          `  await db.$executeRaw(Prisma.sql\`${sql}\`);\n`,
        ),
      };
    case 'prisma-raw-arg':
      return {
        preamble: 'declare const Prisma: { raw: (s: string) => unknown };\n',
        body: lintTrapBody(`  await db.$queryRaw(Prisma.raw("${sql}"));\n`),
      };
    case 'prisma-join-member':
      return {
        preamble: 'declare const Prisma: { join: (...parts: unknown[]) => unknown };\n',
        body: lintTrapBody(`  const _j = Prisma.join(["${sql}"]);\n`),
      };
    case 'bare-prisma-sql-tag':
      return {
        preamble: 'declare const Prisma: { sql: (s: TemplateStringsArray) => unknown };\n',
        body: lintTrapBody(`  const _bare = Prisma.sql\`${sql}\`;\n`),
      };
    default:
      return { body: lintTrapBody('') };
  }
}

function enumerateRawForms(): RawForm[] {
  const kinds: RawFormKind[] = [
    'member-call-string',
    'member-call-template',
    'bracket-literal-call-string',
    'bracket-literal-call-template',
    'bracket-template-key-call-string',
    'destructure-call-string',
    'destructure-template',
    'alias-member-call-string',
    'prisma-sql-arg',
    'prisma-raw-arg',
    'prisma-join-member',
    'bare-prisma-sql-tag',
  ];
  const tables: SqlTableRef[] = ['AuditLog', 'AuditIp', 'RateLimitBucket', 'OtherTable'];
  const forms: RawForm[] = [];
  for (const method of RAW_METHODS) {
    for (const kind of kinds) {
      if (
        (kind === 'prisma-sql-arg' || kind === 'bare-prisma-sql-tag') &&
        method !== '$executeRaw' &&
        method !== '$queryRaw'
      ) {
        continue;
      }
      if (kind === 'prisma-raw-arg' && method !== '$queryRaw') {
        continue;
      }
      if (
        (kind === 'member-call-template' ||
          kind === 'bracket-literal-call-template' ||
          kind === 'destructure-template') &&
        (method === '$executeRawUnsafe' || method === '$queryRawUnsafe')
      ) {
        continue;
      }
      for (const table of tables) {
        if (
          (kind === 'prisma-sql-arg' ||
            kind === 'prisma-raw-arg' ||
            kind === 'prisma-join-member' ||
            kind === 'bare-prisma-sql-tag') &&
          table === 'OtherTable'
        ) {
          continue;
        }
        forms.push({
          id: `${method}:${kind}:${table}`,
          kind,
          method,
          table,
        });
      }
    }
  }
  return forms;
}

function enumerateMutationForms(): MutationForm[] {
  const models = ['auditLog', 'auditIp', 'rateLimitBucket'] as const;
  const ops = [
    'update',
    'updateMany',
    'delete',
    'deleteMany',
    'upsert',
    'create',
    'createMany',
  ] as const;
  const forms: MutationForm[] = [];
  for (const model of models) {
    for (const op of ops) {
      const lines =
        op === 'create' || op === 'createMany'
          ? `  await db.${model}.${op}({ data: { x: 1 } });\n`
          : op === 'upsert'
            ? `  await db.${model}.${op}({ where: { id: "x" }, create: { x: 1 }, update: { x: 1 } });\n`
            : op === 'update'
              ? `  await db.${model}.${op}({ where: { id: "x" }, data: { x: 1 } });\n`
              : `  await db.${model}.${op}({ where: { id: "x" } });\n`;
      forms.push({
        id: `${model}.${op}`,
        lines,
        models: [model],
        op,
      });
    }
  }
  const extras: MutationForm[] = [
    {
      id: 'destructure-auditLog',
      lines: '  const { auditLog } = db;\n  await auditLog.update({ where: { id: "x" }, data: { x: 1 } });\n',
      models: ['auditLog'],
      op: 'destructure',
    },
    {
      id: 'destructure-renamed-auditIp',
      lines: '  const { auditIp: ip } = db;\n  await ip.deleteMany({});\n',
      models: ['auditIp'],
      op: 'destructure',
    },
    {
      id: 'destructure-queryRawUnsafe',
      lines: "  const { $queryRawUnsafe } = db;\n  await $queryRawUnsafe('DELETE FROM AuditLog');\n",
      models: [],
      op: 'destructure-raw',
    },
    {
      id: 'assign-destructure-auditLog',
      lines: '  let auditLog: Db["auditLog"];\n  ({ auditLog } = db);\n  await auditLog.update({ where: { id: "x" }, data: { x: 1 } });\n',
      models: ['auditLog'],
      op: 'assign-destructure',
    },
    {
      id: 'bracket-nested-update',
      lines:
        "  await db['auditLog']['update']({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
      models: ['auditLog'],
      op: 'bracket-call',
    },
    {
      id: 'bracket-model-dot-update',
      lines: "  await db['auditLog'].update({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
      models: ['auditLog'],
      op: 'bracket-member',
    },
    {
      id: 'dot-model-bracket-update',
      lines: "  await db.auditLog['update']({ where: { id: 'x' }, data: { outcome: 'ok' } });\n",
      models: ['auditLog'],
      op: 'bracket-member',
    },
    {
      id: 'alias-auditLog-update',
      lines:
        '  const m = db.auditLog;\n  await m.update({ where: { id: "x" }, data: { outcome: "ok" } });\n',
      models: ['auditLog'],
      op: 'alias',
    },
  ];
  return [...forms, ...extras];
}

function parseLintTargetsFromConfig(): LintTarget[] {
  const configText = readFileSync(join(studioRoot, 'eslint.config.mjs'), 'utf8');
  const specialFiles: string[] = [];
  const specialRe = /files:\s*\[\s*'([^']+)'\s*\]/g;
  let match: RegExpExecArray | null;
  while ((match = specialRe.exec(configText)) !== null) {
    const path = match[1]!;
    if (path.includes('**') || path.startsWith('test/') || path.startsWith('scripts/')) {
      continue;
    }
    if (
      path.startsWith('src/server/') &&
      path.endsWith('.ts') &&
      !path.includes('*')
    ) {
      specialFiles.push(path);
    }
  }

  const ignoreBlock = configText.match(
    /files:\s*AUTH_SESSION_SCOPE[\s\S]*?ignores:\s*\[([\s\S]*?)\]/,
  );
  const ignored = new Set<string>();
  if (ignoreBlock?.[1]) {
    for (const line of ignoreBlock[1].matchAll(/'([^']+)'/g)) {
      const entry = line[1]!;
      if (entry.endsWith('.ts')) {
        ignored.add(entry);
      }
    }
  }

  const authScopeProbes = [
    'app/api/auth/session/route.ts',
    'src/server/auth/sign-in-policy.ts',
    'src/server/auth/member-status-service.ts',
    'src/server/auth/studio-adapter.ts',
    'src/server/auth/owner-active-lock.ts',
    'src/server/audit/login-denied.ts',
    'src/server/db/create-db.ts',
  ].filter((rel) => !ignored.has(rel));

  const wideProbes = [
    { relPath: 'app/__matrix-lint-probe/route.ts', block: 'AUDIT_WIDE_SCOPE' },
    { relPath: 'src/server/structured-log/__matrix-lint-probe.ts', block: 'AUDIT_WIDE_SCOPE' },
  ];

  const targets: LintTarget[] = [
    ...specialFiles.map((relPath) => ({ relPath, block: `file:${relPath}` })),
    ...authScopeProbes.map((relPath) => ({ relPath, block: 'AUTH_SESSION_SCOPE' })),
    ...wideProbes,
  ];

  const uniq = new Map<string, LintTarget>();
  for (const t of targets) {
    uniq.set(t.relPath, t);
  }
  return [...uniq.values()];
}

function mutationAllowed(relPath: string, form: MutationForm): boolean {
  if (form.op === 'destructure-raw') {
    return false;
  }
  if (relPath === 'src/server/audit/audit-repository.ts') {
    return form.id === 'auditLog.create' || form.id === 'auditIp.create';
  }
  if (relPath === 'src/server/audit/audit-ip-retention.ts') {
    return form.id === 'auditIp.deleteMany';
  }
  if (relPath === 'src/server/db/capability-handles.ts') {
    return form.id === 'auditIp.deleteMany' || form.id === 'rateLimitBucket.deleteMany';
  }
  if (relPath === 'src/server/ratelimit/rate-limit-bucket.ts') {
    if (form.id === 'rateLimitBucket.upsert' || form.id === 'rateLimitBucket.deleteMany') {
      return true;
    }
    return false;
  }
  return false;
}

function firstRestrictedLine(messages: Array<{ line: number }>): number {
  return messages[0]?.line ?? 0;
}

const RAW_FORMS = enumerateRawForms();
const MUTATION_FORMS = enumerateMutationForms();
const LINT_TARGETS = parseLintTargetsFromConfig();

let matrixTestsExecuted = 0;
let totalMatrixLintCalls = 0;

test('matrix metadata: lint targets discovered from eslint.config.mjs', () => {
  assert.ok(LINT_TARGETS.length >= 10, `expected many targets, got ${LINT_TARGETS.length}`);
  assert.ok(LINT_TARGETS.some((t) => t.relPath === 'src/server/audit/audit-repository.ts'));
  assert.ok(LINT_TARGETS.some((t) => t.relPath === 'src/server/auth/owner-active-lock.ts'));
});

test('matrix exact pin counts and lint targets', () => {
  assert.equal(RAW_FORMS.length, 131);
  assert.equal(MUTATION_FORMS.length, 29);
  // 14: the S5 P7 integrity module has its own import block (recorder ban exempt), so it is a lint target too.
  assert.equal(LINT_TARGETS.length, 14);
  const relPaths = LINT_TARGETS.map((t) => t.relPath).sort();
  assert.deepEqual(relPaths, [
    'app/__matrix-lint-probe/route.ts',
    'app/api/auth/session/route.ts',
    'src/server/audit/audit-ip-retention.ts',
    'src/server/audit/audit-repository.ts',
    'src/server/audit/login-denied.ts',
    'src/server/auth/member-status-service.ts',
    'src/server/auth/owner-active-lock.ts',
    'src/server/auth/sign-in-policy.ts',
    'src/server/auth/studio-adapter.ts',
    'src/server/db/capability-handles.ts',
    'src/server/db/create-db.ts',
    'src/server/ratelimit/rate-limit-bucket.ts',
    'src/server/releases/integrity.ts',
    'src/server/structured-log/__matrix-lint-probe.ts',
  ]);
});

for (const target of LINT_TARGETS) {
  test(`raw-sql matrix @ ${target.relPath} (${RAW_FORMS.length} forms)`, async () => {
    matrixTestsExecuted += 1;
    const sandbox = createStudioLintSandbox();
    try {
      const linter = await createSandboxLinter(sandbox);
      let lintCalls = 0;
      for (const form of RAW_FORMS) {
        const { body, preamble } = buildRawFormBody(form);
        const source = preamble ? `${preamble}${body}` : body;
        const result = await linter.lintText(source, target.relPath);
        lintCalls += 1;
        totalMatrixLintCalls += 1;
        assert.notEqual(
          result.status,
          0,
          `expected raw-sql ERROR for ${form.id} @ ${target.relPath}\n${result.output}`,
        );
        assert.match(result.output, /Raw SQL|restricted-syntax/i);
      }
      assert.equal(lintCalls, RAW_FORMS.length, `raw-sql lint count @ ${target.relPath}`);
    } finally {
      sandbox.cleanup();
    }
  });
}

for (const target of LINT_TARGETS) {
  test(`audit-mutation matrix @ ${target.relPath} (${MUTATION_FORMS.length} forms)`, async () => {
    matrixTestsExecuted += 1;
    const sandbox = createStudioLintSandbox();
    try {
      const linter = await createSandboxLinter(sandbox);
      let lintCalls = 0;
      for (const form of MUTATION_FORMS) {
        const body = lintTrapBody(form.lines);
        const allowed = mutationAllowed(target.relPath, form);
        const result = await linter.lintText(body, target.relPath);
        lintCalls += 1;
        totalMatrixLintCalls += 1;
        if (allowed) {
          assert.equal(result.status, 0, `expected allowed ${form.id} @ ${target.relPath}`);
        } else {
          assert.notEqual(
            result.status,
            0,
            `expected mutation ERROR for ${form.id} @ ${target.relPath}`,
          );
          const restricted = restrictedSyntaxMessages(result.output, body);
          if (
            form.op === 'destructure' ||
            form.op === 'assign-destructure' ||
            form.id.startsWith('destructure-')
          ) {
            const destructureLine = form.lines
              .split('\n')
              .find((l) => l.includes('{') && l.includes('}'))!;
            const expectedLine =
              body.split('\n').findIndex((l) => l.trim() === destructureLine.trim()) + 1;
            if (expectedLine > 0) {
              assert.equal(
                firstRestrictedLine(restricted),
                expectedLine,
                `destructure must flag binding line for ${form.id}`,
              );
            }
          }
        }
      }
      assert.equal(lintCalls, MUTATION_FORMS.length, `mutation lint count @ ${target.relPath}`);
    } finally {
      sandbox.cleanup();
    }
  });
}

test('config mutation proof: audit-repository without RAW_SQL_ALL lets DELETE raw pass', async () => {
  const base = mkdtempSync(join(tmpdir(), 'cms-eslint-mutant-'));
  const sandbox = createStudioLintSandbox();
  try {
    const rel = 'src/server/audit/audit-repository.ts';
    const body = lintTrapBody('  await db.$executeRawUnsafe("DELETE FROM AuditLog");\n');
    const strictLinter = await createSandboxLinter(sandbox);
    const strictResult = await strictLinter.lintText(body, rel);
    assert.notEqual(strictResult.status, 0, 'strict config must flag repository raw SQL');
    assert.match(strictResult.output, /no-restricted-syntax/i);
    assert.match(strictResult.output, /Raw SQL/i);

    const configPath = join(sandbox.studioDir, 'eslint.config.mjs');
    const original = readFileSync(configPath, 'utf8');
    const mutated = original.replace(
      '        ...AUDIT_LOG_IP_NO_CREATE,\n        ...RAW_SQL_ALL,',
      '        ...AUDIT_LOG_IP_NO_CREATE,',
    );
    writeFileSync(configPath, mutated);
    const leakyLinter = await createSandboxLinter(sandbox);
    const result = await leakyLinter.lintText(body, rel);
    assert.equal(
      result.status,
      0,
      'mutated config must stop flagging repository raw SQL so matrix catches regression',
    );
  } finally {
    sandbox.cleanup();
    rmSync(base, { recursive: true, force: true });
  }
});

function stripRawSqlSelectorObjects(
  configSource: string,
  shouldRemove: (selector: string) => boolean,
): string {
  return configSource.replace(
    /\{[\s\S]*?message:\s*RAW_SQL_MESSAGE,[\s\S]*?\},/g,
    (full) => {
      const selector = full.match(/selector:\s*'([^']+)'/)?.[1];
      if (!selector) {
        return full;
      }
      return shouldRemove(selector) ? '' : full;
    },
  );
}

test('config mutation proof: dropping bracket-literal raw call selectors leaks db[\'$executeRaw\']', async () => {
  const sandbox = createStudioLintSandbox();
  try {
    const rel = 'src/server/structured-log/__matrix-lint-probe.ts';
    const body = lintTrapBody("  await db['$executeRaw']('DELETE FROM AuditLog');\n");
    const strictLinter = await createSandboxLinter(sandbox);
    const strictResult = await strictLinter.lintText(body, rel);
    assert.notEqual(strictResult.status, 0, 'strict config must flag bracket raw call');
    assert.match(strictResult.output, /no-restricted-syntax/i);
    assert.match(strictResult.output, /Raw SQL/i);

    const configPath = join(sandbox.studioDir, 'eslint.config.mjs');
    const original = readFileSync(configPath, 'utf8');
    const leaky = stripRawSqlSelectorObjects(
      original,
      (selector) =>
        (selector.startsWith('CallExpression[callee.computed=true]') &&
          selector.includes('property.type="Literal"')) ||
        (selector.includes('callee.object.name=/^(db|tx|client)$/') &&
          selector.includes('property.type="Literal"') &&
          selector.includes('callee.computed=true')),
    );
    assert.notEqual(leaky, original, 'mutation replace must alter config');
    writeFileSync(configPath, leaky);
    const leakyLinter = await createSandboxLinter(sandbox);
    const result = await leakyLinter.lintText(body, rel);
    assert.equal(result.status, 0, 'leaky config must allow forbidden bracket call');
  } finally {
    sandbox.cleanup();
  }
});

test('matrix dimensions snapshot', () => {
  const rawCells = RAW_FORMS.length * LINT_TARGETS.length;
  const mutationCells = MUTATION_FORMS.length * LINT_TARGETS.length;
  assert.ok(rawCells > 100, `raw cells ${rawCells}`);
  assert.ok(mutationCells > 100, `mutation cells ${mutationCells}`);
});

after(() => {
  assert.equal(matrixTestsExecuted, LINT_TARGETS.length * 2, 'matrix test count');
  const cells = (RAW_FORMS.length + MUTATION_FORMS.length) * LINT_TARGETS.length;
  assert.equal(totalMatrixLintCalls, cells, 'matrix lint call count');
});