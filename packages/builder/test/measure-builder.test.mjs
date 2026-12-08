import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { measure as measureBuilder } from '../scripts/measure-builder.mjs';

const builderDir = dirname(dirname(fileURLToPath(import.meta.url)));

test('runtime log marks builder cap as confirmed (mutation: proposed-only wording fails)', () => {
  const source = readFileSync(join(builderDir, 'scripts', 'measure-builder.mjs'), 'utf8');
  assert.match(source, /cap 8715 B each, confirmed/);
  assert.doesNotMatch(source, /proposed cap 8715/);
});

test('measures built core formats and rejects a breached cap', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'cms-builder-budget-'));
  const sourceDir = join(fixture, 'src');
  const distDir = join(fixture, 'dist');
  const manifest = join(fixture, 'package.json');
  mkdirSync(sourceDir);
  mkdirSync(distDir);
  try {
    writeFileSync(
      manifest,
      JSON.stringify({
        peerDependencies: { react: '^19.0.0', zod: '^4.0.0' },
        dependencies: { '@parker2808/cms-core': 'workspace:*' },
      }),
    );
    const code = 'import "zod";\nexport const value = 1;\n';
    const bytes = gzipSync(code, { level: 9, mtime: 0 }).byteLength;
    writeFileSync(join(sourceDir, 'index.ts'), 'export {};');
    writeFileSync(join(distDir, 'core.js'), code);
    writeFileSync(join(distDir, 'core.cjs'), code);
    writeFileSync(join(distDir, 'react.js'), code);
    writeFileSync(join(distDir, 'react.cjs'), code);
    assert.deepEqual(measureBuilder({ sourceDir, distDir, manifest }).sizes, {
      coreEsm: bytes,
      coreCjs: bytes,
      reactEsm: bytes,
      reactCjs: bytes,
    });
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { coreEsm: bytes, coreCjs: bytes - 1 },
        }),
      /core CJS exceeds/,
    );
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { coreEsm: bytes - 1, coreCjs: bytes },
        }),
      /core ESM exceeds/,
    );
    writeFileSync(join(distDir, 'core.js'), 'import "fs";\n');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /Unexpected unbundled import/);
    writeFileSync(join(distDir, 'core.js'), code);
    writeFileSync(join(sourceDir, 'bad.ts'), 'import "@/modules/pages";');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /Host-specific import/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});