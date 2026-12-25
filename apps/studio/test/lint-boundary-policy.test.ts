import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { after, test } from 'node:test';

import {
  createSandboxLinter,
  createStudioLintSandbox,
  studioRoot,
} from './auth-temp-sandbox.ts';

const imp = (s: string) => `import { x } from '${s}';\nx();\n`;

const PROBES = {
  wide: 'src/server/structured-log/p.ts',
  app: 'app/api/studio/p/route.ts',
  http: 'src/server/http/p.ts',
  auth: 'src/server/auth/p.ts',
  appAuth: 'app/api/auth/p/route.ts',
  audit: 'src/server/audit/p.ts',
  ratelimit: 'src/server/ratelimit/p.ts',
  db: 'src/server/db/p.ts',
  test: 'test/p.ts',
  auditRetention: 'src/server/audit/audit-ip-retention.ts',
  rateLimitBucket: 'src/server/ratelimit/rate-limit-bucket.ts',
  auditRepository: 'src/server/audit/audit-repository.ts',
  ownerLock: 'src/server/db/owner-lock.ts',
  capabilityHandles: 'src/server/db/capability-handles.ts',
} as const;

type Probe = keyof typeof PROBES;

const NON_DB_SCOPES: Probe[] = ['wide', 'app', 'http', 'auth', 'appAuth', 'audit', 'ratelimit'];
const STDIO_SCOPES: Probe[] = ['http', 'auth', 'appAuth', 'audit', 'ratelimit', 'db', 'auditRetention', 'rateLimitBucket', 'auditRepository', 'ownerLock', 'capabilityHandles'];
const AUTHJS_SCOPES: Probe[] = ['wide', 'app', 'http', 'appAuth', 'audit', 'ratelimit'];

const PRISMA_MSG = /PrismaClient stays inside server\/db factories/;
const INTERNALS_MSG = /Import Studio db capability and internal modules only/;
const STDIO_MSG = /must not use console or direct process stdio/;
const AUTHJS_MSG = /Import Auth\.js only via src\/server\/auth/;

type Case = { id: string; probes: Probe[]; source: string; rule: RegExp };

const red: Case[] = [];
const green: Case[] = [];

// F3/F5: privileged db internals via static import or re-export, every non-db scope.
for (const spec of [
  '../db/capability-handles.ts',
  '../db/wrap-studio-db',
  './db/studio-db-internal.ts',
  '../db/remove-member-rows.ts',
  '../db/testing/integration-handles.ts',
  '../db/wrap-studio-db.js',
  '@/server/db/capability-handles',
]) {
  red.push({ id: `internals ${spec}`, probes: NON_DB_SCOPES, source: imp(spec), rule: INTERNALS_MSG });
}
red.push({ id: 're-export internals', probes: NON_DB_SCOPES, source: "export * from '../db/wrap-studio-db.js';\n", rule: INTERNALS_MSG });

// F1/F2: generated Prisma in every scope that should ban it.
red.push({ id: 'generated prisma', probes: NON_DB_SCOPES, source: imp('../../generated/prisma/client.ts'), rule: PRISMA_MSG });
red.push({ id: 'import type generated prisma', probes: NON_DB_SCOPES, source: "import type { X } from '../../generated/prisma/client.ts';\nexport type Y = X;\n", rule: PRISMA_MSG });
red.push({ id: 'test generated prisma', probes: ['test'], source: imp('../src/generated/prisma/client.ts'), rule: PRISMA_MSG });
red.push({ id: 'test import of test helper from src', probes: NON_DB_SCOPES, source: imp('../../test/x.ts'), rule: /Production source must not import from test/ });

// F1/P3: stdio path bans, including node:fs/promises, node:module and bare process.
for (const probe of STDIO_SCOPES) {
  for (const name of ['node:fs', 'node:fs/promises', 'fs/promises', 'node:module', 'module', 'process', 'util']) {
    red.push({ id: `stdio ${name}`, probes: [probe], source: imp(name), rule: STDIO_MSG });
  }
}

// F1/F2: Auth.js outside src/server/auth.
red.push({ id: 'next-auth', probes: AUTHJS_SCOPES, source: imp('next-auth'), rule: AUTHJS_MSG });

// I-b (F6-F8): syntax guards, asserted as no-restricted-syntax. Every src scope and special file.
const dyn = (s: string) => `export const f = () => import(${s});\n`;
const SRC_SCOPES: Probe[] = [...NON_DB_SCOPES, 'db', 'auditRetention', 'rateLimitBucket', 'auditRepository', 'ownerLock'];
const DYN_PRIV_SCOPES: Probe[] = [...NON_DB_SCOPES, 'auditRetention', 'rateLimitBucket', 'auditRepository'];
const BOUNDARY_MSG = /Dynamic import\(\) needs a literal specifier; Reflect and \$parent access/;
const DYN_PRIV_MSG = /must not be imported dynamically/;
const DYN_RECORDER_MSG = /Dynamic import\(\) of the db index could reach getOpsErrorRecorderDb/;
const syntaxRed: Case[] = [
  { id: 'template import()', probes: SRC_SCOPES, source: dyn('`../db/${n}.ts`'), rule: BOUNDARY_MSG },
  { id: 'template import() no substitution', probes: SRC_SCOPES, source: dyn('`x`'), rule: BOUNDARY_MSG },
  { id: 'Reflect bracket get', probes: SRC_SCOPES, source: "export const g = Reflect['get'];\n", rule: BOUNDARY_MSG },
  { id: 'Reflect destructure', probes: SRC_SCOPES, source: 'export const { get } = Reflect;\n', rule: BOUNDARY_MSG },
  { id: 'globalThis Reflect string key', probes: SRC_SCOPES, source: "export const r = globalThis['Reflect'];\n", rule: BOUNDARY_MSG },
  { id: 'Reflect quoted destructure key', probes: SRC_SCOPES, source: "export const { 'Reflect': r } = globalThis;\n", rule: BOUNDARY_MSG },
  { id: '$parent member', probes: SRC_SCOPES, source: 'export const f = (t: { $parent: unknown }) => t.$parent;\n', rule: BOUNDARY_MSG },
  { id: '$parent bracket', probes: SRC_SCOPES, source: "export const f = (t: { $parent: unknown }) => t['$parent'];\n", rule: BOUNDARY_MSG },
  { id: '$parent destructure', probes: SRC_SCOPES, source: 'export const f = ({ $parent: p }: { $parent: unknown }) => p;\n', rule: BOUNDARY_MSG },
  { id: '$parent quoted destructure key', probes: SRC_SCOPES, source: "export const f = ({ '$parent': p }: { $parent: unknown }) => p;\n", rule: BOUNDARY_MSG },
  { id: 'dynamic privileged db', probes: DYN_PRIV_SCOPES, source: dyn("'../db/capability-handles.ts'"), rule: DYN_PRIV_MSG },
  { id: 'dynamic privileged db uppercase', probes: DYN_PRIV_SCOPES, source: dyn("'../DB/Capability-Handles.TS'"), rule: DYN_PRIV_MSG },
  { id: 'dynamic generated prisma', probes: DYN_PRIV_SCOPES, source: dyn("'../../generated/prisma/client.ts'"), rule: DYN_PRIV_MSG },
  // S5 P7 (item 7): a literal import() of the db index reaches getOpsErrorRecorderDb, so it is banned where the recorder is.
  { id: 'dynamic recorder db index', probes: DYN_PRIV_SCOPES, source: dyn("'../db/index.ts'"), rule: DYN_RECORDER_MSG },
  { id: 'dynamic recorder db index, no extension', probes: DYN_PRIV_SCOPES, source: dyn("'../db'"), rule: DYN_RECORDER_MSG },
  // J2a: capability-handles.ts has its own no-restricted-syntax block; BOUNDARY_GUARDS must stay in it.
  { id: 'capability-handles Reflect identifier call', probes: ['capabilityHandles'], source: 'export const g = Reflect.get({}, "a");\n', rule: BOUNDARY_MSG },
  { id: 'capability-handles Reflect bracket get', probes: ['capabilityHandles'], source: "export const g = Reflect['get'];\n", rule: BOUNDARY_MSG },
  { id: 'capability-handles Reflect destructure', probes: ['capabilityHandles'], source: 'export const { get } = Reflect;\n', rule: BOUNDARY_MSG },
  { id: 'capability-handles $parent member', probes: ['capabilityHandles'], source: 'export const f = (t: { $parent: unknown }) => t.$parent;\n', rule: BOUNDARY_MSG },
  { id: 'capability-handles $parent quoted destructure key', probes: ['capabilityHandles'], source: "export const f = ({ '$parent': p }: { $parent: unknown }) => p;\n", rule: BOUNDARY_MSG },
  { id: 'capability-handles non-literal import()', probes: ['capabilityHandles'], source: dyn('`../db/${n}.ts`'), rule: BOUNDARY_MSG },
  { id: 'capability-handles non-literal import() variable', probes: ['capabilityHandles'], source: dyn('spec'), rule: BOUNDARY_MSG },
  { id: 'dynamic stdio node:fs', probes: STDIO_SCOPES, source: dyn("'node:fs'"), rule: STDIO_MSG },
  { id: 'dynamic stdio node:fs/promises', probes: STDIO_SCOPES, source: dyn("'node:fs/promises'"), rule: STDIO_MSG },
  { id: 'dynamic stdio node:module', probes: STDIO_SCOPES, source: dyn("'node:module'"), rule: STDIO_MSG },
  { id: 'dynamic stdio process', probes: STDIO_SCOPES, source: dyn("'process'"), rule: STDIO_MSG },
  { id: 'dynamic stdio uppercase', probes: STDIO_SCOPES, source: dyn("'NODE:FS'"), rule: STDIO_MSG },
];

// Green: legitimate imports must lint clean.
green.push({ id: 'http db singleton', probes: ['http'], source: imp('../db/studio-db-singleton.ts'), rule: /./ });
green.push({ id: 'http db index', probes: ['http'], source: imp('../db/index.ts'), rule: /./ });
green.push({ id: 'http ratelimit bucket', probes: ['http'], source: imp('../ratelimit/rate-limit-bucket.ts'), rule: /./ });
green.push({ id: 'http auth policy', probes: ['http'], source: imp('../auth/policy.ts'), rule: /./ });
green.push({ id: 'auth next-auth', probes: ['auth'], source: imp('next-auth'), rule: /./ });
green.push({ id: 'auth next-auth/providers/github', probes: ['auth'], source: imp('next-auth/providers/github'), rule: /./ });
green.push({ id: 'auth @auth/core', probes: ['auth'], source: imp('@auth/core'), rule: /./ });
green.push({ id: 'auth db index', probes: ['auth'], source: imp('../db/index.ts'), rule: /./ });
green.push({ id: 'auth node:crypto', probes: ['auth'], source: imp('node:crypto'), rule: /./ });
green.push({ id: 'app db singleton', probes: ['app'], source: imp('../../../../../src/server/db/studio-db-singleton.ts'), rule: /./ });
green.push({ id: 'wide blocks subpath', probes: ['wide'], source: imp('@parker2808/cms-core/blocks'), rule: /./ });
green.push({ id: 'db generated client', probes: ['db'], source: imp('../../generated/prisma/client.ts'), rule: /./ });
green.push({ id: 'db adapter', probes: ['db'], source: imp('@prisma/adapter-mariadb'), rule: /./ });
green.push({ id: 'test may import internals', probes: ['test'], source: imp('../src/server/db/capability-handles.ts'), rule: /./ });
// I-b pins: literal and type-level import() and Reflect-free code stay clean where legitimate.
green.push({ id: 'http next/headers dynamic', probes: ['http'], source: dyn("'next/headers'"), rule: /./ });
for (const spec of ['next-auth/adapters', 'next-auth/providers/github', '@auth/core/types', '../db/index.ts', '../audit/audit-repository.ts', '../http/csrf-cookie.ts', '../structured-log.ts', 'node:crypto']) {
  green.push({ id: `auth ${spec}`, probes: ['auth'], source: imp(spec), rule: /./ });
}
green.push({ id: 'auth type-level import()', probes: ['auth'], source: "export type A = import('../db/index.ts').StudioDb;\n", rule: /./ });
green.push({ id: 'app db singleton relative', probes: ['app'], source: imp('../../../../../src/server/db/studio-db-singleton.ts'), rule: /./ });
green.push({ id: 'app auth index', probes: ['app'], source: imp('../../../../src/server/auth/index.ts'), rule: /./ });
for (const spec of ['./capability-handles.ts', './remove-member-rows.ts', '../wrap-studio-db.ts']) {
  green.push({ id: `db ${spec}`, probes: ['db'], source: imp(spec), rule: /./ });
}
green.push({ id: 'wide blocks/tree subpaths', probes: ['wide'], source: imp('@parker2808/cms-core/tree'), rule: /./ });
green.push({ id: 'test Reflect.ownKeys', probes: ['test'], source: 'export const g = Reflect.ownKeys({});\n', rule: /./ });
green.push({ id: 'test template import()', probes: ['test'], source: dyn('`x`'), rule: /./ });

const sandbox = createStudioLintSandbox();
after(() => sandbox.cleanup());
const linter = await createSandboxLinter(sandbox);

for (const c of red) {
  for (const probe of c.probes) {
    test(`red: ${c.id} @ ${probe}`, async () => {
      const result = await linter.lintText(c.source, PROBES[probe]);
      assert.notEqual(result.status, 0, `expected lint error\n${result.output}`);
      assert.match(result.output, /no-restricted-imports/);
      assert.match(result.output, c.rule);
    });
  }
}

for (const c of syntaxRed) {
  for (const probe of c.probes) {
    test(`red syntax: ${c.id} @ ${probe}`, async () => {
      const result = await linter.lintText(c.source, PROBES[probe]);
      assert.notEqual(result.status, 0, `expected lint error\n${result.output}`);
      assert.match(result.output, /no-restricted-syntax/);
      assert.match(result.output, c.rule);
    });
  }
}

for (const c of green) {
  for (const probe of c.probes) {
    test(`green: ${c.id} @ ${probe}`, async () => {
      const result = await linter.lintText(c.source, PROBES[probe]);
      assert.equal(result.status, 0, `expected clean lint\n${result.output}`);
    });
  }
}

function listSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) listSources(abs, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(abs);
  }
  return out;
}

test('real app and src sources lint clean in the sandbox', async () => {
  const files = [...listSources(join(studioRoot, 'app')), ...listSources(join(studioRoot, 'src'))];
  assert.ok(files.length > 0, 'expected real source files');
  for (const abs of files) {
    const rel = relative(studioRoot, abs);
    if (rel.startsWith('src/generated/')) continue;
    const result = await linter.lintText(readFileSync(abs, 'utf8'), rel);
    assert.equal(result.status, 0, `${rel}\n${result.output}`);
  }
});

// Load-bearing proof: each mutant weakens one import ban in a fresh sandbox config.
// The probe is red on the real config (above) and must lint clean on the mutant.
type Mutant = { id: string; from: string; to: string; probe: Probe; source: string };

const MUTANTS: Mutant[] = [
  { id: 'http stdio off (F1)', from: 'rules: importBans({ stdio: true, authjs: true, prisma: true, internals: true, recorder: true }),', to: 'rules: importBans({ authjs: true, prisma: true, internals: true, recorder: true }),', probe: 'http', source: imp('node:fs') },
  { id: 'wide prisma off (F2)', from: 'rules: importBans({ authjs: true, prisma: true, internals: true, recorder: true }),', to: 'rules: importBans({ authjs: true, internals: true, recorder: true }),', probe: 'app', source: imp('../../generated/prisma/client.ts') },
  { id: 'test prisma off', from: 'rules: importBans({ prisma: true }),', to: 'rules: importBans({}),', probe: 'test', source: imp('../src/generated/prisma/client.ts') },
  { id: 'wide internals off', from: 'rules: importBans({ authjs: true, prisma: true, internals: true, recorder: true }),', to: 'rules: importBans({ authjs: true, prisma: true, recorder: true }),', probe: 'app', source: imp('../db/capability-handles.ts') },
  { id: 'wide authjs off (F2 auth)', from: 'rules: importBans({ authjs: true, prisma: true, internals: true, recorder: true }),', to: 'rules: importBans({ prisma: true, internals: true, recorder: true }),', probe: 'app', source: imp('next-auth') },
  { id: 'authsession authjs off (F4)', from: 'rules: importBans({ stdio: true, authjs: true, prisma: true, internals: true, recorder: true }),', to: 'rules: importBans({ stdio: true, prisma: true, internals: true, recorder: true }),', probe: 'http', source: imp('next-auth') },
  { id: 'auth internals off (F4)', from: 'rules: importBans({ stdio: true, prisma: true, internals: true, recorder: true }),', to: 'rules: importBans({ stdio: true, prisma: true, recorder: true }),', probe: 'auth', source: imp('../db/capability-handles.ts') },
  { id: 'recorder ban off (S5 P7)', from: 'rules: importBans({ authjs: true, prisma: true, internals: true, recorder: true }),', to: 'rules: importBans({ authjs: true, prisma: true, internals: true }),', probe: 'app', source: "import { getOpsErrorRecorderDb } from '../db/index.ts';\ngetOpsErrorRecorderDb();\n" },
  { id: 'dynamic recorder db index guard off (S5 P7)', from: '  ...RECORDER_DYNAMIC_GUARDS,\n', to: '', probe: 'app', source: "export const f = () => import('../db/index.ts');\n" },
  { id: 'node:fs/promises path (P3)', from: "  'node:fs/promises',\n  'fs/promises',\n", to: '', probe: 'http', source: imp('node:fs/promises') },
  { id: 'static privileged DB regex (F3/F5)', from: "const PRIVILEGED_DB_SRC =\n  '(^|/)db/((capability-handles|wrap-studio-db|studio-db-internal|remove-member-rows|move-latest-rows|release-lock|publish-lock|outbox-enqueue|channel-history-lock|delivery-token-lock)([.](ts|tsx|js|mjs))?$|testing(/|$))';", to: "const PRIVILEGED_DB_SRC =\n  '(?!)';", probe: 'http', source: imp('../db/capability-handles.ts') },
  { id: 'prisma generated regex (F1)', from: "const PRISMA_GENERATED_SRC = '(^|/)generated/prisma(/|$)';", to: "const PRISMA_GENERATED_SRC = '(?!)';", probe: 'app', source: imp('../../generated/prisma/client.ts') },
  // I-b: remove each BOUNDARY_GUARDS entry (one line each); its probe is caught only by that entry.
  ...[
    ["import() non-literal guard", `  { selector: 'ImportExpression:not([source.type="Literal"])', message: BOUNDARY_MESSAGE },`, 'wide', dyn('`x`')],
    ['Reflect identifier guard', `  { selector: 'Identifier[name="Reflect"]', message: BOUNDARY_MESSAGE },`, 'wide', 'export const { get } = Reflect;\n'],
    ['Reflect string-key guard', `  { selector: 'MemberExpression > Literal.property[value="Reflect"]', message: BOUNDARY_MESSAGE },`, 'wide', "export const r = globalThis['Reflect'];\n"],
    ['Reflect quoted destructure-key guard', `  { selector: 'ObjectPattern > Property[key.value="Reflect"]', message: BOUNDARY_MESSAGE },`, 'wide', "export const { 'Reflect': r } = globalThis;\n"],
    ['$parent member guard', `  { selector: 'MemberExpression[property.name="$parent"]', message: BOUNDARY_MESSAGE },`, 'wide', 'export const f = (t: { $parent: unknown }) => t.$parent;\n'],
    ['$parent bracket guard', `  { selector: 'MemberExpression > Literal.property[value="$parent"]', message: BOUNDARY_MESSAGE },`, 'wide', "export const f = (t: { $parent: unknown }) => t['$parent'];\n"],
    ['$parent destructure guard', `  { selector: 'ObjectPattern > Property[key.name="$parent"]', message: BOUNDARY_MESSAGE },`, 'wide', 'export const f = ({ $parent: p }: { $parent: unknown }) => p;\n'],
    ['$parent quoted key guard (Rev1)', `  { selector: 'ObjectPattern > Property[key.value="$parent"]', message: BOUNDARY_MESSAGE },`, 'wide', "export const f = ({ '$parent': p }: { $parent: unknown }) => p;\n"],
  ].map(([id, line, probe, source]) => ({ id: `drop ${id}`, from: `${line}\n`, to: '', probe, source }) as Mutant),
  // I-b: dynamic guards and their regexes (each replaced with (?!)).
  { id: 'dynamic privileged regex (?!) @ wide db', from: "const PRIVILEGED_IMPORT_SRC = `(${PRIVILEGED_DB_SRC})|(${PRISMA_GENERATED_SRC})`;", to: "const PRIVILEGED_IMPORT_SRC = '(?!)';", probe: 'wide', source: dyn("'../db/capability-handles.ts'") },
  { id: 'dynamic privileged regex (?!) @ app prisma', from: "const PRIVILEGED_IMPORT_SRC = `(${PRIVILEGED_DB_SRC})|(${PRISMA_GENERATED_SRC})`;", to: "const PRIVILEGED_IMPORT_SRC = '(?!)';", probe: 'app', source: dyn("'../../generated/prisma/client.ts'") },
  { id: 'dynamic stdio regex (?!) (P3 path)', from: "const STDIO_DYNAMIC_SRC = '^((node:)?(console|fs(/promises)?|util|module|process))$';", to: "const STDIO_DYNAMIC_SRC = '(?!)';", probe: 'http', source: dyn("'node:fs/promises'") },
  { id: 'db block drops BOUNDARY', from: "      'no-restricted-syntax': ['error', ...SCOPED_NO_RESTRICTED_SYNTAX, ...BOUNDARY_GUARDS],", to: "      'no-restricted-syntax': ['error', ...SCOPED_NO_RESTRICTED_SYNTAX],", probe: 'db', source: 'export const f = (t: { $parent: unknown }) => t.$parent;\n' },
  { id: 'capability-handles block drops BOUNDARY', from: "      'no-restricted-syntax': ['error', ...CAPABILITY_HANDLE_GUARDS, ...BOUNDARY_GUARDS],", to: "      'no-restricted-syntax': ['error', ...CAPABILITY_HANDLE_GUARDS],", probe: 'capabilityHandles', source: 'export const f = (t: { $parent: unknown }) => t.$parent;\n' },
  { id: 'audit-repository drops dynamic guard', from: '        ...RAW_SQL_ALL,\n        ...BOUNDARY_GUARDS,\n        ...DYNAMIC_PRIVILEGED_GUARDS,\n', to: '        ...RAW_SQL_ALL,\n        ...BOUNDARY_GUARDS,\n', probe: 'auditRepository', source: dyn("'../db/capability-handles.ts'") },
  { id: 'dynamic stdio selector drops /i (uppercase)', from: `STDIO_DYNAMIC_SRC.replaceAll('/', '\\\\u002F')}/i]\``, to: `STDIO_DYNAMIC_SRC.replaceAll('/', '\\\\u002F')}/]\``, probe: 'http', source: dyn("'NODE:FS'") },
  { id: 'dynamic privileged selector drops /i (uppercase)', from: `PRIVILEGED_IMPORT_SRC.replaceAll('/', '\\\\u002F')}/i]\``, to: `PRIVILEGED_IMPORT_SRC.replaceAll('/', '\\\\u002F')}/]\``, probe: 'wide', source: dyn("'../DB/Capability-Handles.TS'") },
];

for (const m of MUTANTS) {
  test(`mutant: ${m.id} turns probe ${m.probe} green`, async () => {
    const mutSandbox = createStudioLintSandbox();
    try {
      const cfg = join(mutSandbox.studioDir, 'eslint.config.mjs');
      const orig = readFileSync(cfg, 'utf8');
      assert.equal(orig.split(m.from).length, 2, `mutation text must occur exactly once: ${m.id}`);
      writeFileSync(cfg, orig.replace(m.from, m.to));
      const mutLinter = await createSandboxLinter(mutSandbox);
      const result = await mutLinter.lintText(m.source, PROBES[m.probe]);
      assert.equal(result.status, 0, `mutant should lint clean\n${result.output}`);
    } finally {
      mutSandbox.cleanup();
    }
  });
}

// S5 P4 review: RAW_SQL_ALL refuses the tagged Unsafe raw forms, so every raw-SQL block refuses them: the two narrow
// helper blocks (project lock and draft lock, move-latest rows) and an ordinary src file.
const UNSAFE_TAGGED_LINES = [
  "export const u = (tx: { $executeRawUnsafe: (s: TemplateStringsArray) => unknown }) => tx.$executeRawUnsafe`DELETE FROM Channel`;",
  "export const u = (tx: { $queryRawUnsafe: (s: TemplateStringsArray) => unknown }) => tx.$queryRawUnsafe`SELECT 1`;",
];
for (const rel of [
  'src/server/db/project-lock.ts',
  'src/server/db/draft-lock.ts',
  'src/server/db/move-latest-rows.ts',
  'src/server/db/owner-lock.ts',
  'src/server/db/release-lock.ts',
  'src/server/db/publish-lock.ts',
  'src/server/projects/move-latest.ts',
]) {
  for (const line of UNSAFE_TAGGED_LINES) {
    test(`lint boundary red: tagged Unsafe raw SQL appended to ${rel} fails no-restricted-syntax`, async () => {
      const real = readFileSync(join(studioRoot, rel), 'utf8');
      const { status, output } = await linter.lintText(`${real}\n${line}\n`, rel);
      assert.equal(status, 1, output);
      assert.match(output, /error .*no-restricted-syntax/);
    });
  }
}

// S5 P4 review, round 2: every .ts and .tsx file under apps/studio/src (generated Prisma client excluded) must refuse
// each appended Unsafe raw call with a no-restricted-syntax error on that line. Four probes per file: tagged and
// call form, for $executeRawUnsafe and $queryRawUnsafe. One pass over the whole tree, so a file whose lint block
// omits the raw-SQL rules fails by name.
const UNSAFE_PROBE_LINES = [
  'export const __probe = (tx: { $executeRawUnsafe: (s: TemplateStringsArray) => unknown }) => tx.$executeRawUnsafe`DELETE FROM Channel`;',
  'export const __probe = (tx: { $queryRawUnsafe: (s: TemplateStringsArray) => unknown }) => tx.$queryRawUnsafe`SELECT 1`;',
  'export const __probe = (tx: { $executeRawUnsafe: (q: string) => unknown }) => tx.$executeRawUnsafe("DELETE FROM Channel");',
  'export const __probe = (tx: { $queryRawUnsafe: (q: string) => unknown }) => tx.$queryRawUnsafe("SELECT 1");',
];

function allStudioSourceFiles(): string[] {
  return readdirSync(join(studioRoot, 'src'), { recursive: true })
    .map((entry) => String(entry).replace(/\\/g, '/'))
    .filter((rel) => /\.(ts|tsx)$/.test(rel) && !rel.startsWith('generated/'))
    .map((rel) => `src/${rel}`)
    .sort();
}

test('every apps/studio/src source file refuses an appended Unsafe raw call (tagged and call, both methods)', async () => {
  const files = allStudioSourceFiles();
  assert.ok(files.length > 50, `expected the whole src tree, found ${files.length} files`);
  const misses: string[] = [];
  for (const rel of files) {
    const real = readFileSync(join(studioRoot, rel), 'utf8');
    const base = real.endsWith('\n') ? real : `${real}\n`;
    // The appended line is the one after the last newline in `base`.
    const lineNo = base.split('\n').length;
    for (const probe of UNSAFE_PROBE_LINES) {
      const { status, output } = await linter.lintText(`${base}${probe}\n`, rel);
      const flagged =
        status === 1 &&
        new RegExp(`^\\s+${lineNo}:\\d+\\s+error\\s.*no-restricted-syntax`, 'm').test(output);
      if (!flagged) misses.push(`${rel}:${lineNo} ${probe.slice(0, 70)}`);
    }
  }
  assert.deepEqual(
    misses,
    [],
    `${misses.length} of ${files.length * UNSAFE_PROBE_LINES.length} probes were accepted:\n${misses.join('\n')}`,
  );
});
