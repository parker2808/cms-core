import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { URL } from 'node:url';

test('typesVersions lists every package exports subpath', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const exportKeys = Object.keys(manifest.exports)
    .filter((key) => key !== './theme.css')
    .map((key) => key.replace(/^\.\//, ''))
    .sort();
  const typesKeys = Object.keys(manifest.typesVersions['*']).sort();
  assert.deepEqual(typesKeys, exportKeys);
});

test('root package specifier is not exported for ESM or CommonJS', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(manifest.exports).sort(), [
    './blocks',
    './blocks/server',
    './contracts',
    './engine',
    './react',
    './react/server',
    './release',
    './theme.css',
    './tree',
  ]);
  const specifier = '@parker2808/cms-core';
  const require = createRequire(import.meta.url);
  assert.throws(() => import.meta.resolve(specifier), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  assert.throws(() => require.resolve(specifier), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
});

test('built subpaths resolve independently with their expected exports', async () => {
  const require = createRequire(import.meta.url);
  for (const subpath of ['blocks', 'contracts', 'engine', 'tree', 'react', 'release']) {
    const specifier = `@parker2808/cms-core/${subpath}`;
    assert.match(require.resolve(specifier), new RegExp(`/dist/${subpath}\\.cjs$`));
    assert.match(import.meta.resolve(specifier), new RegExp(`/dist/${subpath}\\.js$`));
    const entry = await import(specifier);
    const required = require(specifier);
    if (subpath === 'contracts') {
      assert.equal(typeof entry.createRegistry, 'function');
      assert.equal(typeof entry.defineBlock, 'function');
      assert.equal(typeof required.createRegistry, 'function');
      assert.deepEqual(Object.keys(entry.createRegistry([])), []);
      assert.deepEqual(Object.keys(required.createRegistry([])), []);
    } else if (subpath === 'engine') {
      assert.equal(typeof entry.readSnapshot, 'function');
      assert.equal(typeof required.readSnapshot, 'function');
      assert.equal(typeof entry.checkPageAllowance, 'function');
      assert.equal(typeof required.checkPageAllowance, 'function');
    } else if (subpath === 'react') {
      assert.equal(typeof entry.schemaToFields, 'function');
      assert.equal(typeof required.schemaToFields, 'function');
    } else if (subpath === 'tree') {
      assert.equal(typeof entry.readTree, 'function');
      assert.equal(typeof required.readTree, 'function');
    } else if (subpath === 'release') {
      assert.equal(typeof entry.readRelease, 'function');
      assert.equal(typeof entry.TOKEN_SCHEMA, 'object');
      assert.equal(typeof entry.getStudioLabel, 'function');
      assert.equal(typeof entry.STUDIO_FIELD_LABELS, 'object');
      assert.equal(typeof required.readRelease, 'function');
    } else if (subpath === 'blocks') {
      assert.equal(typeof entry.renderTree, 'function');
      assert.equal(typeof entry.genericComponentRegistry, 'object');
      assert.equal(typeof required.renderTree, 'function');
    }
    assert.match(
      readFileSync(new URL(`../dist/${subpath}.d.ts`, import.meta.url), 'utf8'),
      /export/,
    );
  }
  assert.equal(
    Object.keys(require.cache).some((path) =>
      /\/(?:packages\/contracts|apps\/(?:api|web))\//.test(path),
    ),
    false,
    'importing cms-core must not load portfolio modules or block definitions',
  );
  assert.doesNotMatch(
    readFileSync(new URL('../dist/contracts.js', import.meta.url), 'utf8'),
    /@portfolio\/|@\/modules\//,
  );
  assert.match(readFileSync(new URL('../dist/react.js', import.meta.url), 'utf8'), /use client/);
  const serverSpecifier = '@parker2808/cms-core/blocks/server';
  assert.match(require.resolve(serverSpecifier), /\/dist\/blocks\/server\.cjs$/);
  assert.match(import.meta.resolve(serverSpecifier), /\/dist\/blocks\/server\.js$/);
  const serverEntry = await import(serverSpecifier);
  assert.equal(typeof serverEntry.renderProseMarkdown, 'function');
});
