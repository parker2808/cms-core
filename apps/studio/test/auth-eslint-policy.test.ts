import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const studioRoot = join(fileURLToPath(new URL('../', import.meta.url)));

const scopedRoots = [
  join(studioRoot, 'app/api/auth'),
  join(studioRoot, 'src/server/auth'),
  join(studioRoot, 'src/server/db'),
  join(studioRoot, 'src/server/audit'),
];

const FORBIDDEN =
  /eslint-disable(?:-next-line|-line)?|eslint-disable\s+no-console|no-console\s*:\s*off|eslint\s+no-console\s*:\s*0|eslint\s+no-console\s*:\s*["']off["']|eslint\s+["']no-console["']\s*:\s*["']off["']/i;

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      walkTsFiles(path, out);
    } else if (name.endsWith('.ts') || name.endsWith('.tsx')) {
      out.push(path);
    }
  }
  return out;
}

function eslintProbeFails(relPath: string, source: string): { status: number; output: string } {
  const probe = join(studioRoot, relPath);
  writeFileSync(probe, source);
  let status = 0;
  let output = '';
  try {
    execFileSync('pnpm', ['exec', 'eslint', probe], {
      cwd: studioRoot,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    status = err.status ?? 1;
    output = `${err.stdout ?? ''}${err.stderr ?? ''}`;
  } finally {
    try {
      unlinkSync(probe);
    } catch {
      /* already removed */
    }
  }
  return { status, output };
}

test('server auth db audit api trees forbid eslint-disable escape comments', () => {
  const violations: string[] = [];
  for (const root of scopedRoots) {
    for (const file of walkTsFiles(root)) {
      const text = readFileSync(file, 'utf8');
      if (FORBIDDEN.test(text)) {
        violations.push(file);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('server auth scope forbids direct stream writes in source', () => {
  const pattern = /process\.(stdout|stderr)\.write/;
  const violations: string[] = [];
  for (const root of scopedRoots) {
    for (const file of walkTsFiles(root)) {
      const text = readFileSync(file, 'utf8');
      if (pattern.test(text)) violations.push(file);
    }
  }
  assert.deepEqual(violations, []);
});

const LINT_TRAP_CASES: Array<{ name: string; rel: string; body: string; pattern: RegExp }> = [
  {
    name: 'console.log',
    rel: 'src/server/auth/__lint-trap-console.ts',
    body: 'console.log("lint-trap");\n',
    pattern: /no-console|restricted/,
  },
  {
    name: 'console alias',
    rel: 'src/server/auth/__lint-trap-alias.ts',
    body: 'const c = console;\nc.log("lint-trap");\n',
    pattern: /restricted|no-console/,
  },
  {
    name: 'globalThis.console',
    rel: 'src/server/auth/__lint-trap-global.ts',
    body: 'globalThis.console.log("lint-trap");\n',
    pattern: /restricted/,
  },
  {
    name: 'process.stdout.write',
    rel: 'src/server/auth/__lint-trap-stdout.ts',
    body: 'process.stdout.write("lint-trap");\n',
    pattern: /restricted/,
  },
  {
    name: 'process bracket stdout.write',
    rel: 'src/server/auth/__lint-trap-bracket.ts',
    body: "process['stdout'].write('lint-trap');\n",
    pattern: /restricted/,
  },
  {
    name: 'console destructuring',
    rel: 'src/server/auth/__lint-trap-destructure.ts',
    body: 'const { log } = console;\nlog("lint-trap");\n',
    pattern: /restricted/,
  },
  {
    name: 'block eslint no-console 0',
    rel: 'src/server/auth/__lint-trap-block-off.ts',
    body: '/* eslint no-console: 0 */\nconsole.log("lint-trap");\n',
    pattern: /no-console|restricted/,
  },
  {
    name: 'eslint-disable-next-line',
    rel: 'src/server/auth/__lint-trap-next-line.ts',
    body: '// eslint-disable-next-line no-console\nconsole.log("lint-trap");\n',
    pattern: /no-console|restricted/,
  },
];

for (const trap of LINT_TRAP_CASES) {
  test(`lint scope rejects ${trap.name}`, () => {
    const result = eslintProbeFails(trap.rel, trap.body);
    assert.notEqual(result.status, 0, `expected eslint failure for ${trap.name}`);
    assert.match(result.output, trap.pattern, result.output);
  });
}