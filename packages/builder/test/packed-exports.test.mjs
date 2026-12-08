import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packageDirectory = dirname(dirname(fileURLToPath(import.meta.url)));

const EXPECTED_PACKED_FILES = [
  'package/LICENSE',
  'package/package.json',
  'package/README.md',
  'package/dist/core.js',
  'package/dist/core.cjs',
  'package/dist/core.d.ts',
  'package/dist/core.d.cts',
  'package/dist/react.js',
  'package/dist/react.cjs',
  'package/dist/react.d.ts',
  'package/dist/react.d.cts',
  'package/dist/react/styles.css',
];

test('packed builder tarball matches the dist allowlist', { timeout: 60_000 }, () => {
  const scratchDirectory = mkdtempSync(join(tmpdir(), 'cms-builder-packed-'));
  try {
    execFileSync('pnpm', ['pack', '--pack-destination', scratchDirectory], {
      cwd: packageDirectory,
      stdio: 'pipe',
    });
    const tarballs = readdirSync(scratchDirectory).filter((name) => name.endsWith('.tgz'));
    assert.equal(tarballs.length, 1);
    const packedFiles = execFileSync('tar', ['-tzf', join(scratchDirectory, tarballs[0])], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .sort();
    assert.deepEqual(packedFiles, [...EXPECTED_PACKED_FILES].sort());
    assert.ok(
      packedFiles.every(
        (path) =>
          !path.includes('/src/') &&
          !path.includes('/test/') &&
          !path.includes('/scripts/') &&
          !path.includes('/packages/') &&
          !path.includes('/apps/') &&
          !path.endsWith('.map'),
      ),
      'P1-R30: packed tarball must not include src, test, scripts, maps, packages, or apps',
    );
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
});

test('packed consumer resolves core, react and styles with a single core instance', { timeout: 120_000 }, () => {
  const repoRoot = dirname(dirname(packageDirectory));
  const scratchDirectory = mkdtempSync(join(tmpdir(), 'cms-builder-consumer-'));
  try {
    execFileSync('pnpm', ['pack', '--pack-destination', scratchDirectory], {
      cwd: packageDirectory,
      stdio: 'pipe',
    });
    execFileSync('pnpm', ['pack', '--pack-destination', scratchDirectory], {
      cwd: repoRoot,
      stdio: 'pipe',
    });
    const builderTarball = readdirSync(scratchDirectory).find((name) => name.includes('cms-builder'));
    const coreTarball = readdirSync(scratchDirectory).find((name) => name.includes('cms-core') && !name.includes('builder'));
    assert.ok(builderTarball);
    assert.ok(coreTarball);

    const consumerDirectory = join(scratchDirectory, 'consumer');
    mkdirSync(consumerDirectory);
    writeFileSync(
      join(consumerDirectory, 'package.json'),
      JSON.stringify({
        name: 'cms-builder-packed-consumer',
        private: true,
        type: 'module',
        dependencies: {
          '@parker2808/cms-builder': `file:../${builderTarball}`,
          '@parker2808/cms-core': `file:../${coreTarball}`,
          react: '^19.0.0',
          'react-dom': '^19.0.0',
          zod: '^4.0.0',
        },
      }),
    );
    execFileSync('npm', ['install', '--ignore-scripts'], {
      cwd: consumerDirectory,
      stdio: 'pipe',
    });
    writeFileSync(
      join(consumerDirectory, 'verify.mjs'),
      `import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const coreFirst = await import('@parker2808/cms-builder/core');
await import('@parker2808/cms-builder/react');
const coreSecond = await import('@parker2808/cms-builder/core');
assert.strictEqual(coreFirst.builderCoreSingleton, coreSecond.builderCoreSingleton);
assert.match(
  readFileSync(join('node_modules', '@parker2808', 'cms-builder', 'dist', 'react.js'), 'utf8'),
  /@parker2808\\/cms-builder\\/core/,
);
assert.ok(
  readFileSync(join('node_modules', '@parker2808', 'cms-builder', 'dist', 'react', 'styles.css'), 'utf8').includes('.cms-builder-'),
);
const require = createRequire(import.meta.url);
const coreCjs = require('@parker2808/cms-builder/core');
require('@parker2808/cms-builder/react');
assert.strictEqual(coreCjs.builderCoreSingleton, require('@parker2808/cms-builder/core').builderCoreSingleton);
`,
    );
    execFileSync(process.execPath, ['verify.mjs'], { cwd: consumerDirectory, stdio: 'pipe' });
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
});