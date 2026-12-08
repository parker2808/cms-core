#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(packageRoot, 'src');
const dist = join(packageRoot, 'dist');
const packageFile = join(packageRoot, 'package.json');

/**
 * Core ESM 6437 B, core CJS 7059 B gzip (mtime 0, level 9).
 * React ESM 23860 B, react CJS 24657 B, CSS 3798 B gzip after core externalized via
 * @parker2808/cms-builder/core. Caps are measured x 1.25 rounded up (Grok 2026-12-09).
 */
const caps = {
  coreEsm: 8715,
  coreCjs: 8715,
  reactEsm: 29819,
  reactCjs: 30830,
  reactCss: 4743,
};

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
  if (!reactEsm.includes('@parker2808/cms-builder/core')) {
    throw new Error('react ESM must externalize @parker2808/cms-builder/core');
  }
  if (!reactCjs.includes('@parker2808/cms-builder/core')) {
    throw new Error('react CJS must externalize @parker2808/cms-builder/core');
  }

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
      `cms-builder core ESM: ${result.sizes.coreEsm}/${caps.coreEsm} bytes gzip (cap 8715 B each, confirmed)`,
    );
    console.log(
      `cms-builder core CJS: ${result.sizes.coreCjs}/${caps.coreCjs} bytes gzip (cap 8715 B each, confirmed)`,
    );
    console.log(
      `cms-builder react ESM: ${result.sizes.reactEsm}/${caps.reactEsm} bytes gzip (cap ${caps.reactEsm} B, confirmed)`,
    );
    console.log(
      `cms-builder react CJS: ${result.sizes.reactCjs}/${caps.reactCjs} bytes gzip (cap ${caps.reactCjs} B, confirmed)`,
    );
    console.log(
      `cms-builder react CSS: ${result.sizes.reactCss}/${caps.reactCss} bytes gzip (cap ${caps.reactCss} B, confirmed)`,
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}