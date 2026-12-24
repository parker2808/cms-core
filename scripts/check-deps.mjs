#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const HOST_PREFIX_FAILURE = (specifier, file) =>
  `${file}: host or external-package import ${specifier}`;
const ESCAPE_FAILURE = (specifier, file) =>
  `${file}: import escapes the package (${specifier})`;

function isHostOrMonorepoSpecifier(specifier) {
  return (
    specifier === 'lil.p' ||
    specifier.startsWith('lil.p/') ||
    specifier === 'lil-p' ||
    specifier.startsWith('lil-p/') ||
    specifier.startsWith('@portfolio/') ||
    specifier.startsWith('@/') ||
    specifier.startsWith('apps/') ||
    specifier.startsWith('packages/') ||
    specifier.startsWith('file:')
  );
}

function relativeEscape(specifier, file, packageRoot) {
  if (!specifier.startsWith('.')) return null;
  const destination = relative(packageRoot, resolve(dirname(file), specifier));
  if (destination === '..' || destination.startsWith(`..${sep}`) || isAbsolute(destination)) {
    return ESCAPE_FAILURE(specifier, file);
  }
  return null;
}

export function checkCmsCoreSpecifier(specifier, file, packageRoot) {
  if (isHostOrMonorepoSpecifier(specifier)) {
    return HOST_PREFIX_FAILURE(specifier, file);
  }
  if (
    specifier.startsWith('@parker2808/') &&
    !specifier.startsWith('@parker2808/cms-core/')
  ) {
    return HOST_PREFIX_FAILURE(specifier, file);
  }
  return relativeEscape(specifier, file, packageRoot);
}

const BUILDER_BARE_IMPORTS = new Set(['react', 'react-dom', 'zod']);

const BUILDER_TEST_IMPORT_PREFIXES = ['@testing-library/'];
const BUILDER_TEST_BARE_IMPORTS = new Set(['vitest', 'jsdom']);

function isBuilderTestSourceFile(file, packageRoot) {
  const relativePath = relative(packageRoot, file);
  if (/\.test\.[cm]?[jt]sx?$/.test(relativePath)) return true;
  if (relativePath === join('test', 'setup-vitest.ts')) return true;
  const reactTestDir = `src${sep}react${sep}test${sep}`;
  return relativePath.startsWith(reactTestDir) || relativePath.includes(`${sep}${reactTestDir}`);
}

function isBuilderCoreSourceFile(file, packageRoot) {
  const relativePath = relative(packageRoot, file);
  return relativePath === `src${sep}core` || relativePath.startsWith(`src${sep}core${sep}`);
}

export function checkBuilderSpecifier(specifier, file, packageRoot) {
  if (specifier.startsWith('node:')) return null;
  if (specifier === 'next-intl' || specifier.startsWith('next-intl/')) {
    return HOST_PREFIX_FAILURE(specifier, file);
  }
  if (isHostOrMonorepoSpecifier(specifier)) {
    return HOST_PREFIX_FAILURE(specifier, file);
  }
  if (specifier.startsWith('@parker2808/')) {
    if (specifier === '@parker2808/cms-builder/core') {
      if (isBuilderCoreSourceFile(file, packageRoot)) {
        return `${file}: core must not import @parker2808/cms-builder/core`;
      }
      return null;
    }
    if (!specifier.startsWith('@parker2808/cms-core/')) {
      return HOST_PREFIX_FAILURE(specifier, file);
    }
    return null;
  }
  if (!specifier.startsWith('.')) {
    const bare = specifier.split('/')[0];
    if (isBuilderCoreSourceFile(file, packageRoot) && (bare === 'react' || bare === 'react-dom')) {
      return `${file}: core must not import ${specifier}`;
    }
    if (isBuilderTestSourceFile(file, packageRoot)) {
      if (
        BUILDER_BARE_IMPORTS.has(bare) ||
        BUILDER_TEST_BARE_IMPORTS.has(bare) ||
        BUILDER_TEST_IMPORT_PREFIXES.some((prefix) => specifier.startsWith(prefix))
      ) {
        return null;
      }
    }
    if (!BUILDER_BARE_IMPORTS.has(bare)) {
      return HOST_PREFIX_FAILURE(specifier, file);
    }
    return null;
  }
  return relativeEscape(specifier, file, packageRoot);
}

const STUDIO_BARE_IMPORTS = new Set(['next', 'react', 'react-dom', 'mariadb', 'zod']);
const STUDIO_TEST_ONLY_BARE_IMPORTS = new Set(['eslint']);
const STUDIO_PACKAGE_IMPORT_PREFIXES = ['@prisma/'];
const STUDIO_E2E_ONLY_PACKAGES = ['@playwright/test', '@axe-core/playwright'];

function isStudioTestFile(file, packageRoot) {
  const relativePath = relative(packageRoot, file).split(sep).join('/');
  return relativePath.startsWith('test/');
}

function isStudioE2eFile(file, packageRoot) {
  const relativePath = relative(packageRoot, file).split(sep).join('/');
  return relativePath.startsWith('e2e/');
}

function isStudioE2eOnlyImport(specifier) {
  return STUDIO_E2E_ONLY_PACKAGES.some(
    (name) => specifier === name || specifier.startsWith(`${name}/`),
  );
}

function isStudioAuthLibraryImport(specifier) {
  return (
    specifier === 'next-auth' ||
    specifier.startsWith('next-auth/') ||
    specifier.startsWith('@auth/')
  );
}

function isStudioAuthAllowedFile(relativePath) {
  const authDir = join('src', 'server', 'auth');
  return relativePath === authDir || relativePath.startsWith(authDir + sep);
}

const STUDIO_DB_DIR = join('src', 'server', 'db');

function isStudioDbFactoryFile(relativePath) {
  return relativePath === STUDIO_DB_DIR || relativePath.startsWith(`${STUDIO_DB_DIR}${sep}`);
}

const STUDIO_DB_PRIVILEGED_BASENAMES = new Set([
  'capability-handles.ts',
  'wrap-studio-db.ts',
  'studio-db-internal.ts',
  'remove-member-rows.ts',
  'move-latest-rows.ts',
  'release-lock.ts',
  'publish-lock.ts',
]);

function resolveStudioRelativeImport(specifier, file, packageRoot) {
  const withoutExt = specifier.replace(/\.(ts|tsx|js|mjs)$/, '');
  const resolved = resolve(dirname(file), withoutExt);
  let relativePath = relative(packageRoot, resolved);
  if (!relativePath.endsWith('.ts') && !relativePath.endsWith('.tsx')) {
    relativePath = `${relativePath}.ts`;
  }
  return relativePath.split(sep).join('/');
}

function isStudioPrivilegedDbRelativePath(relativePath) {
  const normalized = relativePath.split(sep).join('/');
  if (!normalized.startsWith('src/server/db/')) return false;
  const tail = normalized.slice('src/server/db/'.length);
  if (STUDIO_DB_PRIVILEGED_BASENAMES.has(tail)) return true;
  if (tail.startsWith('testing/')) return true;
  return false;
}

export function checkStudioPrivilegedDbImport(specifier, file, packageRoot) {
  if (!specifier.startsWith('.')) return null;
  const fileRelative = relative(packageRoot, file).split(sep).join('/');
  const allowedImporter =
    fileRelative.startsWith('src/server/db/') || fileRelative.startsWith('test/');
  if (allowedImporter) return null;
  const dest = resolveStudioRelativeImport(specifier, file, packageRoot);
  if (isStudioPrivilegedDbRelativePath(dest)) {
    return `${file}: privileged Studio db modules may only be imported from src/server/db and test`;
  }
  const destPosix = dest.split(sep).join('/');
  if (destPosix === 'test' || destPosix.startsWith('test/') || destPosix.startsWith('src/test/')) {
    return `${file}: production source must not import from test`;
  }
  return null;
}

export function checkStudioPrismaGeneratedImport(specifier, file, packageRoot) {
  if (specifier.startsWith('node:')) return null;
  const relativePath = relative(packageRoot, file);
  if (isStudioDbFactoryFile(relativePath)) return null;
  if (
    specifier.includes('generated/prisma') ||
    specifier === '@prisma/client' ||
    specifier.startsWith('@prisma/client/')
  ) {
    return `${file}: Prisma generated client imports are only allowed under apps/studio/src/server/db`;
  }
  return null;
}

export function checkStudioSpecifier(specifier, file, packageRoot) {
  const privilegedFailure = checkStudioPrivilegedDbImport(specifier, file, packageRoot);
  if (privilegedFailure) return privilegedFailure;
  const prismaFailure = checkStudioPrismaGeneratedImport(specifier, file, packageRoot);
  if (prismaFailure) return prismaFailure;
  if (specifier.startsWith('node:')) return null;
  const relativePath = relative(packageRoot, file);
  if (isStudioAuthLibraryImport(specifier)) {
    if (!isStudioAuthAllowedFile(relativePath)) {
      return `${file}: Auth.js imports are only allowed under apps/studio/src/server/auth`;
    }
    return null;
  }
  if (isHostOrMonorepoSpecifier(specifier)) {
    return HOST_PREFIX_FAILURE(specifier, file);
  }
  if (specifier.startsWith('@parker2808/')) {
    if (specifier === '@parker2808/cms-core' || !specifier.startsWith('@parker2808/cms-core/')) {
      return HOST_PREFIX_FAILURE(specifier, file);
    }
    return null;
  }
  if (!specifier.startsWith('.')) {
    if (STUDIO_TEST_ONLY_BARE_IMPORTS.has(specifier) && isStudioTestFile(file, packageRoot)) {
      return null;
    }
    if (isStudioE2eOnlyImport(specifier) && isStudioE2eFile(file, packageRoot)) {
      return null;
    }
    const bare = specifier.split('/')[0];
    if (STUDIO_BARE_IMPORTS.has(bare)) return null;
    if (STUDIO_PACKAGE_IMPORT_PREFIXES.some((prefix) => specifier.startsWith(prefix))) {
      return null;
    }
    return HOST_PREFIX_FAILURE(specifier, file);
  }
  return relativeEscape(specifier, file, packageRoot);
}

function isStudioGeneratedSource(relativePath) {
  return (
    relativePath === join('src', 'generated') ||
    relativePath.startsWith(join('src', 'generated') + sep)
  );
}

export function scanSource(source, file, packageRoot, checkFn = checkCmsCoreSpecifier) {
  const syntax = /\.[cm]?tsx?$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, syntax);
  const failures = [];
  function visit(node) {
    let argument;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      argument = node.moduleSpecifier;
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      argument = node.moduleReference.expression;
    } else if (ts.isImportTypeNode(node)) {
      argument = node.argument.literal;
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      argument = node.arguments[0];
    }
    if (argument && ts.isStringLiteralLike(argument)) {
      const failure = checkFn(argument.text, file, packageRoot);
      if (failure) failures.push(failure);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return failures;
}

function checkCmsCoreManifest(manifest) {
  const failures = [];
  for (const section of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ]) {
    for (const [name, version] of Object.entries(manifest[section] ?? {})) {
      if (
        name.startsWith('@portfolio/') ||
        (name.startsWith('@parker2808/') && name !== manifest.name) ||
        version.startsWith('workspace:') ||
        version.startsWith('link:') ||
        version.startsWith('file:')
      ) {
        failures.push(`${section}: package-specific dependency ${name}`);
      }
    }
  }
  return failures;
}

function checkBuilderManifest(manifest) {
  const failures = [];
  for (const section of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ]) {
    for (const [name, version] of Object.entries(manifest[section] ?? {})) {
      if (name.startsWith('@portfolio/') || name === 'lil.p' || name.startsWith('lil.p/')) {
        failures.push(`${section}: package-specific dependency ${name}`);
        continue;
      }
      if (name === '@parker2808/cms-core') {
        if (section === 'dependencies' && version === 'workspace:*') continue;
        if (version.startsWith('workspace:') || version.startsWith('link:') || version.startsWith('file:')) {
          failures.push(`${section}: package-specific dependency ${name}`);
        }
        continue;
      }
      if (name.startsWith('@parker2808/')) {
        failures.push(`${section}: package-specific dependency ${name}`);
        continue;
      }
      if (version.startsWith('workspace:') || version.startsWith('link:') || version.startsWith('file:')) {
        failures.push(`${section}: package-specific dependency ${name}`);
      }
    }
  }
  return failures;
}

function checkStudioManifest(manifest) {
  const failures = [];
  for (const section of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ]) {
    for (const [name, version] of Object.entries(manifest[section] ?? {})) {
      if (name === 'lil.p' || name.startsWith('lil.p/') || name === 'lil-p' || name.startsWith('lil-p/')) {
        failures.push(`${section}: package-specific dependency ${name}`);
        continue;
      }
      if (name.startsWith('@portfolio/')) {
        failures.push(`${section}: package-specific dependency ${name}`);
        continue;
      }
      if (name === '@parker2808/cms-core') {
        if (section === 'dependencies' && version === 'workspace:*') continue;
        if (version.startsWith('workspace:') || version.startsWith('link:') || version.startsWith('file:')) {
          failures.push(`${section}: package-specific dependency ${name}`);
        }
        continue;
      }
      if (name.startsWith('@parker2808/')) {
        failures.push(`${section}: package-specific dependency ${name}`);
        continue;
      }
      if (version.startsWith('workspace:') || version.startsWith('link:') || version.startsWith('file:')) {
        failures.push(`${section}: package-specific dependency ${name}`);
      }
    }
  }
  return failures;
}

function scanPackageTree(packageRoot, checkFn) {
  const failures = [];
  const roots = ['src', 'test', 'scripts'];
  const pending = roots
    .map((directory) => join(packageRoot, directory))
    .filter((directory) => existsSync(directory));
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name)) {
        failures.push(
          ...scanSource(readFileSync(file, 'utf8'), file, packageRoot, checkFn),
        );
      }
    }
  }
  return failures;
}

function scanStudioTree(packageRoot, checkFn) {
  const failures = [];
  const roots = ['app', 'src', 'test', 'e2e'];
  const pending = roots
    .map((directory) => join(packageRoot, directory))
    .filter((directory) => existsSync(directory));
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      const relativePath = relative(packageRoot, file);
      if (entry.isDirectory()) {
        if (isStudioGeneratedSource(relativePath)) continue;
        pending.push(file);
        continue;
      }
      if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name)) {
        if (isStudioGeneratedSource(relativePath)) continue;
        failures.push(
          ...scanSource(readFileSync(file, 'utf8'), file, packageRoot, checkFn),
        );
      }
    }
  }
  return failures;
}

export function checkDependencies(packageRoot = root, policy = 'cms-core') {
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  let manifestFailures;
  let checkFn;
  if (policy === 'builder') {
    manifestFailures = checkBuilderManifest(manifest);
    checkFn = checkBuilderSpecifier;
  } else if (policy === 'studio') {
    manifestFailures = checkStudioManifest(manifest);
    checkFn = checkStudioSpecifier;
  } else {
    manifestFailures = checkCmsCoreManifest(manifest);
    checkFn = checkCmsCoreSpecifier;
  }
  const sourceFailures =
    policy === 'studio'
      ? scanStudioTree(packageRoot, checkFn)
      : scanPackageTree(packageRoot, checkFn);
  return [...manifestFailures, ...sourceFailures];
}

export function checkAllDependencyBoundaries(workspaceRoot = root) {
  const targets = [{ dir: workspaceRoot, policy: 'cms-core' }];
  const builderRoot = join(workspaceRoot, 'packages/builder');
  if (existsSync(join(builderRoot, 'package.json'))) {
    targets.push({ dir: builderRoot, policy: 'builder' });
  }
  const studioRoot = join(workspaceRoot, 'apps/studio');
  if (existsSync(join(studioRoot, 'package.json'))) {
    targets.push({ dir: studioRoot, policy: 'studio' });
  }
  const failures = [];
  for (const { dir, policy } of targets) {
    for (const failure of checkDependencies(dir, policy)) {
      failures.push(failure);
    }
  }
  return failures;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const failures = checkAllDependencyBoundaries();
  if (failures.length) {
    console.error(`cms-core dependency boundary failed:\n${failures.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('cms-core dependency boundary passed');
  }
}
