import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { measure as measureBuilder } from '../scripts/measure-builder.mjs';

const builderDir = dirname(dirname(fileURLToPath(import.meta.url)));

test('runtime log marks builder caps as confirmed (mutation: proposed-only wording fails)', () => {
  const source = readFileSync(join(builderDir, 'scripts', 'measure-builder.mjs'), 'utf8');
  assert.match(source, /cap 8715 B each, confirmed/);
  assert.match(source, /react ESM:.*confirmed/);
  assert.match(source, /react CSS:.*confirmed/);
  assert.doesNotMatch(source, /proposed cap 8715/);
  assert.doesNotMatch(source, /B2d cap pending/);
});

test('measures built artifacts and rejects breached caps per target', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'cms-builder-budget-'));
  const sourceDir = join(fixture, 'src');
  const distDir = join(fixture, 'dist');
  const manifest = join(fixture, 'package.json');
  mkdirSync(sourceDir, { recursive: true });
  mkdirSync(join(distDir, 'react'), { recursive: true });
  try {
    writeFileSync(
      manifest,
      JSON.stringify({
        peerDependencies: { react: '^19.0.0', zod: '^4.0.0' },
        dependencies: { '@parker2808/cms-core': 'workspace:*' },
      }),
    );
    const code = 'import "zod";\nexport const value = 1;\n';
    const reactCode = 'import "@parker2808/cms-builder/core";\nexport const ui = 1;\n';
    const css = '.cms-builder-x { color: var(--builder-fg, #000); }\n';
    const bytes = gzipSync(code, { level: 9, mtime: 0 }).byteLength;
    const reactBytes = gzipSync(reactCode, { level: 9, mtime: 0 }).byteLength;
    const cssBytes = gzipSync(css, { level: 9, mtime: 0 }).byteLength;
    writeFileSync(join(sourceDir, 'index.ts'), 'export {};');
    writeFileSync(join(distDir, 'core.js'), code);
    writeFileSync(join(distDir, 'core.cjs'), code);
    writeFileSync(join(distDir, 'react.js'), reactCode);
    writeFileSync(join(distDir, 'react.cjs'), reactCode);
    writeFileSync(join(distDir, 'react', 'styles.css'), css);
    assert.deepEqual(measureBuilder({ sourceDir, distDir, manifest }).sizes, {
      coreEsm: bytes,
      coreCjs: bytes,
      reactEsm: reactBytes,
      reactCjs: reactBytes,
      reactCss: cssBytes,
    });
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { coreEsm: bytes, coreCjs: bytes, reactEsm: reactBytes, reactCjs: reactBytes, reactCss: cssBytes - 1 },
        }),
      /react CSS exceeds/,
    );
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { coreEsm: bytes, coreCjs: bytes, reactEsm: reactBytes - 1, reactCjs: reactBytes, reactCss: cssBytes },
        }),
      /react ESM exceeds/,
    );
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { coreEsm: bytes - 1, coreCjs: bytes, reactEsm: reactBytes, reactCjs: reactBytes, reactCss: cssBytes },
        }),
      /core ESM exceeds/,
    );
    writeFileSync(join(distDir, 'core.js'), 'import "fs";\n');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /Unexpected unbundled import/);
    writeFileSync(join(distDir, 'core.js'), code);
    writeFileSync(join(distDir, 'react.js'), 'import "fs";\n');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /Unexpected unbundled import in react/);
    writeFileSync(join(distDir, 'react.js'), 'export const ui = 1;\n');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /must externalize/);
    writeFileSync(join(sourceDir, 'bad.ts'), 'import "@/modules/pages";');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /Host-specific import/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});