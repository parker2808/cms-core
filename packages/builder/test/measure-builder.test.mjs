import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import {
  BASELINE_GZIP,
  capFromMeasured,
  caps,
  CORE_CAP_BYTES,
  measure as measureBuilder,
} from '../scripts/measure-builder.mjs';

const builderDir = dirname(dirname(fileURLToPath(import.meta.url)));

test('recorded caps match ceil(measured baseline x 1.25) and fixed core caps', () => {
  assert.equal(CORE_CAP_BYTES, 8715);
  assert.equal(capFromMeasured(6972), 8715);
  assert.equal(capFromMeasured(BASELINE_GZIP.coreCjs), CORE_CAP_BYTES);
  assert.equal(caps.coreEsm, CORE_CAP_BYTES);
  assert.equal(caps.coreCjs, CORE_CAP_BYTES);
  assert.equal(caps.reactEsm, capFromMeasured(BASELINE_GZIP.reactEsm));
  assert.equal(caps.reactCjs, capFromMeasured(BASELINE_GZIP.reactCjs));
  assert.equal(caps.reactCss, capFromMeasured(BASELINE_GZIP.reactCss));
  assert.equal(caps.reactEsm, 29825);
  assert.equal(caps.reactCjs, 30822);
  assert.equal(caps.reactCss, 4748);
});

test('runtime log marks builder caps as confirmed with arithmetic (mutation: proposed-only wording fails)', () => {
  const source = readFileSync(join(builderDir, 'scripts', 'measure-builder.mjs'), 'utf8');
  assert.match(source, /cap \$\{CORE_CAP_BYTES\} B, confirmed/);
  assert.match(source, /baseline \$\{BASELINE_GZIP\.reactEsm\} x 1\.25/);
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
    const reactEsmCode =
      'import { reduceBuilderCommand } from "@parker2808/cms-builder/core";\nexport const ui = reduceBuilderCommand;\n';
    const reactCjsCode =
      'var core = require("@parker2808/cms-builder/core");\nexports.ui = core.reduceBuilderCommand;\n';
    const css = '.cms-builder-x { color: var(--builder-fg, #000); }\n';
    const bytes = gzipSync(code, { level: 9, mtime: 0 }).byteLength;
    const reactBytes = gzipSync(reactEsmCode, { level: 9, mtime: 0 }).byteLength;
    const cssBytes = gzipSync(css, { level: 9, mtime: 0 }).byteLength;
    writeFileSync(join(sourceDir, 'index.ts'), 'export {};');
    writeFileSync(join(distDir, 'core.js'), code);
    writeFileSync(join(distDir, 'core.cjs'), code);
    writeFileSync(join(distDir, 'react.js'), reactEsmCode);
    writeFileSync(join(distDir, 'react.cjs'), reactCjsCode);
    writeFileSync(join(distDir, 'react', 'styles.css'), css);
    assert.deepEqual(measureBuilder({ sourceDir, distDir, manifest }).sizes, {
      coreEsm: bytes,
      coreCjs: bytes,
      reactEsm: reactBytes,
      reactCjs: reactBytes,
      reactCss: cssBytes,
    });
    const limits = {
      coreEsm: bytes,
      coreCjs: bytes,
      reactEsm: reactBytes,
      reactCjs: reactBytes,
      reactCss: cssBytes,
    };
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { ...limits, reactCss: cssBytes - 1 },
        }),
      /react CSS exceeds/,
    );
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { ...limits, reactCjs: reactBytes - 1 },
        }),
      /react CJS exceeds/,
    );
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { ...limits, reactEsm: reactBytes - 1 },
        }),
      /react ESM exceeds/,
    );
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { ...limits, coreCjs: bytes - 1 },
        }),
      /core CJS exceeds/,
    );
    assert.throws(
      () =>
        measureBuilder({
          sourceDir,
          distDir,
          manifest,
          limits: { ...limits, coreEsm: bytes - 1 },
        }),
      /core ESM exceeds/,
    );
    writeFileSync(join(distDir, 'core.js'), 'import "fs";\n');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /Unexpected unbundled import/);
    writeFileSync(join(distDir, 'core.js'), code);
    writeFileSync(join(distDir, 'react.js'), 'import "fs";\n');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /Unexpected unbundled import in react/);
    writeFileSync(join(distDir, 'react.js'), 'export const ui = 1;\n');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /must import @parker2808\/cms-builder\/core/);
    writeFileSync(join(distDir, 'react.js'), reactEsmCode);
    writeFileSync(join(distDir, 'react.cjs'), 'export const ui = 1;\n');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /must require @parker2808\/cms-builder\/core/);
    writeFileSync(join(sourceDir, 'bad.ts'), 'import "@/modules/pages";');
    assert.throws(() => measureBuilder({ sourceDir, distDir, manifest }), /Host-specific import/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});