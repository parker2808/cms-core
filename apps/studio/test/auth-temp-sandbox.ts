import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const monorepoRoot = join(fileURLToPath(new URL('../', import.meta.url)), '..', '..');
export const studioRoot = join(monorepoRoot, 'apps/studio');

export type StudioSandbox = {
  studioDir: string;
  authDir: string;
  cleanup: () => void;
};

export function createStudioLintSandbox(): StudioSandbox {
  const base = mkdtempSync(join(tmpdir(), 'cms-studio-sandbox-'));
  const studioDir = join(base, 'apps', 'studio');
  const authDir = join(studioDir, 'src/server/auth');
  mkdirSync(authDir, { recursive: true });
  const eslintSrc = readFileSync(join(studioRoot, 'eslint.config.mjs'), 'utf8');
  writeFileSync(
    join(studioDir, 'eslint.config.mjs'),
    eslintSrc.replace(
      'tsconfigRootDir: import.meta.dirname',
      `tsconfigRootDir: ${JSON.stringify(studioRoot)}`,
    ),
  );
  writeFileSync(
    join(studioDir, 'tsconfig.json'),
    readFileSync(join(studioRoot, 'tsconfig.json'), 'utf8'),
  );
  const nodeModulesLink = join(studioDir, 'node_modules');
  if (!existsSync(nodeModulesLink)) {
    symlinkSync(join(studioRoot, 'node_modules'), nodeModulesLink, 'dir');
  }
  const monorepoModulesLink = join(studioDir, 'monorepo_node_modules');
  if (!existsSync(monorepoModulesLink)) {
    symlinkSync(join(monorepoRoot, 'node_modules'), monorepoModulesLink, 'dir');
  }
  return {
    studioDir,
    authDir,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

export function copyAuthSourcesToSandbox(sandbox: StudioSandbox, relPaths: string[]) {
  for (const rel of relPaths) {
    const src = join(studioRoot, rel);
    const dest = join(sandbox.studioDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest);
  }
}

export function writeSandboxAuthProbe(sandbox: StudioSandbox, name: string, body: string): string {
  const rel = `src/server/auth/${name}`;
  const abs = join(sandbox.studioDir, rel);
  writeFileSync(abs, body);
  return abs;
}

export function copyAuthMutationTree(sandbox: StudioSandbox) {
  const relDirs = [
    'src/server/auth',
    'src/server/audit',
    'src/server/ratelimit',
    'src/server/http',
    'src/server/db',
  ];
  for (const rel of relDirs) {
    const src = join(studioRoot, rel);
    const dest = join(sandbox.studioDir, rel);
    cpSync(src, dest, { recursive: true });
  }
  const structuredLogRel = 'src/server/structured-log.ts';
  const structuredDest = join(sandbox.studioDir, structuredLogRel);
  mkdirSync(dirname(structuredDest), { recursive: true });
  cpSync(join(studioRoot, structuredLogRel), structuredDest);
  // audit-action-meta imports the channel and release rules from project-validation (zod only);
  // api-response imports the pure StudioHandlerError class from service-error.
  for (const projectsRel of [
    'src/server/projects/project-validation.ts',
    'src/server/projects/service-error.ts',
  ]) {
    const projectsDest = join(sandbox.studioDir, projectsRel);
    mkdirSync(dirname(projectsDest), { recursive: true });
    cpSync(join(studioRoot, projectsRel), projectsDest);
  }
  const generatedSrc = join(studioRoot, 'src', 'generated');
  if (existsSync(generatedSrc)) {
    cpSync(generatedSrc, join(sandbox.studioDir, 'src', 'generated'), { recursive: true });
  }
}

function eslintCliBin(): string {
  return join(studioRoot, 'node_modules', 'eslint', 'bin', 'eslint.js');
}

function cliEnv() {
  return {
    ...process.env,
    NODE_PATH: [join(studioRoot, 'node_modules'), join(monorepoRoot, 'node_modules')].join(
      process.platform === 'win32' ? ';' : ':',
    ),
  };
}

export function runSandboxEslintStdin(
  sandbox: StudioSandbox,
  stdinFilename: string,
  source: string,
  extraArgs: string[] = [],
): { status: number; output: string } {
  const config = join(sandbox.studioDir, 'eslint.config.mjs');
  let status = 0;
  let output: string;
  try {
    const stdout = execFileSync(
      process.execPath,
      [
        eslintCliBin(),
        '--config',
        config,
        '--stdin',
        '--stdin-filename',
        stdinFilename,
        ...extraArgs,
      ],
      {
        cwd: sandbox.studioDir,
        input: source,
        stdio: ['pipe', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: cliEnv(),
      },
    );
    output = typeof stdout === 'string' ? stdout : '';
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    status = err.status ?? 1;
    output = `${err.stdout ?? ''}${err.stderr ?? ''}`;
  }
  return { status, output };
}

export type SandboxLinter = {
  lintText: (source: string, relativeFile: string) => Promise<{ status: number; output: string }>;
};

export async function createSandboxLinter(sandbox: StudioSandbox): Promise<SandboxLinter> {
  const { ESLint } = await import('eslint');
  const overrideConfigFile = join(sandbox.studioDir, 'eslint.config.mjs');
  const eslint = new ESLint({
    cwd: sandbox.studioDir,
    overrideConfigFile,
  });

  async function lintText(
    source: string,
    relativeFile: string,
  ): Promise<{ status: number; output: string }> {
    const ignored = await eslint.isPathIgnored(relativeFile);
    if (ignored) {
      throw new Error(`lint vacuity: path is ignored by ESLint: ${relativeFile}`);
    }
    const calculated = await eslint.calculateConfigForFile(relativeFile);
    if (calculated === undefined) {
      throw new Error(`lint vacuity: no ESLint config for ${relativeFile}`);
    }
    const results = await eslint.lintText(source, { filePath: relativeFile });
    if (results.length !== 1) {
      throw new Error(
        `lint vacuity: expected exactly one LintResult, got ${results.length} for ${relativeFile}`,
      );
    }
    const sole = results[0]!;
    if (sole.messages.some((m) => /ignored|no matching configuration/i.test(m.message))) {
      throw new Error(
        `lint vacuity: ESLint reported ignored or unconfigured file for ${relativeFile}`,
      );
    }
    const formatter = await eslint.loadFormatter('stylish');
    const output = await formatter.format(results);
    const status = sole.errorCount > 0 ? 1 : 0;
    return { status, output };
  }

  return { lintText };
}

export function eslintSandboxProbe(
  sandbox: StudioSandbox,
  probeName: string,
  body: string,
): { status: number; output: string } {
  return runSandboxEslintStdin(sandbox, `src/server/auth/${probeName}`, body);
}

export function eslintSandboxProbeAt(
  sandbox: StudioSandbox,
  relPath: string,
  body: string,
): { status: number; output: string } {
  return runSandboxEslintStdin(sandbox, relPath, body);
}

export function eslintSandboxMutant(
  sandbox: StudioSandbox,
  relPath: string,
  insertAfter: string,
  insertLine: string,
): { status: number; output: string } {
  const abs = join(sandbox.studioDir, relPath);
  const original = readFileSync(abs, 'utf8');
  if (!original.includes(insertAfter)) {
    throw new Error(`mutation anchor missing in sandbox ${relPath}`);
  }
  const mutated = original.replace(insertAfter, `${insertAfter}\n${insertLine}`);
  return runSandboxEslintStdin(sandbox, relPath, mutated);
}

const authTreeBaseline = execFileSync(
  'git',
  ['status', '--porcelain', 'apps/studio/src/server/auth', 'apps/studio/app/api/auth'],
  { cwd: monorepoRoot, encoding: 'utf8' },
);

export function assertRepoAuthTreeClean() {
  const status = execFileSync(
    'git',
    ['status', '--porcelain', 'apps/studio/src/server/auth', 'apps/studio/app/api/auth'],
    { cwd: monorepoRoot, encoding: 'utf8' },
  );
  if (status !== authTreeBaseline) {
    throw new Error(
      `auth tree changed during mutation tests:\nbaseline:\n${authTreeBaseline}\nafter:\n${status}`,
    );
  }
}