// Mutation-grid sandbox: temp copy of apps/studio, guarded writes, child runner, baseline, mutant run.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';

import { applyMutation, classify } from './mutation-grid-core.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const studioRoot = join(scriptsDir, '..');
const monorepoRoot = join(studioRoot, '..', '..');
const reporterPath = join(scriptsDir, 'mutation-grid-reporter.mjs');
const sandboxes = new Set();
const children = new Set();

function stopAll() {
  for (const child of children) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already exited */ }
  }
  for (const sandbox of [...sandboxes]) { try { sandbox.cleanup(); } catch { /* keep cleaning the others */ } }
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { stopAll(); process.kill(process.pid, sig); });

export function createSandbox({ source = studioRoot } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mutation-grid-'));
  const studioDir = join(root, 'apps', 'studio');
  const env = { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), HOME: root, LANG: process.env.LANG ?? 'C' };
  const links = [[join(studioDir, 'node_modules'), join(studioRoot, 'node_modules')], [join(root, 'node_modules'), join(monorepoRoot, 'node_modules')]];
  const sandbox = {
    root, studioDir, env, realRoot: realpathSync(root),
    cleanup() {
      for (const [link] of links) if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(link);
      rmSync(root, { recursive: true, force: true });
      sandboxes.delete(sandbox);
    },
  };
  sandboxes.add(sandbox);
  try {
    mkdirSync(studioDir, { recursive: true });
    cpSync(source, studioDir, { recursive: true, filter: (p) => !/^(node_modules|\.next)$/.test(basename(p)) && !basename(p).startsWith('.env') });
    for (const [link, target] of links) symlinkSync(target, link, 'dir');
    execFileSync('git', ['init', '-q'], { cwd: root, env, stdio: 'ignore' });
  } catch (err) {
    sandbox.cleanup();
    throw err;
  }
  return sandbox;
}

export function writeGuarded(sandbox, rel, text) {
  const abs = join(sandbox.root, rel);
  if (!lstatSync(abs).isFile()) throw new Error(`refusing to write non-regular file: ${rel}`);
  if (!realpathSync(abs).startsWith(sandbox.realRoot + sep)) throw new Error(`refusing to write outside sandbox: ${rel}`);
  writeFileSync(abs, text);
}

export function runChild(sandbox, files, timeoutMs) {
  return new Promise((resolve) => {
    const args = ['--experimental-strip-types', '--test-skip-pattern=^mutation:', '--test', `--test-reporter=${reporterPath}`, '--test-reporter-destination=stdout', ...files];
    const child = spawn(process.execPath, args, { cwd: sandbox.studioDir, env: sandbox.env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    children.add(child);
    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already exited */ }
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', () => resolve({ events: [], loadFailed: true }));
    child.on('close', (_code, signal) => {
      clearTimeout(timer);
      children.delete(child);
      const events = out.split('\n').flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
      resolve({ events, timedOut, signal });
    });
  });
}

const realKillers = (sandbox, killers) => killers.map(({ file, name }) => ({ file: realpathSync(join(sandbox.root, file)), name }));

export async function runBaseline(sandbox, killers, timeoutMs) {
  const real = realKillers(sandbox, killers);
  const run = await runChild(sandbox, [...new Set(real.map((k) => k.file))], timeoutMs);
  const result = classify({ killers: real, ...run });
  if (result.verdict !== 'SURVIVED') throw new Error(`baseline is not green: ${result.reason}`);
}

export async function runMutant(sandbox, { file, find, replace, killers, timeoutMs }) {
  const original = readFileSync(join(sandbox.root, file), 'utf8');
  try {
    writeGuarded(sandbox, file, applyMutation(original, { find, replace }));
    const real = realKillers(sandbox, killers);
    return classify({ killers: real, ...(await runChild(sandbox, [...new Set(real.map((k) => k.file))], timeoutMs)) });
  } finally {
    writeGuarded(sandbox, file, original);
  }
}
