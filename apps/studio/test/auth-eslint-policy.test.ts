import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertRepoAuthTreeClean,
  createStudioLintSandbox,
  eslintSandboxProbe,
} from './auth-temp-sandbox.ts';

const studioRoot = join(fileURLToPath(new URL('../', import.meta.url)));

const scopedRoots = [
  join(studioRoot, 'app/api/auth'),
  join(studioRoot, 'src/server/auth'),
  join(studioRoot, 'src/server/db'),
  join(studioRoot, 'src/server/audit'),
  join(studioRoot, 'src/server/ratelimit'),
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

const LINT_TRAP_CASES: Array<{ name: string; probe: string; body: string; pattern: RegExp }> = [
  {
    name: 'console.log',
    probe: '__lint-trap-console.ts',
    body: 'console.log("lint-trap");\n',
    pattern: /no-console|restricted/,
  },
  {
    name: 'console alias',
    probe: '__lint-trap-alias.ts',
    body: 'const c = console;\nc.log("lint-trap");\n',
    pattern: /restricted|no-console/,
  },
  {
    name: 'globalThis.console',
    probe: '__lint-trap-global.ts',
    body: 'globalThis.console.log("lint-trap");\n',
    pattern: /restricted/,
  },
  {
    name: 'process.stdout.write',
    probe: '__lint-trap-stdout.ts',
    body: 'process.stdout.write("lint-trap");\n',
    pattern: /restricted/,
  },
  {
    name: 'process bracket stdout.write',
    probe: '__lint-trap-bracket.ts',
    body: "process['stdout'].write('lint-trap');\n",
    pattern: /restricted/,
  },
  {
    name: 'console destructuring',
    probe: '__lint-trap-destructure.ts',
    body: 'const { log } = console;\nlog("lint-trap");\n',
    pattern: /restricted/,
  },
  {
    name: 'block eslint no-console 0',
    probe: '__lint-trap-block-off.ts',
    body: '/* eslint no-console: 0 */\nconsole.log("lint-trap");\n',
    pattern: /no-console|restricted/,
  },
  {
    name: 'eslint-disable-next-line',
    probe: '__lint-trap-next-line.ts',
    body: '// eslint-disable-next-line no-console\nconsole.log("lint-trap");\n',
    pattern: /no-console|restricted/,
  },
  {
    name: 'node:console import',
    probe: '__lint-trap-node-console.ts',
    body: "import { log } from 'node:console';\nlog('lint-trap');\n",
    pattern: /restricted-imports|no-console|restricted/,
  },
  {
    name: 'node:console namespace',
    probe: '__lint-trap-node-console-ns.ts',
    body: "import * as cs from 'node:console';\ncs.log('lint-trap');\n",
    pattern: /restricted-imports|restricted/,
  },
  {
    name: 'node:process stdout import',
    probe: '__lint-trap-node-process-stdout.ts',
    body: "import { stdout } from 'node:process';\nstdout.write('lint-trap');\n",
    pattern: /restricted-imports|restricted/,
  },
  {
    name: 'node:process default stdout alias',
    probe: '__lint-trap-node-process-default.ts',
    body: "import p2 from 'node:process';\np2.stdout.write('lint-trap');\n",
    pattern: /restricted-imports|restricted/,
  },
  {
    name: 'globalThis console alias',
    probe: '__lint-trap-global-alias.ts',
    body: "const g = globalThis;\ng.console.log('lint-trap');\n",
    pattern: /restricted/,
  },
  {
    name: 'process local alias stdout',
    probe: '__lint-trap-process-alias.ts',
    body: "const p = process;\np.stdout.write('lint-trap');\n",
    pattern: /restricted/,
  },
  {
    name: 'window.console',
    probe: '__lint-trap-window.ts',
    body: '(window as unknown as { console: Console }).console.log("lint-trap");\n',
    pattern: /restricted/,
  },
  {
    name: 'fs writeSync fd1',
    probe: '__lint-trap-fs-writeSync.ts',
    body: "import { writeSync } from 'node:fs';\nwriteSync(1, 'lint-trap');\n",
    pattern: /restricted-imports|restricted/,
  },
  {
    name: 'fs writeFileSync dev stdout',
    probe: '__lint-trap-fs-devstdout.ts',
    body: "import { writeFileSync } from 'node:fs';\nwriteFileSync('/dev/stdout', 'lint-trap');\n",
    pattern: /restricted-imports|restricted/,
  },
  {
    name: 'process.emitWarning',
    probe: '__lint-trap-emitWarning.ts',
    body: "process.emitWarning('lint-trap');\n",
    pattern: /restricted/,
  },
  {
    name: 'util.debuglog',
    probe: '__lint-trap-debuglog.ts',
    body: "import { debuglog } from 'node:util';\nconst log = debuglog('lint');\nlog('trap');\n",
    pattern: /restricted-imports|restricted/,
  },
];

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

for (const trap of LINT_TRAP_CASES) {
  test(`lint scope rejects ${trap.name} (sandbox)`, () => {
    const sandbox = createStudioLintSandbox();
    try {
      const result = eslintSandboxProbe(sandbox, trap.probe, trap.body);
      assert.notEqual(result.status, 0, `expected eslint failure for ${trap.name}`);
      assert.match(result.output, trap.pattern, result.output);
    } finally {
      sandbox.cleanup();
    }
  });
}

after(() => {
  assertRepoAuthTreeClean();
});