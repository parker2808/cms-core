#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'src');
const dist = join(root, 'dist');
const packageFile = join(root, 'package.json');
const caps = {
  browser: 60 * 1024,
  react: 35 * 1024,
  /** Approved cap 9216 bytes gzip for `./release` (owner-approved 25 Dec 2026, S6 P1; was 8192). */
  release: 9 * 1024,
  blocks: 8 * 1024,
  /** Approved cap: 1958 gzip measured times 1.25 rounded up (P1-N3), set after S1d measurement. */
  blocksServer: 2448,
};

export function measure({
  sourceDir = source,
  distDir = dist,
  manifest = packageFile,
  limits = caps,
} = {}) {
  const { peerDependencies = {}, exports: packageExports = {} } = JSON.parse(
    readFileSync(manifest, 'utf8'),
  );
  for (const [name, major] of Object.entries({ react: 19, 'react-dom': 19, zod: 4 })) {
    if (!peerDependencies[name]?.startsWith(`^${major}.`)) {
      throw new Error(`Missing ${name} ${major} peer dependency`);
    }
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

  const sizes = {};
  const entries = ['contracts', 'engine', 'react'];
  if (packageExports['./tree']) entries.push('tree');
  if (packageExports['./react/server']) entries.push('react/server');
  if (packageExports['./release']) entries.push('release');
  if (packageExports['./blocks']) entries.push('blocks');
  if (packageExports['./blocks/server']) entries.push('blocks/server');
  const importSpecifiers = (source) => {
    const specifiers = [];
    for (const match of source.matchAll(/import\s*(?:\{[^}]*\}\s*)?from\s*["']([^"']+)["']/g)) {
      specifiers.push(match[1]);
    }
    for (const match of source.matchAll(/(?<![@/"'])import\s*["']([^"']+)["']/g)) {
      specifiers.push(match[1]);
    }
    for (const match of source.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      specifiers.push(match[1]);
    }
    for (const match of source.matchAll(/require\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      specifiers.push(match[1]);
    }
    return specifiers;
  };
  for (const name of entries) {
    const code = readFileSync(join(distDir, `${name}.js`)).toString();
    for (const specifier of importSpecifiers(code)) {
      if (name === 'release') {
        const peer = specifier.split('/')[0];
        if (peer === 'zod' || specifier === 'node:crypto') {
          continue;
        }
        throw new Error(`Unexpected unbundled import in release: ${specifier}`);
      }
      if (name === 'blocks') {
        if (specifier.split('/')[0] !== 'zod') {
          throw new Error(`Unexpected unbundled import in blocks: ${specifier}`);
        }
        continue;
      }
      if (name === 'blocks/server') {
        const allowed = new Set([
          'unified',
          'remark-parse',
          'remark-rehype',
          'rehype-sanitize',
          'rehype-stringify',
          'unist-util-visit',
        ]);
        const root = specifier.split('/')[0];
        if (!allowed.has(root) && !allowed.has(specifier)) {
          throw new Error(`Unexpected unbundled import in blocks/server: ${specifier}`);
        }
        continue;
      }
      const peer = specifier.split('/')[0];
      if (!['react', 'react-dom', 'zod'].includes(peer) || !peerDependencies[peer]) {
        throw new Error(`Unexpected unbundled import in ${name}: ${specifier}`);
      }
    }
    sizes[name] = gzipSync(code, { level: 9, mtime: 0 }).byteLength;
  }

  const totals = {
    browser: sizes.contracts + sizes.engine + (sizes.tree ?? 0),
    react: sizes.react + (sizes['react/server'] ?? 0),
  };
  if (packageExports['./theme.css']) {
    const css = readFileSync(join(distDir, 'theme.css'));
    sizes.css = gzipSync(css, { level: 9, mtime: 0 }).byteLength;
  }
  for (const [surface, bytes] of Object.entries(totals)) {
    if (bytes > limits[surface]) {
      throw new Error(`${surface} exceeds ${limits[surface]} bytes gzip: ${bytes} bytes`);
    }
  }
  if (packageExports['./release'] && sizes.release !== undefined) {
    if (sizes.release > limits.release) {
      throw new Error(`release exceeds ${limits.release} bytes gzip: ${sizes.release} bytes`);
    }
  }
  if (packageExports['./blocks'] && sizes.blocks !== undefined) {
    if (sizes.blocks > limits.blocks) {
      throw new Error(`blocks exceeds ${limits.blocks} bytes gzip: ${sizes.blocks} bytes`);
    }
  }
  if (packageExports['./blocks/server'] && sizes['blocks/server'] !== undefined) {
    if (sizes['blocks/server'] > limits.blocksServer) {
      throw new Error(
        `blocks/server exceeds ${limits.blocksServer} bytes gzip: ${sizes['blocks/server']} bytes`,
      );
    }
  }
  return { sizes, totals, limits };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const result = measure();
    console.log(`cms-core browser: ${result.totals.browser}/${caps.browser} bytes gzip`);
    console.log(`cms-core react: ${result.totals.react}/${caps.react} bytes gzip`);
    if (result.sizes['react/server'] !== undefined) {
      console.log(`cms-core react/server: ${result.sizes['react/server']} bytes gzip`);
    }
    if (result.sizes.css !== undefined) {
      console.log(`cms-core theme.css: ${result.sizes.css} bytes gzip (separate from JS caps)`);
    }
    if (result.sizes.release !== undefined) {
      console.log(`cms-core release: ${result.sizes.release}/${caps.release} bytes gzip`);
    }
    if (result.sizes.blocks !== undefined) {
      console.log(`cms-core blocks: ${result.sizes.blocks}/${caps.blocks} bytes gzip`);
    }
    if (result.sizes['blocks/server'] !== undefined) {
      console.log(
        `cms-core blocks/server: ${result.sizes['blocks/server']}/${caps.blocksServer} bytes gzip (approved cap, P1-N3)`,
      );
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
