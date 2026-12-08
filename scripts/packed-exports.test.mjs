import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packageDirectory = dirname(dirname(fileURLToPath(import.meta.url)));

test('packed tarball installs with only subpath exports', { timeout: 60_000 }, () => {
  const scratchDirectory = mkdtempSync(join(tmpdir(), 'cms-core-packed-'));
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
      .split('\n');
    assert.equal(packedFiles.length, 38);
    assert.deepEqual(packedFiles, [...new Set(packedFiles)]);
    assert.ok(packedFiles.includes('package/package.json'));
    assert.ok(packedFiles.includes('package/README.md'));
    assert.ok(packedFiles.includes('package/LICENSE'));
    assert.ok(
      packedFiles.every((path) =>
        /^(?:package\/(?:package\.json|README\.md|LICENSE)|package\/dist\/(?:[^/]+|release\.(?:js|cjs|d\.ts|d\.cts)|blocks\.(?:js|cjs|d\.ts|d\.cts)|blocks\/server\.(?:js|cjs|d\.ts|d\.cts)|react\/server\.(?:js|cjs|d\.ts|d\.cts)))$/.test(path),
      ),
    );
    assert.ok(
      packedFiles.every(
        (path) => !path.includes('/apps/') && !path.startsWith('package/apps/'),
      ),
      'P1-R11: packed tarball must not include apps/',
    );
    assert.ok(
      packedFiles.every(
        (path) => !path.includes('/packages/') && !path.startsWith('package/packages/'),
      ),
      'P1-R11: packed tarball must not include packages/',
    );
    const consumerDirectory = join(scratchDirectory, 'consumer');
    mkdirSync(consumerDirectory);
    writeFileSync(
      join(consumerDirectory, 'package.json'),
      JSON.stringify({
        name: 'cms-core-packed-consumer',
        private: true,
        type: 'module',
        dependencies: { '@parker2808/cms-core': `file:../${tarballs[0]}` },
      }),
    );
    execFileSync(
      'pnpm',
      [
        'install',
        '--prefer-offline',
        '--ignore-scripts',
        '--config.auto-install-peers=false',
      ],
      {
        cwd: consumerDirectory,
        stdio: 'pipe',
      },
    );
    writeFileSync(
      join(consumerDirectory, 'verify.mjs'),
      `import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const packageName = '@parker2808/cms-core';
for (const subpath of ['contracts', 'engine', 'tree', 'react', 'react/server', 'release', 'blocks', 'blocks/server', 'theme.css']) {
  const specifier = packageName + '/' + subpath;
  const esmPath = fileURLToPath(import.meta.resolve(specifier));
  const cjsPath = require.resolve(specifier);
  for (const resolvedPath of [esmPath, cjsPath]) {
    assert.ok(existsSync(resolvedPath), specifier + ' must exist in the tarball');
    assert.ok(realpathSync(resolvedPath).startsWith(realpathSync(join('node_modules', '@parker2808', 'cms-core')) + sep), specifier + ' must resolve from the installed tarball');
  }
}
assert.throws(() => import.meta.resolve(packageName), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
assert.throws(() => require.resolve(packageName), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
`,
    );
    execFileSync(process.execPath, ['verify.mjs'], { cwd: consumerDirectory, stdio: 'pipe' });
    assert.equal(
      JSON.parse(
        readFileSync(join(consumerDirectory, 'node_modules/@parker2808/cms-core/package.json')),
      ).name,
      '@parker2808/cms-core',
    );
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
});

test('P1-R11 root pack contains no apps or packages workspace paths', { timeout: 60_000 }, () => {
  const scratchDirectory = mkdtempSync(join(tmpdir(), 'cms-core-packed-p1r11-'));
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
      .split('\n');
    for (const path of packedFiles) {
      assert.ok(!/^package\/apps\//.test(path), path);
      assert.ok(!/^package\/packages\//.test(path), path);
    }
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
});
