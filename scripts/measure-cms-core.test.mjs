import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { measure } from './measure-cms-core.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));

test('does not reference packages/builder or measure builder core entry', () => {
  const source = readFileSync(join(scriptDir, 'measure-cms-core.mjs'), 'utf8');
  assert.doesNotMatch(source, /packages\/builder/);
  const rootDist = join(scriptDir, '..', 'dist');
  const rootManifest = join(scriptDir, '..', 'package.json');
  const sizes = measure({ distDir: rootDist, manifest: rootManifest }).sizes;
  assert.equal(sizes.core, undefined);
  assert.ok(sizes.contracts);
});

test('runtime log states blocks/server cap is approved (mutation: proposal wording fails)', () => {
  const source = readFileSync(join(scriptDir, 'measure-cms-core.mjs'), 'utf8');
  assert.doesNotMatch(source, /cap is a proposal/);
  assert.match(source, /approved cap/);
});

test('measures every built entry and rejects a breached combined cap', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'cms-budget-'));
  const sourceDir = join(fixture, 'src');
  const distDir = join(fixture, 'dist');
  const manifest = join(fixture, 'package.json');
  mkdirSync(sourceDir);
  mkdirSync(distDir);
  try {
    writeFileSync(
      manifest,
      JSON.stringify({
        peerDependencies: {
          react: '^19.0.0',
          'react-dom': '^19.0.0',
          zod: '^4.0.0',
        },
      }),
    );
    const code = 'export const value = 1;';
    const bytes = gzipSync(code, { level: 9, mtime: 0 }).byteLength;
    for (const name of ['contracts', 'engine', 'react', 'blocks']) {
      writeFileSync(join(sourceDir, `${name}.ts`), 'export {};');
      writeFileSync(join(distDir, `${name}.js`), code);
    }
    assert.deepEqual(measure({ sourceDir, distDir, manifest }).totals, {
      browser: bytes * 2,
      react: bytes,
    });
    assert.throws(
      () =>
        measure({ sourceDir, distDir, manifest, limits: { browser: bytes * 2 - 1, react: bytes } }),
      /browser exceeds/,
    );
    assert.throws(
      () =>
        measure({ sourceDir, distDir, manifest, limits: { browser: bytes * 2, react: bytes - 1 } }),
      /react exceeds/,
    );
    writeFileSync(join(distDir, 'react.js'), 'import "@portfolio/ui";');
    assert.throws(() => measure({ sourceDir, distDir, manifest }), /Unexpected unbundled import/);
    writeFileSync(join(distDir, 'react.js'), 'import "react-dom/client";');
    assert.equal(measure({ sourceDir, distDir, manifest }).totals.browser, bytes * 2);
    writeFileSync(
      manifest,
      JSON.stringify({ peerDependencies: { react: '^19.0.0', zod: '^4.0.0' } }),
    );
    assert.throws(
      () => measure({ sourceDir, distDir, manifest }),
      /Missing react-dom 19 peer dependency/,
    );
    writeFileSync(join(sourceDir, 'engine.ts'), 'import "@/modules/pages";');
    writeFileSync(
      manifest,
      JSON.stringify({
        peerDependencies: {
          react: '^19.0.0',
          'react-dom': '^19.0.0',
          zod: '^4.0.0',
        },
      }),
    );
    assert.throws(() => measure({ sourceDir, distDir, manifest }), /Host-specific import/);
    writeFileSync(join(sourceDir, 'engine.ts'), 'export {};');
    writeFileSync(
      manifest,
      JSON.stringify({
        exports: { './release': './dist/release.js' },
        peerDependencies: {
          react: '^19.0.0',
          'react-dom': '^19.0.0',
          zod: '^4.0.0',
        },
      }),
    );
    writeFileSync(join(distDir, 'release.js'), 'import "zod";\nimport "node:crypto";\n');
    assert.ok(measure({ sourceDir, distDir, manifest }).sizes.release);
    writeFileSync(join(distDir, 'release.js'), 'import "fs";\n');
    assert.throws(() => measure({ sourceDir, distDir, manifest }), /Unexpected unbundled import in release/);
    writeFileSync(join(distDir, 'release.js'), 'import "crypto";\n');
    assert.throws(() => measure({ sourceDir, distDir, manifest }), /Unexpected unbundled import in release/);
    writeFileSync(
      manifest,
      JSON.stringify({
        exports: { './release': './dist/release.js', './blocks': './dist/blocks.js' },
        peerDependencies: {
          react: '^19.0.0',
          'react-dom': '^19.0.0',
          zod: '^4.0.0',
        },
      }),
    );
    writeFileSync(join(distDir, 'release.js'), 'import "zod";\nimport "node:crypto";\n');
    writeFileSync(join(distDir, 'blocks.js'), 'import "react";\n');
    assert.throws(() => measure({ sourceDir, distDir, manifest }), /Unexpected unbundled import in blocks/);
    writeFileSync(join(distDir, 'blocks.js'), code);
    assert.throws(
      () =>
        measure({
          sourceDir,
          distDir,
          manifest,
          limits: { browser: bytes * 10, react: bytes * 10, release: bytes * 10, blocks: bytes - 1 },
        }),
      /blocks exceeds/,
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
