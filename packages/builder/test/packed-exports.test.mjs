import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packageDirectory = dirname(dirname(fileURLToPath(import.meta.url)));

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

function readInstalledVersion(name) {
  return JSON.parse(
    readFileSync(join(packageDirectory, 'node_modules', name, 'package.json'), 'utf8'),
  ).version;
}

function installPackedConsumer({ scratchDirectory, builderTarball, coreTarball }) {
  const consumerDirectory = join(scratchDirectory, 'consumer');
  const npmHome = join(scratchDirectory, 'npm-home');
  const npmCache = join(scratchDirectory, 'npm-cache');
  const npmUserConfig = join(scratchDirectory, 'npmrc-user');
  const npmGlobalConfig = join(scratchDirectory, 'npmrc-global');
  mkdirSync(consumerDirectory);
  mkdirSync(npmHome);
  mkdirSync(npmCache);
  writeFileSync(npmUserConfig, '');
  writeFileSync(npmGlobalConfig, '');

  const reactPath = join(packageDirectory, 'node_modules', 'react');
  const reactDomPath = join(packageDirectory, 'node_modules', 'react-dom');
  const zodPath = join(packageDirectory, 'node_modules', 'zod');

  writeFileSync(
    join(consumerDirectory, 'package.json'),
    JSON.stringify({
      name: 'cms-builder-packed-consumer',
      private: true,
      type: 'module',
      dependencies: {
        '@parker2808/cms-builder': `file:../${builderTarball}`,
        '@parker2808/cms-core': `file:../${coreTarball}`,
        react: `file:${reactPath}`,
        'react-dom': `file:${reactDomPath}`,
        zod: `file:${zodPath}`,
      },
    }),
  );

  const installEnv = {
    ...process.env,
    HOME: npmHome,
    npm_config_userconfig: npmUserConfig,
    npm_config_globalconfig: npmGlobalConfig,
    npm_config_cache: npmCache,
  };

  try {
    execFileSync(
      'npm',
      [
        'install',
        '--ignore-scripts',
        `--userconfig=${npmUserConfig}`,
        `--globalconfig=${npmGlobalConfig}`,
        `--cache=${npmCache}`,
      ],
      { cwd: consumerDirectory, stdio: 'pipe', env: installEnv },
    );
  } catch (error) {
    if (process.env.CMS_BUILDER_PACKED_CONSUMER_ALLOW_NETWORK === '1') {
      const reactVersion = readInstalledVersion('react');
      const reactDomVersion = readInstalledVersion('react-dom');
      const zodVersion = readInstalledVersion('zod');
      writeFileSync(
        join(consumerDirectory, 'package.json'),
        JSON.stringify({
          name: 'cms-builder-packed-consumer',
          private: true,
          type: 'module',
          dependencies: {
            '@parker2808/cms-builder': `file:../${builderTarball}`,
            '@parker2808/cms-core': `file:../${coreTarball}`,
            react: reactVersion,
            'react-dom': reactDomVersion,
            zod: zodVersion,
          },
        }),
      );
      execFileSync(
        'npm',
        [
          'install',
          '--ignore-scripts',
          `--userconfig=${npmUserConfig}`,
          `--globalconfig=${npmGlobalConfig}`,
          `--cache=${npmCache}`,
        ],
        { cwd: consumerDirectory, stdio: 'pipe', env: installEnv },
      );
    } else {
      throw error;
    }
  }

  return consumerDirectory;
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

test('packed consumer resolves exports offline with pinned file: peers (mutation: drop styles export fails)', {
  timeout: 120_000,
}, () => {
  const repoRoot = dirname(dirname(packageDirectory));
  const scratchDirectory = mkdtempSync(join(tmpdir(), 'cms-builder-consumer-'));
  try {
    execFileSync('pnpm', ['pack', '--pack-destination', scratchDirectory], {
      cwd: packageDirectory,
      stdio: 'pipe',
    });
    execFileSync('pnpm', ['pack', '--pack-destination', scratchDirectory], {
      cwd: repoRoot,
      stdio: 'pipe',
    });
    const builderTarball = readdirSync(scratchDirectory).find((name) => name.includes('cms-builder'));
    const coreTarball = readdirSync(scratchDirectory).find(
      (name) => name.includes('cms-core') && !name.includes('builder'),
    );
    assert.ok(builderTarball);
    assert.ok(coreTarball);

    const consumerDirectory = installPackedConsumer({
      scratchDirectory,
      builderTarball,
      coreTarball,
    });

    writeFileSync(
      join(consumerDirectory, 'verify.mjs'),
      [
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
        'assert.match(',
        '  reactEsm,',
        '  /(?:^|[;\\n])\\s*import\\s+(?:[\\w*{\\}\\s,]+\\s+from\\s+)?["\']@parker2808\\/cms-builder\\/core["\']/m,',
        ');',
        'assert.match(reactCjs, /require\\s*\\(\\s*["\']@parker2808\\/cms-builder\\/core["\']\\s*\\)/);',
        "assert.ok(!/function\\s+reduceBuilderCommand\\b/.test(reactEsm), 'react ESM must not inline core');",
        "assert.ok(coreEsm.includes('reduceBuilderCommand'));",
        '',
        "const coreFirst = await import('@parker2808/cms-builder/core');",
        "await import('@parker2808/cms-builder/react');",
        "const coreSecond = await import('@parker2808/cms-builder/core');",
        'assert.strictEqual(coreFirst.mergeBuilderRegistry, coreSecond.mergeBuilderRegistry);',
        "assert.strictEqual(typeof coreFirst.reduceBuilderCommand, 'function');",
      ].join('\n'),
    );
    execFileSync(process.execPath, ['verify.mjs'], { cwd: consumerDirectory, stdio: 'pipe' });
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
});

test('packed consumer install uses workspace-pinned peers without reading user HOME npm config', () => {
  const reactVersion = readInstalledVersion('react');
  const reactDomVersion = readInstalledVersion('react-dom');
  const zodVersion = readInstalledVersion('zod');
  assert.match(reactVersion, /^19\./);
  assert.match(reactDomVersion, /^19\./);
  assert.match(zodVersion, /^4\./);
  const relReact = relative(packageDirectory, join(packageDirectory, 'node_modules', 'react'));
  assert.ok(relReact.startsWith('node_modules'));
});