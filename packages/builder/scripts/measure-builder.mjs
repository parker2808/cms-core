#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(packageRoot, 'src');
const dist = join(packageRoot, 'dist');
const packageFile = join(packageRoot, 'package.json');

/** Gzip bytes (mtime 0, level 9) recorded at the B2d round-2 head after final code changes. */
export const BASELINE_GZIP = {
  coreEsm: 6366,
  coreCjs: 6972,
  reactEsm: 23860,
  reactCjs: 24657,
  reactCss: 3798,
};

export const CORE_CAP_BYTES = 8715;

export function capFromMeasured(measuredBytes) {
  return Math.ceil(measuredBytes * 1.25);
}

export const caps = {
  coreEsm: CORE_CAP_BYTES,
  coreCjs: CORE_CAP_BYTES,
  reactEsm: capFromMeasured(BASELINE_GZIP.reactEsm),
  reactCjs: capFromMeasured(BASELINE_GZIP.reactCjs),
  reactCss: capFromMeasured(BASELINE_GZIP.reactCss),
};

if (CORE_CAP_BYTES !== 8715) {
  throw new Error(`CORE_CAP_BYTES must be 8715 B, got ${CORE_CAP_BYTES}`);
}
if (capFromMeasured(BASELINE_GZIP.coreCjs) !== CORE_CAP_BYTES) {
  throw new Error('core cap must equal ceil(core CJS baseline x 1.25)');
}

for (const key of ['coreEsm', 'coreCjs', 'reactEsm', 'reactCjs', 'reactCss']) {
  const expected =
    key === 'coreEsm' || key === 'coreCjs'
      ? CORE_CAP_BYTES
      : capFromMeasured(BASELINE_GZIP[key]);
  if (caps[key] !== expected) {
    throw new Error(`cap self-check failed for ${key}`);
  }
}

const REACT_ESM_CORE_IMPORT =
  /(?:^|[;\n])\s*import\s+(?:[\w*{}\s,]+\s+from\s+)?["']@parker2808\/cms-builder\/core["']/;
const REACT_CJS_CORE_REQUIRE =
  /(?:^|[;\n])\s*(?:const|var|let)\s+[\w$]+\s*=\s*require\s*\(\s*["']@parker2808\/cms-builder\/core["']\s*\)/m;

/** Distinctive core export bodies that must not be bundled into ./react when core is external. */
const CORE_INLINE_MARKERS = [
  'reduceBuilderCommand',
  'mergeBuilderRegistry',
  'activateBuilderDraft',
];

export function assertReactExternalizesCore({ reactEsm, reactCjs, coreEsm }) {
  if (!REACT_ESM_CORE_IMPORT.test(reactEsm)) {
    throw new Error('react ESM must import @parker2808/cms-builder/core (statement-level)');
  }
  if (!REACT_CJS_CORE_REQUIRE.test(reactCjs)) {
    throw new Error('react CJS must require @parker2808/cms-builder/core (statement-level)');
  }
  for (const marker of CORE_INLINE_MARKERS) {
    if (!coreEsm.includes(marker)) continue;
    if (new RegExp(`function\\s+${marker}\\b`).test(reactEsm)) {
      throw new Error(`react ESM appears to inline core symbol ${marker}`);
    }
    if (new RegExp(`function\\s+${marker}\\b`).test(reactCjs)) {
      throw new Error(`react CJS appears to inline core symbol ${marker}`);
    }
  }
  const inlineThreshold = BASELINE_GZIP.reactEsm + Math.ceil(BASELINE_GZIP.coreEsm * 0.85);
  const reactGzip = gzipSync(reactEsm, { level: 9, mtime: 0 }).byteLength;
  if (reactGzip > inlineThreshold) {
    throw new Error(
      `react ESM gzip ${reactGzip} B exceeds inline threshold ${inlineThreshold} B (core likely bundled)`,
    );
  }
}

export function measure({
  sourceDir = source,
  distDir = dist,
  manifest = packageFile,
  limits = caps,
} = {}) {
  const { peerDependencies = {}, dependencies = {} } = JSON.parse(readFileSync(manifest, 'utf8'));
  for (const [name, major] of Object.entries({ react: 19, zod: 4 })) {
    if (!peerDependencies[name]?.startsWith(`^${major}.`)) {
      throw new Error(`Missing ${name} ${major} peer dependency`);
    }
  }
  if (!dependencies['@parker2808/cms-core']) {
    throw new Error('Missing @parker2808/cms-core workspace dependency');
  }

  const pending = [sourceDir];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
      } else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
        if (/@portfolio\/|@\/modules\//.test(readFileSync(path, 'utf8'))) {
          throw new Error(`Host-specific import in ${path}`);
        }
      }
    }
  }

  const importSpecifiers = (code) => {
    const specifiers = [];
    for (const match of code.matchAll(/import\s*(?:\{[^}]*\}\s*)?from\s*["']([^"']+)["']/g)) {
      specifiers.push(match[1]);
    }
    for (const match of code.matchAll(/(?<![@/"'])import\s*["']([^"']+)["']/g)) {
      specifiers.push(match[1]);
    }
    for (const match of code.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      specifiers.push(match[1]);
    }
    for (const match of code.matchAll(/require\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      specifiers.push(match[1]);
    }
    return specifiers;
  };

  const allowedCmsCore = new Set([
    '@parker2808/cms-core/tree',
    '@parker2808/cms-core/react',
    '@parker2808/cms-core/contracts',
  ]);

  const assertImports = (label, code, { allowBuilderCore = false } = {}) => {
    for (const specifier of importSpecifiers(code)) {
      if (specifier === '@parker2808/cms-builder/core') {
        if (!allowBuilderCore) {
          throw new Error(`Unexpected unbundled import in ${label}: ${specifier}`);
        }
        continue;
      }
      if (specifier.startsWith('@parker2808/cms-core/')) {
        if (!allowedCmsCore.has(specifier)) {
          throw new Error(`Unexpected unbundled import in ${label}: ${specifier}`);
        }
        continue;
      }
      const peer = specifier.split('/')[0];
      const allowed = ['react', 'zod', 'react-dom'];
      if (!allowed.includes(peer) || (peer !== 'react-dom' && !peerDependencies[peer])) {
        throw new Error(`Unexpected unbundled import in ${label}: ${specifier}`);
      }
    }
  };

  const esmCode = readFileSync(join(distDir, 'core.js'), 'utf8');
  const cjsCode = readFileSync(join(distDir, 'core.cjs'), 'utf8');
  assertImports('core', esmCode);
  assertImports('core/cjs', cjsCode);

  const reactEsm = readFileSync(join(distDir, 'react.js'), 'utf8');
  const reactCjs = readFileSync(join(distDir, 'react.cjs'), 'utf8');
  assertImports('react', reactEsm, { allowBuilderCore: true });
  assertImports('react/cjs', reactCjs, { allowBuilderCore: true });
  assertReactExternalizesCore({ reactEsm, reactCjs, coreEsm: esmCode });

  const cssPath = join(distDir, 'react', 'styles.css');
  const cssCode = readFileSync(cssPath, 'utf8');

  const sizes = {
    coreEsm: gzipSync(esmCode, { level: 9, mtime: 0 }).byteLength,
    coreCjs: gzipSync(cjsCode, { level: 9, mtime: 0 }).byteLength,
    reactEsm: gzipSync(reactEsm, { level: 9, mtime: 0 }).byteLength,
    reactCjs: gzipSync(reactCjs, { level: 9, mtime: 0 }).byteLength,
    reactCss: gzipSync(cssCode, { level: 9, mtime: 0 }).byteLength,
  };

  if (sizes.coreEsm > limits.coreEsm) {
    throw new Error(`core ESM exceeds ${limits.coreEsm} bytes gzip: ${sizes.coreEsm} bytes`);
  }
  if (sizes.coreCjs > limits.coreCjs) {
    throw new Error(`core CJS exceeds ${limits.coreCjs} bytes gzip: ${sizes.coreCjs} bytes`);
  }
  if (sizes.reactEsm > limits.reactEsm) {
    throw new Error(`react ESM exceeds ${limits.reactEsm} bytes gzip: ${sizes.reactEsm} bytes`);
  }
  if (sizes.reactCjs > limits.reactCjs) {
    throw new Error(`react CJS exceeds ${limits.reactCjs} bytes gzip: ${sizes.reactCjs} bytes`);
  }
  if (sizes.reactCss > limits.reactCss) {
    throw new Error(`react CSS exceeds ${limits.reactCss} bytes gzip: ${sizes.reactCss} bytes`);
  }

  return { sizes, limits };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const result = measure();
    console.log(
      `cms-builder core ESM: ${result.sizes.coreEsm}/${caps.coreEsm} bytes gzip (cap ${CORE_CAP_BYTES} B, confirmed)`,
    );
    console.log(
      `cms-builder core CJS: ${result.sizes.coreCjs}/${caps.coreCjs} bytes gzip (cap ${CORE_CAP_BYTES} B, confirmed)`,
    );
    console.log(
      `cms-builder react ESM: ${result.sizes.reactEsm}/${caps.reactEsm} bytes gzip (baseline ${BASELINE_GZIP.reactEsm} x 1.25 => cap ${caps.reactEsm} B, confirmed)`,
    );
    console.log(
      `cms-builder react CJS: ${result.sizes.reactCjs}/${caps.reactCjs} bytes gzip (baseline ${BASELINE_GZIP.reactCjs} x 1.25 => cap ${caps.reactCjs} B, confirmed)`,
    );
    console.log(
      `cms-builder react CSS: ${result.sizes.reactCss}/${caps.reactCss} bytes gzip (baseline ${BASELINE_GZIP.reactCss} x 1.25 => cap ${caps.reactCss} B, confirmed)`,
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}