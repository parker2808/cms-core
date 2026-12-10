import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const studioRoot = join(fileURLToPath(new URL('../', import.meta.url)));
const scopedRoots = [
  join(studioRoot, 'src/server/auth'),
  join(studioRoot, 'src/server/db'),
  join(studioRoot, 'src/server/audit'),
];

const FORBIDDEN =
  /eslint-disable(?:-next-line|-line)?|eslint-disable\s+no-console|no-console\s*:\s*off/i;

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

test('server auth db audit trees forbid direct stream writes', () => {
  const violations: string[] = [];
  const pattern = /process\.(stdout|stderr)\.write/;
  for (const root of scopedRoots) {
    for (const file of walkTsFiles(root)) {
      const text = readFileSync(file, 'utf8');
      if (pattern.test(text)) violations.push(file);
    }
  }
  assert.deepEqual(violations, []);
});

test('server auth db audit trees forbid eslint-disable and no-console escapes', () => {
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

test('mutation: console.log in scoped auth path fails studio eslint', () => {
  const probe = join(studioRoot, 'src/server/auth/__eslint-no-console-probe.ts');
  writeFileSync(probe, 'console.log("eslint-probe");\n');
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
      /* probe already removed */
    }
  }
  assert.notEqual(status, 0);
  assert.match(output, /no-console/);
});