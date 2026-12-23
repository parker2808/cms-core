import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { createSandboxLinter, createStudioLintSandbox, studioRoot } from './auth-temp-sandbox.ts';

const PROBE = 'src/server/db/health-probe.ts';
const realSource = readFileSync(join(studioRoot, PROBE), 'utf8');

const sandbox = createStudioLintSandbox();
after(() => sandbox.cleanup());
const linter = await createSandboxLinter(sandbox);

const RESTRICTED = /error .*no-restricted-syntax/;

// Each mutant is appended to the real file as a module-level export, so only the mutant can fail.
const RED_MUTANTS: Array<[string, string]> = [
  ['$queryRaw(Prisma.raw(x))', 'export const m = (c: { $queryRaw: (q: unknown) => unknown }, x: string) => c.$queryRaw(Prisma.raw(x));'],
  ['Prisma.sql tagged', 'export const m = (x: string) => Prisma.sql`SELECT ${x}`;'],
  ["client['$queryRawUnsafe'](x)", "export const m = (c: Record<string, (q: string) => unknown>, x: string) => c['$queryRawUnsafe'](x);"],
  ['$queryRawUnsafe call', 'export const m = (c: { $queryRawUnsafe: (q: string) => unknown }, x: string) => c.$queryRawUnsafe(x);'],
  ['$queryRaw with interpolation', 'export const m = (c: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string) => c.$queryRaw`SELECT ${x}`;'],
  ['tagged $executeRaw', 'export const m = (c: { $executeRaw: (s: TemplateStringsArray) => unknown }) => c.$executeRaw`DELETE FROM Member`;'],
  ['computed-variable $queryRaw tag', "export const m = (c: Record<string, (s: TemplateStringsArray) => unknown>) => { const $queryRaw = '$executeRaw' as const; return c[$queryRaw]`DELETE FROM Member`; };"],
  ['db.auditLog.deleteMany()', 'export const m = (db: { auditLog: { deleteMany: () => unknown } }) => db.auditLog.deleteMany();'],
  ['Reflect.ownKeys(o)', 'export const m = (o: object) => Reflect.ownKeys(o);'],
  ['Prisma.sql without interpolation', 'export const m = () => Prisma.sql`SELECT 1`;'],
];

test('row 3: the real health-probe.ts lints clean under the narrow block', async () => {
  const { status, output } = await linter.lintText(realSource, PROBE);
  assert.equal(status, 0, output);
});

for (const [name, line] of RED_MUTANTS) {
  test(`row 3 red: ${name} fails lint in health-probe.ts`, async () => {
    const { status, output } = await linter.lintText(`${realSource}\n${line}\n`, PROBE);
    assert.equal(status, 1, output);
    assert.match(output, RESTRICTED);
  });
}

test('row 3 red: plain tagged $queryRaw still fails in another db/ file', async () => {
  const other = 'export const m = (c: { $queryRaw: (s: TemplateStringsArray) => unknown }) => c.$queryRaw`SELECT 1`;\n';
  const { status, output } = await linter.lintText(other, 'src/server/db/other-probe.ts');
  assert.equal(status, 1, output);
  assert.match(output, RESTRICTED);
});
