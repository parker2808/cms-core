#!/usr/bin/env node
// Static consistency check for test/proof-matrix.json (K2a, K2b). Proves no kill; the grid does.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { testNames } from './proof-matrix-test-names.mjs';

const studioRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(process.argv[2] ?? studioRoot);
const PINNED = {
  R01: 'node-test', R02: 'none', R03: 'node-test', R04: 'node-test', R05: 'node-test',
  R06: 'node-test', R07: 'node-test', R08: 'tsc-traps', R09: 'tidb-integration', R10: 'node-test',
};
const LANES = ['node-test', 'tsc-traps', 'tidb-integration', 'none'];
const TOP_KEYS = ['rows', 'not_proven'];
const ROW_KEYS = ['id', 'lane', 'behaviour', 'entry', 'mutants'];
const MUTANT_KEYS = ['id', 'file', 'find', 'replace', 'killers'];
const KILLER_KEYS = ['file', 'name', 'template'];
const NOT_PROVEN_KEYS = ['reason', 'row'];
// Runner flags that filter or shard the run; the wired --test segment may not use them.
const BANNED_FLAGS = ['--test-only', '--test-name-pattern', '--test-skip-pattern', '--test-shard'];
const errors = [];
const err = (msg) => errors.push(msg);
const readText = (rel) => readFileSync(join(root, rel), 'utf8');

function checkKeys(obj, allowed, required, where) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    err(`${where}: must be an object`);
    return false;
  }
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) err(`${where}: unknown key ${k}`);
  for (const k of required) if (!(k in obj)) err(`${where}: missing key ${k}`);
  return true;
}

function checkMutantFile(file, where) {
  if (typeof file !== 'string' || isAbsolute(file) || file.split(/[\\/]/).includes('..')) {
    err(`${where}: file must be relative without ..`);
    return false;
  }
  if (file.startsWith('src/generated/') || !(file.startsWith('src/') || file.startsWith('app/'))) {
    err(`${where}: file must be under src or app, not src/generated: ${file}`);
    return false;
  }
  let cur = root;
  for (const seg of file.split('/')) {
    cur = join(cur, seg);
    if (!existsSync(cur)) {
      err(`${where}: mutant file missing: ${file}`);
      return false;
    }
    if (lstatSync(cur).isSymbolicLink()) {
      err(`${where}: symlink in mutant file path: ${file}`);
      return false;
    }
  }
  return true;
}

function checkAnchor(mut, where) {
  if (typeof mut.replace !== 'string') err(`${where}: replace must be a string`);
  if (typeof mut.find !== 'string' || mut.find === '') return err(`${where}: find must be non-empty`);
  if (mut.find === mut.replace) err(`${where}: replace equals find`);
  const n = readText(mut.file).split(mut.find).length - 1;
  if (n === 0) err(`${where}: anchor missing in ${mut.file}`);
  else if (n > 1) err(`${where}: anchor not unique in ${mut.file} (${n} occurrences)`);
}

// Parts split on ${...}: the name starts with parts[0], ends with the last part and holds each
// middle part in order; every wildcard matches at least one character.
function wildMatch(name, parts) {
  const last = parts[parts.length - 1];
  let pos = parts[0].length;
  if (!name.startsWith(parts[0]) || !name.endsWith(last)) return false;
  for (const p of parts.slice(1, -1)) {
    const at = name.indexOf(p, pos + 1);
    if (at < 0) return false;
    pos = at + p.length;
  }
  return name.length >= pos + 1 + last.length;
}

function checkKiller(k, wired, where) {
  if (!checkKeys(k, KILLER_KEYS, ['file', 'name'], where)) return;
  if (!wired.includes(k.file)) return err(`${where}: killer file not wired in its lane script: ${k.file}`);
  if (!existsSync(join(root, k.file))) return err(`${where}: killer file missing: ${k.file}`);
  if (typeof k.name !== 'string' || k.name === '') return err(`${where}: killer name must be a string`);
  if (k.name.startsWith('mutation:')) return err(`${where}: mutation: killer is not allowed: ${k.name}`);
  const { error, literals, templates } = testNames(k.file, readText(k.file));
  if (error) return err(`${where}: ${error}`);
  if ('template' in k) {
    if (typeof k.template !== 'string') return err(`${where}: template must be a string`);
    const parts = k.template.split(/\$\{[^}]*\}/);
    if (parts.length < 2) return err(`${where}: template has no \${...} placeholder`);
    if (parts.join('').length < 10) return err(`${where}: template has under 10 literal characters`);
    const n = templates.filter((t) => t === k.template).length;
    if (n !== 1) return err(`${where}: template counted ${n} times in ${k.file}: ${k.template}`);
    if (!wildMatch(k.name, parts)) err(`${where}: name does not match template: ${k.name}`);
    return;
  }
  const n = literals.filter((t) => t === k.name).length;
  if (n === 0) err(`${where}: unknown test name in ${k.file}: ${k.name}`);
  else if (n > 1) err(`${where}: test name occurs ${n} times in ${k.file}: ${k.name}`);
}

// Tokens of the `&&`, `||` or `;` segment that runs the node runner with --test.
const runnerTokens = (script) => (String(script ?? '').split(/&&|\|\||;/).find((s) => s.split(/\s+/).includes('--test')) ?? '').split(/\s+/);
// tsc-traps killers: only {file}, under test/types/ and in that tsconfig's include (none if unreadable: fail closed).
const tsconfigInclude = () => { try { return JSON.parse(readText('test/types/tsconfig.json')).include.map((p) => join('test/types', p)); } catch { return []; } };
function checkTscKiller(k, tsInclude, where) {
  if (!checkKeys(k, ['file'], ['file'], where)) return;
  if (!k.file.startsWith('test/types/') || !tsInclude.includes(k.file)) err(`${where}: tsc killer not in tsconfig include: ${k.file}`);
  else if (!existsSync(join(root, k.file))) err(`${where}: killer file missing: ${k.file}`);
}

function main() {
  let m;
  try {
    m = JSON.parse(readFileSync(join(root, 'test/proof-matrix.json'), 'utf8'));
  } catch (e) {
    return err(`matrix unreadable: ${e.message}`);
  }
  if (!checkKeys(m, TOP_KEYS, TOP_KEYS, 'matrix')) return;
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {};
  const wired = runnerTokens(scripts.test);
  const integWired = runnerTokens(scripts['test:integration']);
  const banned = [...wired, ...integWired].find((t) => BANNED_FLAGS.some((f) => t === f || t.startsWith(`${f}=`)));
  if (banned) err(`--test segment uses banned flag: ${banned}`);
  const trapsScript = String(scripts['typecheck:traps'] ?? '');
  const trapsRunsTraps = trapsScript.split('&&').some((s) => /^\s*tsc --noEmit -p test\/types\/tsconfig\.json\s*$/.test(s));
  if (trapsScript.includes('||')) err('typecheck:traps must not use ||');
  const tsInclude = tsconfigInclude();
  if (!Array.isArray(m.rows) || m.rows.length === 0) return err('rows must be a non-empty array');
  const rowIds = new Set();
  const mutIds = new Set();
  for (const row of m.rows) {
    const where = `row ${row?.id}`;
    const keys = row?.lane === 'tidb-integration' ? [...ROW_KEYS, 'killers'] : ROW_KEYS;
    if (!checkKeys(row, keys, keys, where)) continue;
    if (typeof row.id !== 'string') err(`${where}: id must be a string`);
    if (rowIds.has(row.id)) err(`${where}: duplicate row id`);
    rowIds.add(row.id);
    if (!LANES.includes(row.lane)) err(`${where}: unknown lane ${row.lane}`);
    if (PINNED[row.id] !== row.lane) err(`${where}: row or lane differs from pinned map`);
    if (!Array.isArray(row.mutants)) err(`${where}: mutants must be an array`);
    const muts = Array.isArray(row.mutants) ? row.mutants : [];
    const needsMutants = row.lane === 'node-test' || row.lane === 'tsc-traps';
    if (needsMutants !== (muts.length > 0)) err(`${where}: mutants must be ${needsMutants ? 'non-empty' : 'empty'}`);
    if (row.lane === 'tidb-integration') {
      if (!Array.isArray(row.killers) || row.killers.length === 0) err(`${where}: killers must be non-empty`);
      for (const k of Array.isArray(row.killers) ? row.killers : []) checkKiller(k, integWired, where);
    }
    if (row.lane === 'tsc-traps' && !trapsRunsTraps) err(`${where}: typecheck:traps does not run test/types/tsconfig.json`);
    for (const mut of muts) {
      const w = `${where} mutant ${mut?.id}`;
      if (!checkKeys(mut, MUTANT_KEYS, MUTANT_KEYS, w)) continue;
      if (typeof mut.id !== 'string') err(`${w}: id must be a string`);
      if (mutIds.has(mut.id)) err(`${w}: duplicate mutant id`);
      mutIds.add(mut.id);
      if (checkMutantFile(mut.file, w)) checkAnchor(mut, w);
      if (!Array.isArray(mut.killers) || mut.killers.length === 0) err(`${w}: killers must be non-empty`);
      for (const k of Array.isArray(mut.killers) ? mut.killers : []) {
        if (row.lane === 'tsc-traps') checkTscKiller(k, tsInclude, w);
        else checkKiller(k, wired, w);
      }
    }
  }
  for (const id of Object.keys(PINNED)) if (!rowIds.has(id)) err(`pinned row missing: ${id}`);
  if (!Array.isArray(m.not_proven)) err('not_proven must be an array');
  for (const np of Array.isArray(m.not_proven) ? m.not_proven : []) {
    if (!checkKeys(np, NOT_PROVEN_KEYS, ['reason'], 'not_proven')) continue;
    if (np.row !== undefined && !rowIds.has(np.row)) err(`not_proven: unknown row ${np.row}`);
  }
  for (const row of m.rows) if (row?.lane === 'none' && !(Array.isArray(m.not_proven) && m.not_proven.some((np) => np?.row === row.id))) err(`row ${row.id}: lane none needs a not_proven entry`);
}

main();
if (errors.length > 0) {
  for (const e of errors) console.error(`check-proof-matrix: ${e}`);
  process.exitCode = 1;
} else {
  console.log('check-proof-matrix: ok');
}
