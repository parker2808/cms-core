import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packageDirectory = dirname(dirname(fileURLToPath(import.meta.url)));
const testFilePath = fileURLToPath(import.meta.url);

const EXPECTED_PACKED_FILES = [
  'package/LICENSE',
  'package/package.json',
  'package/README.md',
  'package/dist/core.js',
  'package/dist/core.cjs',
  'package/dist/core.d.ts',
  'package/dist/core.d.cts',
  'package/dist/react.js',
  'package/dist/react.cjs',
  'package/dist/react.d.ts',
  'package/dist/react.d.cts',
  'package/dist/react/styles.css',
];

const REACT_ESM_CORE_IMPORT =
  /(?:^|[;\n])\s*import\s+(?:[\w*{}\s,]+\s+from\s+)?["']@parker2808\/cms-builder\/core["']/m;
const REACT_CJS_CORE_REQUIRE =
  /(?:^|[;\n])\s*(?:const|var|let)\s+[\w$]+\s*=\s*require\s*\(\s*["']@parker2808\/cms-builder\/core["']\s*\)/m;

const VERIFY_SCRIPT = [
  "import assert from 'node:assert/strict';",
  "import { readFileSync } from 'node:fs';",
  "import { createRequire } from 'node:module';",
  "import { join } from 'node:path';",
  "import { fileURLToPath } from 'node:url';",
  '',
  "const builderRoot = join('node_modules', '@parker2808', 'cms-builder');",
  "const builderManifest = JSON.parse(readFileSync(join(builderRoot, 'package.json'), 'utf8'));",
  "assert.ok(builderManifest.exports['./react/styles.css'], 'exports map must expose ./react/styles.css');",
  '',
  "const cssHref = import.meta.resolve('@parker2808/cms-builder/react/styles.css');",
  'const cssPath = fileURLToPath(cssHref);',
  "assert.ok(readFileSync(cssPath, 'utf8').includes('.cms-builder-'));",
  '',
  'const require = createRequire(import.meta.url);',
  "const cssRequire = require.resolve('@parker2808/cms-builder/react/styles.css');",
  'assert.equal(cssPath, cssRequire);',
  '',
  "const reactEsm = readFileSync(join(builderRoot, 'dist', 'react.js'), 'utf8');",
  "const reactCjs = readFileSync(join(builderRoot, 'dist', 'react.cjs'), 'utf8');",
  "const coreEsm = readFileSync(join(builderRoot, 'dist', 'core.js'), 'utf8');",
  '',
  `assert.match(reactEsm, ${REACT_ESM_CORE_IMPORT.toString()});`,
  `assert.match(reactCjs, ${REACT_CJS_CORE_REQUIRE.toString()});`,
  "assert.ok(!/function\\s+reduceBuilderCommand\\b/.test(reactEsm), 'react ESM must not inline core');",
  "assert.ok(coreEsm.includes('reduceBuilderCommand'));",
  '',
  'const coreEsmNs = await import("@parker2808/cms-builder/core");',
  'const coreCjsNs = require("@parker2808/cms-builder/core");',
  'assert.notStrictEqual(',
  '  coreEsmNs.reduceBuilderCommand,',
  '  coreCjsNs.reduceBuilderCommand,',
  '  "dual package: ESM and CJS core must not share one reduceBuilderCommand identity",',
  ');',
  'assert.strictEqual(typeof coreEsmNs.reduceBuilderCommand, "function");',
  'assert.strictEqual(typeof coreCjsNs.reduceBuilderCommand, "function");',
  '',
  "await import('@parker2808/cms-builder/react');",
].join('\n');

function workspaceSearchRoots(repoRoot) {
  return [
    repoRoot,
    join(repoRoot, 'node_modules'),
    join(repoRoot, 'node_modules', '.pnpm', 'node_modules'),
    join(packageDirectory, 'node_modules'),
    join(packageDirectory, 'node_modules', '.pnpm', 'node_modules'),
  ];
}

function resolveWorkspacePackageJson(packageName, repoRoot) {
  for (const root of workspaceSearchRoots(repoRoot)) {
    const segments = packageName.split('/');
    const candidate =
      segments.length === 2
        ? join(root, segments[0], segments[1], 'package.json')
        : join(root, segments[0], 'package.json');
    if (existsSync(candidate)) {
      return readFileSync(candidate, 'utf8');
    }
  }
  const workspaceRequire = createRequire(join(repoRoot, 'package.json'));
  return readFileSync(workspaceRequire.resolve(`${packageName}/package.json`), 'utf8');
}

function resolveWorkspacePackageDir(packageName, repoRoot) {
  for (const root of workspaceSearchRoots(repoRoot)) {
    const segments = packageName.split('/');
    const candidate =
      segments.length === 2
        ? join(root, segments[0], segments[1], 'package.json')
        : join(root, segments[0], 'package.json');
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
      if (parsed.name === packageName) {
        return dirname(candidate);
      }
    }
  }
  const workspaceRequire = createRequire(join(repoRoot, 'package.json'));
  return dirname(workspaceRequire.resolve(`${packageName}/package.json`));
}

function collectWorkspaceDependencyClosure(repoRoot, seedNames) {
  const queue = [...seedNames];
  const seen = new Set();
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name)) {
      continue;
    }
    seen.add(name);
    let manifest;
    try {
      manifest = JSON.parse(resolveWorkspacePackageJson(name, repoRoot));
    } catch {
      continue;
    }
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      queue.push(dependency);
    }
  }
  return [...seen].sort();
}

function symlinkWorkspacePackage(consumerNodeModules, packageName, repoRoot) {
  const targetDir = resolveWorkspacePackageDir(packageName, repoRoot);
  const linkPath = join(consumerNodeModules, ...packageName.split('/'));
  mkdirSync(dirname(linkPath), { recursive: true });
  if (!existsSync(linkPath)) {
    symlinkSync(targetDir, linkPath);
  }
}

function extractPackedTarball(tarballPath, destinationDirectory) {
  const stagingDirectory = mkdtempSync(join(dirname(destinationDirectory), 'tar-'));
  try {
    execFileSync('tar', ['-xzf', tarballPath, '-C', stagingDirectory], { stdio: 'pipe' });
    cpSync(join(stagingDirectory, 'package'), destinationDirectory, { recursive: true });
  } finally {
    rmSync(stagingDirectory, { recursive: true, force: true });
  }
}

function assembleHermeticConsumer({ scratchDirectory, builderTarball, coreTarball, repoRoot }) {
  const consumerDirectory = join(scratchDirectory, 'consumer');
  const consumerNodeModules = join(consumerDirectory, 'node_modules');
  mkdirSync(join(consumerNodeModules, '@parker2808'), { recursive: true });
  extractPackedTarball(
    join(scratchDirectory, builderTarball),
    join(consumerNodeModules, '@parker2808', 'cms-builder'),
  );
  extractPackedTarball(
    join(scratchDirectory, coreTarball),
    join(consumerNodeModules, '@parker2808', 'cms-core'),
  );
  writeFileSync(
    join(consumerDirectory, 'package.json'),
    JSON.stringify({
      name: 'cms-builder-packed-consumer',
      private: true,
      type: 'module',
    }),
  );

  const coreRuntimeDependencies = Object.keys(
    JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).dependencies ?? {},
  );
  const dependencyNames = collectWorkspaceDependencyClosure(repoRoot, [
    'react',
    'react-dom',
    'zod',
    ...coreRuntimeDependencies,
  ]);
  for (const name of dependencyNames) {
    symlinkWorkspacePackage(consumerNodeModules, name, repoRoot);
  }

  writeFileSync(join(consumerDirectory, 'verify.mjs'), VERIFY_SCRIPT);
  return consumerDirectory;
}

function createIsolatedToolEnv(homeDirectory) {
  mkdirSync(homeDirectory, { recursive: true });
  const userconfig = join(homeDirectory, '.npmrc');
  writeFileSync(userconfig, '');
  mkdirSync(join(homeDirectory, '.config'), { recursive: true });
  mkdirSync(join(homeDirectory, '.cache'), { recursive: true });
  return {
    PATH: process.env.PATH ?? '',
    HOME: homeDirectory,
    USERPROFILE: homeDirectory,
    npm_config_userconfig: userconfig,
    XDG_CONFIG_HOME: join(homeDirectory, '.config'),
    XDG_CACHE_HOME: join(homeDirectory, '.cache'),
    PNPM_HOME: join(homeDirectory, '.pnpm-home'),
    COREPACK_ENABLE: '0',
  };
}

function createPoisonedVerifyEnv(homeDirectory) {
  const poisonedNpmrc = join(homeDirectory, '.npmrc');
  writeFileSync(poisonedNpmrc, 'registry=http://127.0.0.1:9\n');
  return {
    ...createIsolatedToolEnv(homeDirectory),
    npm_config_userconfig: poisonedNpmrc,
    npm_config_registry: 'http://127.0.0.1:9',
    npm_config_offline: 'true',
    CMS_BUILDER_PACKED_FORBID_NPM: '1',
  };
}

function runPnpmPack(cwd, packDestination, { homeDirectory, extraEnv = {} } = {}) {
  const home = homeDirectory ?? mkdtempSync(join(tmpdir(), 'cms-builder-pack-home-'));
  const env = { ...createIsolatedToolEnv(home), ...extraEnv };
  try {
    execFileSync('pnpm', ['pack', '--pack-destination', packDestination], {
      cwd,
      stdio: 'pipe',
      env,
    });
  } finally {
    if (!homeDirectory) {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

function runConsumerVerify(consumerDirectory, { homeDirectory, extraEnv = {} } = {}) {
  const emptyHome = homeDirectory ?? mkdtempSync(join(tmpdir(), 'cms-builder-home-'));
  const env = { ...createPoisonedVerifyEnv(emptyHome), ...extraEnv };
  try {
    execFileSync(process.execPath, ['verify.mjs'], {
      cwd: consumerDirectory,
      stdio: 'pipe',
      env,
    });
  } finally {
    if (!homeDirectory) {
      rmSync(emptyHome, { recursive: true, force: true });
    }
  }
}

test('packed builder tarball matches the dist allowlist', { timeout: 60_000 }, () => {
  const scratchDirectory = mkdtempSync(join(tmpdir(), 'cms-builder-packed-'));
  try {
    execFileSync('pnpm', ['pack', '--pack-destination', scratchDirectory], {
      cwd: packageDirectory,
      stdio: 'pipe',
    });
    const tarballs = readdirSync(scratchDirectory).filter((name) => name.endsWith('.tgz'));
    assert.equal(tarballs.length, 1);
    const packedFiles = execFileSync('tar', ['-tzf', join(scratchDirectory, tarballs[0])], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .sort();
    assert.deepEqual(packedFiles, [...EXPECTED_PACKED_FILES].sort());
    assert.ok(
      packedFiles.every(
        (path) =>
          !path.includes('/src/') &&
          !path.includes('/test/') &&
          !path.includes('/scripts/') &&
          !path.includes('/packages/') &&
          !path.includes('/apps/') &&
          !path.endsWith('.map'),
      ),
      'P1-R30: packed tarball must not include src, test, scripts, maps, packages, or apps',
    );
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
});

function findInstallSpawnViolation(source) {
  for (const match of source.matchAll(
    /(?:execFileSync|execSync|exec|spawnSync|spawn)\s*\([^)]{0,240}\)/g,
  )) {
    const snippet = match[0];
    if (!/(?:^|[^a-z])(?:npm|npx|pnpm|yarn)(?:[^a-z]|$)/.test(snippet)) {
      continue;
    }
    if (/\b(?:install|add|ci)\b/i.test(snippet)) {
      return snippet;
    }
    if (/\[[^\]]*['"]i['"]/.test(snippet)) {
      return snippet;
    }
    if (/['"][^'"]*(?:npm|pnpm|yarn)\s+i\b/.test(snippet)) {
      return snippet;
    }
    if (/['"][^'"]*(?:npx|npm)\s+install\b/i.test(snippet)) {
      return snippet;
    }
  }
  return null;
}

test('packed consumer resolves exports hermetically without npm install (mutation: drop styles export fails)', {
  timeout: 120_000,
}, () => {
  const repoRoot = dirname(dirname(packageDirectory));
  const scratchDirectory = mkdtempSync(join(tmpdir(), 'cms-builder-consumer-'));
  try {
    const packHome = mkdtempSync(join(scratchDirectory, 'pack-home'));
    runPnpmPack(packageDirectory, scratchDirectory, { homeDirectory: packHome });
    runPnpmPack(repoRoot, scratchDirectory, { homeDirectory: packHome });
    const builderTarball = readdirSync(scratchDirectory).find((name) => name.includes('cms-builder'));
    const coreTarball = readdirSync(scratchDirectory).find(
      (name) => name.includes('cms-core') && !name.includes('builder'),
    );
    assert.ok(builderTarball);
    assert.ok(coreTarball);

    const consumerDirectory = assembleHermeticConsumer({
      scratchDirectory,
      builderTarball,
      coreTarball,
      repoRoot,
    });
    runConsumerVerify(consumerDirectory);
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
});

test('packed consumer verify ignores poisoned HOME npm config and unreachable registry', {
  timeout: 120_000,
}, () => {
  const repoRoot = dirname(dirname(packageDirectory));
  const scratchDirectory = mkdtempSync(join(tmpdir(), 'cms-builder-consumer-home-'));
  const poisonedHome = join(scratchDirectory, 'poisoned-home');
  mkdirSync(poisonedHome);
  try {
    const packHome = join(scratchDirectory, 'pack-home');
    runPnpmPack(packageDirectory, scratchDirectory, { homeDirectory: packHome });
    runPnpmPack(repoRoot, scratchDirectory, { homeDirectory: packHome });
    const builderTarball = readdirSync(scratchDirectory).find((name) => name.includes('cms-builder'));
    const coreTarball = readdirSync(scratchDirectory).find(
      (name) => name.includes('cms-core') && !name.includes('builder'),
    );
    const consumerDirectory = assembleHermeticConsumer({
      scratchDirectory,
      builderTarball,
      coreTarball,
      repoRoot,
    });
    runConsumerVerify(consumerDirectory, { homeDirectory: poisonedHome });
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
});

test('install-spawn guard catches npm, npx, pnpm, and yarn install variants (fixtures)', () => {
  const fixtures = [
    "execFileSync('npm', ['install'], { cwd: dir });",
    'execSync("npx install pkg");',
    "exec('pnpm install', () => {});",
    "spawnSync('yarn', ['add', 'pkg']);",
    "spawn('pnpm', ['ci'], { stdio: 'inherit' });",
    'execFileSync("npm", [ "i", "left-pad" ]);',
  ];
  for (const snippet of fixtures) {
    assert.ok(findInstallSpawnViolation(snippet), `expected violation in: ${snippet}`);
  }
  assert.equal(findInstallSpawnViolation("execFileSync('tar', ['-xzf', path]);"), null);
});

test('packed consumer test never spawns package-manager install (mutation: reintroducing install fails)', () => {
  const source = readFileSync(testFilePath, 'utf8');
  const fixtureBlock = source.indexOf("test('install-spawn guard catches");
  const scanTarget = fixtureBlock === -1 ? source : source.slice(0, fixtureBlock);
  assert.equal(findInstallSpawnViolation(scanTarget), null);
  assert.doesNotMatch(source, /process\.env\.CMS_BUILDER_PACKED_CONSUMER_ALLOW_NETWORK/);
});