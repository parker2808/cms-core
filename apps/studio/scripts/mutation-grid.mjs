// Mutation grid CLI (S2f2b K3c): K2 validator, baseline, one run per mutant, row verdicts and footer.
// Runs only in the sandbox copy; the repo is never written. Verdict rules live in mutation-grid-core.mjs.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSandbox, runBaseline, runMutant } from './mutation-grid-sandbox.mjs';

const studioRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = 'apps/studio/';
const BUDGET_MS = 300000;
const MAX_MS = 60000;
const WORST = { ERROR: 3, SURVIVED: 2, KILLED: 1 };
const inApp = (k) => ({ file: APP + k.file, name: k.name });

// KILLED only if every mutant is KILLED; otherwise the worst mutant. Non-grid lanes are not failures.
export function rowVerdict(row, results) {
  if (row.lane === 'none') return 'NOT-PROVEN';
  if (row.lane !== 'node-test') return `NOT-IN-GRID(${row.lane})`;
  if (results.length === 0) return 'ERROR';
  return results.reduce((worst, r) => (WORST[r.verdict] > WORST[worst] ? r.verdict : worst), 'KILLED');
}

export async function runGrid({ matrix, sandbox, validate, runner = { baseline: runBaseline, mutant: runMutant }, budgetMs = BUDGET_MS, maxMs = MAX_MS, now = Date.now }) {
  const t0 = now();
  const slice = () => Math.min(maxMs, budgetMs - (now() - t0));
  const mutants = matrix.rows.filter((row) => row.lane === 'node-test').flatMap((row) => row.mutants.map((m) => ({ ...m, row: row.id })));
  const killers = new Map(mutants.flatMap((m) => m.killers.map(inApp)).map((k) => [`${k.file}\0${k.name}`, k]));
  try { validate(sandbox); } catch (err) { return { fatal: `K2 validator: ${err.message}`, rows: [], mutants: [] }; }
  if (slice() <= 0) return { fatal: 'budget exhausted before baseline', rows: [], mutants: [] };
  try { await runner.baseline(sandbox, [...killers.values()], slice()); } catch (err) { return { fatal: err.message, rows: [], mutants: [] }; }
  const results = new Map();
  for (const m of mutants) {
    const ms = slice();
    const r = ms > 0
      ? await runner.mutant(sandbox, { file: APP + m.file, find: m.find, replace: m.replace, killers: m.killers.map(inApp), timeoutMs: ms }).catch((err) => ({ verdict: 'ERROR', reason: err.message }))
      : { verdict: 'ERROR', reason: 'budget exhausted' };
    results.set(m.id, { id: m.id, ...r });
  }
  const rows = matrix.rows.map((row) => {
    const rs = (row.mutants ?? []).map((m) => results.get(m.id)).filter(Boolean);
    return { id: row.id, verdict: rowVerdict(row, rs), mutants: rs };
  });
  return { fatal: null, rows, mutants: [...results.values()] };
}

const validate = (sandbox) => {
  try {
    execFileSync(process.execPath, [join(sandbox.studioDir, 'scripts', 'check-proof-matrix.mjs'), sandbox.studioDir], { env: sandbox.env, stdio: 'pipe' });
  } catch (err) {
    throw new Error(String(err.stderr || err.message).trim(), { cause: err });
  }
};

export async function main() {
  const t0 = Date.now();
  const sandbox = createSandbox();
  let res;
  try {
    const matrix = JSON.parse(readFileSync(join(sandbox.studioDir, 'test', 'proof-matrix.json'), 'utf8'));
    res = await runGrid({ matrix, sandbox, validate });
  } catch (err) {
    res = { fatal: err.message, rows: [], mutants: [] };
  } finally {
    sandbox.cleanup();
  }
  const git = (args) => execFileSync('git', args, { cwd: studioRoot, encoding: 'utf8' }).trim();
  if (res.fatal) console.log(`ERROR: ${res.fatal}`);
  for (const row of res.rows) {
    console.log(`${row.id} ${row.verdict}  ${row.mutants.map((m) => `${m.id}=${m.verdict}`).join(' ')}`);
    for (const m of row.mutants.filter((x) => x.verdict !== 'KILLED')) console.log(`  ${m.id} ${m.verdict}: ${m.reason}`);
  }
  const count = (v) => res.mutants.filter((m) => m.verdict === v).length;
  const ok = !res.fatal && res.mutants.length > 0 && count('KILLED') === res.mutants.length;
  console.log(`grid head=${git(['rev-parse', 'HEAD'])} dirty=${git(['status', '--porcelain']) !== ''} mutants=${res.mutants.length} KILLED=${count('KILLED')} SURVIVED=${count('SURVIVED')} ERROR=${count('ERROR')} seconds=${((Date.now() - t0) / 1000).toFixed(1)}`);
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
