import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packageDirectory = dirname(dirname(fileURLToPath(import.meta.url)));

test('packed builder tarball exposes only dist and package metadata', { timeout: 60_000 }, () => {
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
      .split('\n');
    assert.deepEqual(packedFiles, [...new Set(packedFiles)]);
    assert.ok(packedFiles.includes('package/package.json'));
    assert.ok(packedFiles.includes('package/README.md'));
    assert.ok(
      packedFiles.every((path) =>
        /^(?:package\/(?:package\.json|README\.md|LICENSE)|package\/dist\/)/.test(path),
      ),
    );
    assert.ok(
      packedFiles.every(
        (path) =>
          !path.includes('/src/') &&
          !path.includes('/test/') &&
          !path.includes('/scripts/') &&
          !path.includes('/packages/') &&
          !path.includes('/apps/'),
      ),
      'P1-R30: packed tarball must not include src, test, scripts, packages, or apps',
    );
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
});