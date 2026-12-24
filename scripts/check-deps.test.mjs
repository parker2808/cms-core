import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkAllDependencyBoundaries,
  checkBuilderSpecifier,
  checkDependencies,
  checkStudioPrismaGeneratedImport,
  checkStudioPrivilegedDbImport,
  checkStudioSpecifier,
  scanSource,
} from './check-deps.mjs';

test('rejects host imports across static, side-effect, re-export, type and dynamic forms', () => {
  const root = '/tmp/standalone-cms-core';
  const file = join(root, 'src', 'entry.ts');
  for (const source of [
    "import '@portfolio/contracts';",
    "export * from '@/modules/pages';",
    "import type { Foo } from 'packages/contracts';",
    "type Foo = import('@portfolio/contracts').Foo;",
    "const host = require('apps/web');",
    "const host = import('../../apps/web');",
    "import foo from '@parker2808/other';",
  ]) {
    assert.equal(scanSource(source, file, root).length, 1, source);
  }
});

test('root policy rejects bare @parker2808/cms-core package entry import', () => {
  const root = '/tmp/standalone-cms-core';
  const file = join(root, 'src', 'entry.ts');
  assert.equal(
    scanSource("import type { x } from '@parker2808/cms-core';", file, root).length,
    1,
  );
});

test('allows local modules, peers, built output and package self-references', () => {
  const root = '/tmp/standalone-cms-core';
  const file = join(root, 'src', 'entry.ts');
  assert.deepEqual(
    scanSource(
      "import { z } from 'zod'; export * from './engine'; import '@parker2808/cms-core/contracts';",
      file,
      root,
    ),
    [],
  );
});

test('blocks sources do not import react', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const reactImport = /(?:import|export)\s[^'"]*['"]react(?:\/|['"])/;
  const files = [
    join(root, 'src/blocks.ts'),
    join(root, 'src/blocks-server.ts'),
    join(root, 'src/blocks/shared.ts'),
    join(root, 'src/blocks/schemas.ts'),
    join(root, 'src/blocks/definitions.ts'),
    join(root, 'src/blocks/registry.ts'),
    join(root, 'src/blocks/slots.ts'),
    join(root, 'src/blocks/render-tree.ts'),
    join(root, 'src/blocks/server/constants.ts'),
    join(root, 'src/blocks/server/safe-href.ts'),
    join(root, 'src/blocks/server/sanitize-schema.ts'),
    join(root, 'src/blocks/server/markdown-depth.ts'),
    join(root, 'src/blocks/server/rehype-secure-resources.ts'),
    join(root, 'src/blocks/server/render-prose-markdown.ts'),
  ];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(source, reactImport, file);
  }
});

test('standalone manifest and source reject workspace dependencies and host imports', () => {
  const root = mkdtempSync(join(tmpdir(), 'cms-core-deps-'));
  for (const directory of ['src', 'scripts', 'test']) mkdirSync(join(root, directory));
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-core',
      dependencies: { '@portfolio/contracts': 'workspace:*' },
    }),
  );
  writeFileSync(join(root, 'src', 'entry.ts'), "import '@portfolio/ui';");
  assert.equal(checkDependencies(root).length, 2);
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: '@parker2808/cms-core', peerDependencies: { zod: '^4.0.0' } }),
  );
  writeFileSync(join(root, 'src', 'entry.ts'), "import { z } from 'zod';");
  assert.deepEqual(checkDependencies(root), []);
});

test('builder test sources may import vitest and testing-library', () => {
  const builderRoot = '/tmp/builder-cms-core-tests';
  const file = join(builderRoot, 'src', 'react', 'panel.test.tsx');
  assert.deepEqual(
    scanSource("import { expect, it } from 'vitest';", file, builderRoot, checkBuilderSpecifier),
    [],
  );
  assert.deepEqual(
    scanSource("import { screen } from '@testing-library/react';", file, builderRoot, checkBuilderSpecifier),
    [],
  );
  assert.equal(
    scanSource("import { useTranslations } from 'next-intl';", file, builderRoot, checkBuilderSpecifier)
      .length,
    1,
  );
});

test('builder package rejects forbidden imports and allows cms-core subpaths', () => {
  const builderRoot = '/tmp/builder-cms-core';
  const file = join(builderRoot, 'src', 'core.ts');
  assert.equal(
    scanSource("import x from 'lil.p/foo';", file, builderRoot, checkBuilderSpecifier).length,
    1,
  );
  assert.equal(
    scanSource("import { useTranslations } from 'next-intl';", file, builderRoot, checkBuilderSpecifier)
      .length,
    1,
  );
  assert.equal(
    scanSource("import { Button } from '@portfolio/ui';", file, builderRoot, checkBuilderSpecifier)
      .length,
    1,
  );
  assert.equal(
    scanSource("import type { z } from 'zod';", file, builderRoot, checkBuilderSpecifier).length,
    0,
  );
  assert.deepEqual(
    scanSource(
      "import type { ComponentRegistry } from '@parker2808/cms-core/tree';",
      file,
      builderRoot,
      checkBuilderSpecifier,
    ),
    [],
  );
  const coreFile = join(builderRoot, 'src', 'core', 'index.ts');
  assert.equal(
    scanSource("import x from '@parker2808/cms-builder/core';", coreFile, builderRoot, checkBuilderSpecifier)
      .length,
    1,
  );
  assert.equal(
    scanSource("import { useState } from 'react';", coreFile, builderRoot, checkBuilderSpecifier).length,
    1,
  );
  assert.equal(
    scanSource("import x from '../../apps/web';", file, builderRoot, checkBuilderSpecifier).length,
    1,
  );
  assert.equal(
    scanSource("import x from '@parker2808/cms-core';", file, builderRoot, checkBuilderSpecifier)
      .length,
    1,
  );
});

test('builder manifest allows workspace cms-core dependency only', () => {
  const builderRoot = mkdtempSync(join(tmpdir(), 'cms-builder-deps-'));
  mkdirSync(join(builderRoot, 'src'));
  writeFileSync(
    join(builderRoot, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-builder',
      dependencies: { '@parker2808/cms-core': 'workspace:*', 'lil.p': '1.0.0' },
    }),
  );
  writeFileSync(join(builderRoot, 'src', 'entry.ts'), 'export {};');
  assert.ok(
    checkDependencies(builderRoot, 'builder').some((line) => line.includes('lil.p')),
  );
  writeFileSync(
    join(builderRoot, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-builder',
      dependencies: { '@parker2808/cms-core': 'workspace:*' },
    }),
  );
  writeFileSync(
    join(builderRoot, 'src', 'entry.ts'),
    "import type { DraftTransport } from '@parker2808/cms-core/tree';\nexport type { DraftTransport };",
  );
  assert.deepEqual(checkDependencies(builderRoot, 'builder'), []);
  writeFileSync(
    join(builderRoot, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-builder',
      dependencies: { '@parker2808/cms-other': 'workspace:*' },
    }),
  );
  assert.ok(checkDependencies(builderRoot, 'builder').length >= 1);
});

test('live workspace boundary includes packages/builder and apps/studio', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  assert.deepEqual(checkAllDependencyBoundaries(root), []);
});

test('studio allows Playwright and axe packages only under e2e/', () => {
  const studioRoot = '/tmp/studio-e2e-boundary';
  const e2eFile = join(studioRoot, 'e2e', 'smoke.spec.ts');
  const srcFile = join(studioRoot, 'src', 'app', 'page.tsx');
  const testFile = join(studioRoot, 'test', 'page.test.ts');
  for (const specifier of [
    '@playwright/test',
    '@axe-core/playwright',
    '@playwright/test/reporter',
  ]) {
    assert.equal(checkStudioSpecifier(specifier, e2eFile, studioRoot), null, specifier);
    assert.match(
      checkStudioSpecifier(specifier, srcFile, studioRoot) ?? '',
      /host or external-package import/,
      specifier,
    );
    assert.notEqual(checkStudioSpecifier(specifier, testFile, studioRoot), null, specifier);
  }
  for (const specifier of ['playwright-core', 'playwright', '@playwright/test-utils', '@axe-core/react']) {
    assert.notEqual(checkStudioSpecifier(specifier, e2eFile, studioRoot), null, specifier);
  }
});

test('studio tree scan covers e2e/ and rejects Playwright imports outside it', () => {
  const studioRoot = mkdtempSync(join(tmpdir(), 'cms-studio-e2e-'));
  mkdirSync(join(studioRoot, 'e2e'), { recursive: true });
  mkdirSync(join(studioRoot, 'src'), { recursive: true });
  writeFileSync(
    join(studioRoot, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-studio',
      devDependencies: { '@playwright/test': '1.65.2', '@axe-core/playwright': '4.14.1' },
    }),
  );
  writeFileSync(
    join(studioRoot, 'e2e', 'smoke.spec.ts'),
    "import { test } from '@playwright/test';\nimport AxeBuilder from '@axe-core/playwright';\nexport { test, AxeBuilder };",
  );
  assert.deepEqual(checkDependencies(studioRoot, 'studio'), []);
  writeFileSync(join(studioRoot, 'e2e', 'leak.ts'), "import x from 'playwright-core';\nexport { x };");
  assert.ok(
    checkDependencies(studioRoot, 'studio').some((line) => line.includes('leak.ts')),
    'e2e/ must be scanned',
  );
  writeFileSync(join(studioRoot, 'e2e', 'leak.ts'), 'export {};');
  writeFileSync(join(studioRoot, 'src', 'page.ts'), "import { test } from '@playwright/test';\nexport { test };");
  assert.ok(
    checkDependencies(studioRoot, 'studio').some((line) => line.includes(join('src', 'page.ts'))),
    'src/ must still reject Playwright',
  );
});

test('studio pins Playwright and axe devDependencies exactly with a test:e2e script', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const studio = JSON.parse(readFileSync(join(root, 'apps', 'studio', 'package.json'), 'utf8'));
  assert.equal(studio.devDependencies['@playwright/test'], '1.65.2');
  assert.equal(studio.devDependencies['@axe-core/playwright'], '4.14.1');
  assert.equal(studio.scripts['test:e2e'], 'playwright test');
  const rootManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const [name, command] of Object.entries(rootManifest.scripts ?? {})) {
    assert.ok(!name.includes('e2e'), `no root script name may contain e2e: ${name}`);
    assert.ok(
      !/e2e|playwright/i.test(command),
      `no root script command may run e2e or Playwright: ${name}`,
    );
  }
});

test('lockfile resolves one playwright-core and the pinned Playwright and axe packages', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
  const versionsOf = (name) =>
    [
      ...new Set(
        [...lock.matchAll(new RegExp(`^  '?${name}@([^':(]+)'?:$`, 'gm'))].map((match) => match[1]),
      ),
    ].sort();
  assert.deepEqual(versionsOf('playwright-core'), ['1.65.2']);
  assert.deepEqual(versionsOf('playwright'), ['1.65.2']);
  assert.deepEqual(versionsOf('@playwright/test'), ['1.65.2']);
  assert.deepEqual(versionsOf('@axe-core/playwright'), ['4.14.1']);
  assert.deepEqual(versionsOf('axe-core'), ['4.14.1']);
});

test('live studio tree has no Auth.js imports outside src/server/auth (ADR-13)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const studioRoot = join(root, 'apps', 'studio');
  const failures = checkDependencies(studioRoot, 'studio').filter((line) =>
    line.includes('Auth.js imports'),
  );
  assert.deepEqual(failures, []);
});

test('studio rejects next-auth outside src/server/auth (ADR-13)', () => {
  const studioRoot = '/tmp/studio-auth-import';
  const allowed = join(studioRoot, 'src', 'server', 'auth', 'config.ts');
  const denied = join(studioRoot, 'src', 'server', 'routes.ts');
  assert.deepEqual(
    scanSource("import NextAuth from 'next-auth';", allowed, studioRoot, checkStudioSpecifier),
    [],
  );
  assert.equal(
    scanSource("import GitHub from 'next-auth/providers/github';", denied, studioRoot, checkStudioSpecifier)
      .length,
    1,
  );
});

test('studio package rejects lil.p and lil-p imports and allows cms-core subpaths', () => {
  const studioRoot = '/tmp/studio-cms-core';
  const file = join(studioRoot, 'src', 'entry.ts');
  assert.equal(
    scanSource("import x from 'lil.p/foo';", file, studioRoot, checkStudioSpecifier).length,
    1,
  );
  assert.equal(
    scanSource("import x from '../../../lil.p/src/api';", file, studioRoot, checkStudioSpecifier)
      .length,
    1,
  );
  assert.equal(
    scanSource("import y from 'lil-p/pages';", file, studioRoot, checkStudioSpecifier).length,
    1,
  );
  assert.equal(
    scanSource("import z from '@portfolio/ui';", file, studioRoot, checkStudioSpecifier).length,
    1,
  );
  assert.deepEqual(
    scanSource(
      "import { validateTreeForPublish } from '@parker2808/cms-core/tree';",
      file,
      studioRoot,
      checkStudioSpecifier,
    ),
    [],
  );
  assert.equal(
    scanSource("import type { x } from '@parker2808/cms-core';", file, studioRoot, checkStudioSpecifier)
      .length,
    1,
  );
  assert.deepEqual(
    scanSource("import Link from 'next/link';", file, studioRoot, checkStudioSpecifier),
    [],
  );
  assert.deepEqual(
    scanSource(
      "import { PrismaMariaDb } from '@prisma/adapter-mariadb'; import mariadb from 'mariadb';",
      file,
      studioRoot,
      checkStudioSpecifier,
    ),
    [],
  );
});

test('studio manifest rejects host dependencies', () => {
  const studioRoot = mkdtempSync(join(tmpdir(), 'cms-studio-deps-'));
  mkdirSync(join(studioRoot, 'src'), { recursive: true });
  writeFileSync(
    join(studioRoot, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-studio',
      dependencies: {
        '@parker2808/cms-core': 'workspace:*',
        'lil-p': '1.0.0',
        next: '16.5.1',
        react: '19.1.7',
        'react-dom': '19.1.7',
      },
    }),
  );
  writeFileSync(join(studioRoot, 'src', 'entry.ts'), 'export {};');
  assert.ok(checkDependencies(studioRoot, 'studio').some((line) => line.includes('lil-p')));
  writeFileSync(
    join(studioRoot, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-studio',
      dependencies: {
        '@parker2808/cms-core': 'workspace:*',
        next: '16.5.1',
        react: '19.1.7',
        'react-dom': '19.1.7',
      },
    }),
  );
  writeFileSync(
    join(studioRoot, 'src', 'entry.ts'),
    "import { validateTreeForPublish } from '@parker2808/cms-core/tree';\nexport { validateTreeForPublish };",
  );
  assert.deepEqual(checkDependencies(studioRoot, 'studio'), []);
});

// S5 P5: the three lock and move helpers are privileged. A projects or http file that imports one is refused; the
// db factory files that wire them into StudioTx are not.
for (const basename of ['move-latest-rows', 'release-lock', 'publish-lock']) {
  test(`studio policy refuses an outside import of ${basename}.ts and allows it inside db`, () => {
    const studioRoot = mkdtempSync(join(tmpdir(), `cms-studio-${basename}-`));
    const outsideFile = join(studioRoot, 'src', 'server', 'projects', 'leak.ts');
    const dbFile = join(studioRoot, 'src', 'server', 'db', 'wrap-studio-db.ts');
    mkdirSync(join(studioRoot, 'src', 'server', 'projects'), { recursive: true });
    mkdirSync(join(studioRoot, 'src', 'server', 'db'), { recursive: true });
    assert.ok(
      checkStudioPrivilegedDbImport(`../db/${basename}.ts`, outsideFile, studioRoot),
      `${basename}.ts must be refused from src/server/projects`,
    );
    assert.equal(
      checkStudioPrivilegedDbImport(`./${basename}.ts`, dbFile, studioRoot),
      null,
      `${basename}.ts stays importable from db`,
    );
  });
}

test('studio policy blocks privileged db module imports outside db and test', () => {
  const studioRoot = mkdtempSync(join(tmpdir(), 'cms-studio-privileged-'));
  mkdirSync(join(studioRoot, 'src', 'server', 'auth'), { recursive: true });
  mkdirSync(join(studioRoot, 'src', 'server', 'db'), { recursive: true });
  mkdirSync(join(studioRoot, 'test'), { recursive: true });
  const authFile = join(studioRoot, 'src', 'server', 'auth', 'leak.ts');
  const dbFile = join(studioRoot, 'src', 'server', 'db', 'ok.ts');
  const testFile = join(studioRoot, 'test', 'ok.ts');
  writeFileSync(
    authFile,
    "import { getAuditIpRetentionDb } from '../db/capability-handles.ts';\nexport { getAuditIpRetentionDb };",
  );
  writeFileSync(
    dbFile,
    "import { readPrismaClientInStudioDbModule } from './wrap-studio-db.ts';\nexport { readPrismaClientInStudioDbModule };",
  );
  writeFileSync(
    testFile,
    "import { getAuditIntegrationCleanupDb } from '../src/server/db/testing/integration-handles.ts';\nexport { getAuditIntegrationCleanupDb };",
  );
  assert.ok(checkStudioPrivilegedDbImport('../db/capability-handles.ts', authFile, studioRoot));
  assert.equal(
    checkStudioPrivilegedDbImport('./wrap-studio-db.ts', dbFile, studioRoot),
    null,
  );
  assert.equal(
    checkStudioPrivilegedDbImport('../src/server/db/testing/integration-handles.ts', testFile, studioRoot),
    null,
  );
  writeFileSync(
    authFile,
    "import { x } from '../../../test/studio-db-test-handles.ts';\nexport { x };",
  );
  assert.ok(
    checkStudioPrivilegedDbImport('../../../test/studio-db-test-handles.ts', authFile, studioRoot),
  );
});

test('studio policy blocks Prisma generated client outside server/db', () => {
  const studioRoot = mkdtempSync(join(tmpdir(), 'cms-studio-prisma-'));
  mkdirSync(join(studioRoot, 'src', 'server', 'auth'), { recursive: true });
  mkdirSync(join(studioRoot, 'src', 'server', 'db'), { recursive: true });
  writeFileSync(
    join(studioRoot, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-studio',
      dependencies: {
        '@parker2808/cms-core': 'workspace:*',
        next: '16.5.1',
        react: '19.1.7',
        'react-dom': '19.1.7',
      },
    }),
  );
  const authFile = join(studioRoot, 'src', 'server', 'auth', 'leak.ts');
  const dbFile = join(studioRoot, 'src', 'server', 'db', 'factory.ts');
  writeFileSync(
    authFile,
    "import { PrismaClient } from '../../generated/prisma/client.ts';\nexport { PrismaClient };",
  );
  writeFileSync(
    dbFile,
    "import { PrismaClient } from '../../generated/prisma/client.ts';\nexport { PrismaClient };",
  );
  assert.ok(
    checkStudioPrismaGeneratedImport('../../generated/prisma/client.ts', authFile, studioRoot),
  );
  assert.equal(
    checkStudioPrismaGeneratedImport('../../generated/prisma/client.ts', dbFile, studioRoot),
    null,
  );
});

test('studio allows bare eslint import only under test/', () => {
  const studioRoot = '/tmp/studio-eslint-tripwire';
  const testFile = join(studioRoot, 'test', 'x.ts');
  const scan = (source, file) => scanSource(source, file, studioRoot, checkStudioSpecifier);
  for (const source of [
    "import { ESLint } from 'eslint';",
    "import type { Linter } from 'eslint';",
    "const dyn = import('eslint');",
  ]) {
    assert.deepEqual(scan(source, testFile), [], source);
  }
  const fixtureFile = join(studioRoot, 'test', 'fixtures', 'eslint-ok.ts');
  assert.deepEqual(scan("import { ESLint } from 'eslint';", fixtureFile), []);
  const negatives = [
    [join(studioRoot, 'src', 'x.ts'), "import { ESLint } from 'eslint';"],
    [join(studioRoot, 'app', 'x.ts'), "import { ESLint } from 'eslint';"],
    [join(studioRoot, 'src', 'server', 'auth', 'x.ts'), "import { ESLint } from 'eslint';"],
    [join(studioRoot, 'src', 'test', 'x.ts'), "import { ESLint } from 'eslint';"],
    [join(studioRoot, 'src', 'server', 'auth', 'test', 'x.ts'), "import { ESLint } from 'eslint';"],
    [join(studioRoot, 'testing', 'x.ts'), "import { ESLint } from 'eslint';"],
    [join(studioRoot, 'test-evil', 'x.ts'), "import { ESLint } from 'eslint';"],
    [`${studioRoot}/test/../src/x.ts`, "import { ESLint } from 'eslint';"],
    [testFile, "import x from 'eslint/config';"],
    [testFile, "import x from 'eslint/use-at-your-own-risk';"],
    [testFile, "import x from 'eslint-plugin-foo';"],
    [testFile, "import x from 'typescript-eslint';"],
    [testFile, "import x from '@eslint/js';"],
    [join(studioRoot, 'src', 'x.ts'), "import type { Linter } from 'eslint';"],
    [join(studioRoot, 'src', 'x.ts'), "export * from 'eslint';"],
    [join(studioRoot, 'src', 'x.ts'), "const dyn = import('eslint');"],
    [join(studioRoot, 'src', 'x.ts'), "const req = require('eslint');"],
    [join(studioRoot, 'src', 'x.ts'), "import x = require('eslint');"],
    [join(studioRoot, 'src', 'x.ts'), "type T = typeof import('eslint');"],
  ];
  for (const [file, source] of negatives) {
    assert.equal(scan(source, file).length, 1, `${file} ${source}`);
  }
  const trapRoot = '/tmp/test/studio';
  assert.equal(
    scanSource(
      "import { ESLint } from 'eslint';",
      join(trapRoot, 'src', 'x.ts'),
      trapRoot,
      checkStudioSpecifier,
    ).length,
    1,
  );
});

test('studio policy scans fixtures for forbidden host imports', () => {
  const studioRoot = mkdtempSync(join(tmpdir(), 'cms-studio-fixtures-'));
  const fixturesDir = join(studioRoot, 'test', 'fixtures', 'bad');
  mkdirSync(fixturesDir, { recursive: true });
  writeFileSync(
    join(studioRoot, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-studio',
      dependencies: {
        '@parker2808/cms-core': 'workspace:*',
        next: '16.5.1',
        react: '19.1.7',
        'react-dom': '19.1.7',
      },
    }),
  );
  mkdirSync(join(studioRoot, 'src'), { recursive: true });
  writeFileSync(join(studioRoot, 'src', 'entry.ts'), 'export {};');
  writeFileSync(join(fixturesDir, 'host-leak.ts'), "import x from 'lil-p/api';\nexport { x };");
  const failures = checkDependencies(studioRoot, 'studio');
  assert.ok(
    failures.some((line) => line.includes('host-leak.ts') && line.includes('lil-p')),
    failures.join('\n'),
  );
});

test('builder policy scans fixtures trees for forbidden host imports', () => {
  const builderRoot = mkdtempSync(join(tmpdir(), 'cms-builder-fixtures-'));
  const fixturesDir = join(builderRoot, 'test', 'fixtures', 'bad');
  mkdirSync(fixturesDir, { recursive: true });
  writeFileSync(
    join(builderRoot, 'package.json'),
    JSON.stringify({
      name: '@parker2808/cms-builder',
      dependencies: { '@parker2808/cms-core': 'workspace:*' },
    }),
  );
  mkdirSync(join(builderRoot, 'src'), { recursive: true });
  writeFileSync(join(builderRoot, 'src', 'entry.ts'), 'export {};');
  writeFileSync(join(fixturesDir, 'host-leak.ts'), "import x from '@portfolio/ui';\nexport { x };");
  const failures = checkDependencies(builderRoot, 'builder');
  assert.ok(
    failures.some((line) => line.includes('host-leak.ts') && line.includes('@portfolio/ui')),
    failures.join('\n'),
  );
});
