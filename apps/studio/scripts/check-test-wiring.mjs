#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TYPECHECK_TRAPS_EXPECTED =
  'node scripts/studio-traps-typecheck-guard.mjs && tsc --noEmit -p test/types/tsconfig.json';
export const ROOT_SCRIPT_STUDIO_TYPECHECK_TRAPS =
  'pnpm studio:prisma:generate && pnpm --filter @parker2808/cms-studio typecheck:traps';
export const ROOT_SCRIPT_STUDIO_TEST =
  'pnpm studio:prisma:generate && pnpm build && pnpm --filter @parker2808/cms-studio test';
export const ROOT_SCRIPT_STUDIO_TEST_INTEGRATION =
  'pnpm studio:prisma:generate && pnpm --filter @parker2808/cms-studio test:integration';
export const WORKFLOW_RUN_STUDIO_TYPECHECK_TRAPS = 'run: pnpm studio:typecheck:traps';
export const WORKFLOW_RUN_STUDIO_TEST = 'run: pnpm studio:test';
export const WORKFLOW_RUN_STUDIO_TEST_INTEGRATION = 'run: pnpm studio:test:integration';

const CHECK_CMD = 'node scripts/check-test-wiring.mjs';
const TEST_RUNNER =
  'node --experimental-strip-types --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./scripts/executed-tests-reporter.mjs --test-reporter-destination=stdout';
const INTEGRATION_RUNNER = `${TEST_RUNNER} --test-concurrency=1 --test-timeout=180000`;
const TOKEN_RE = /^test\/[A-Za-z0-9._-]+\.test\.(ts|mjs)$/;
const ROOT_SCRIPT_PAIRS = [
  ['studio:typecheck:traps', ROOT_SCRIPT_STUDIO_TYPECHECK_TRAPS],
  ['studio:test', ROOT_SCRIPT_STUDIO_TEST],
  ['studio:test:integration', ROOT_SCRIPT_STUDIO_TEST_INTEGRATION],
];
const WORKFLOW_RUN_LINES = [
  WORKFLOW_RUN_STUDIO_TYPECHECK_TRAPS,
  WORKFLOW_RUN_STUDIO_TEST,
  WORKFLOW_RUN_STUDIO_TEST_INTEGRATION,
];
const FORBIDDEN_KEY_RE = /^(["']?)(if|continue-on-error|shell|working-directory)\1\s*:/;
const STEPS_LINE_RE = /^steps\s*:\s*(#.*)?$/;

function isSkippable(line) {
  const trimmed = line.trim();
  return trimmed === '' || trimmed.startsWith('#');
}

function lineIndent(line) {
  const match = line.match(/^ */);
  return match ? match[0].length : 0;
}

function isNearMiss(trimmed, expected) {
  if (trimmed === expected) return false;
  if (!trimmed.startsWith(expected)) return false;
  const rest = trimmed.slice(expected.length);
  if (!rest) return false;
  const ch = rest[0];
  return ch === ' ' || ch === '\t' || ch === '|' || ch === ';' || ch === '&' || ch === '#';
}

function listLineBody(line) {
  const trimmed = line.trim();
  return trimmed.startsWith('- ') ? trimmed.slice(2) : trimmed;
}

function forbiddenKeyOnText(text) {
  const match = FORBIDDEN_KEY_RE.exec(text.trim());
  return match ? match[2] : null;
}

function nearestAbove(lines, fromIndex, belowIndent) {
  for (let i = fromIndex - 1; i >= 0; i--) {
    if (isSkippable(lines[i])) continue;
    if (lineIndent(lines[i]) < belowIndent) return i;
  }
  return -1;
}

function stepEndIndex(lines, listIndex) {
  const listIndent = lineIndent(lines[listIndex]);
  for (let i = listIndex + 1; i < lines.length; i++) {
    if (isSkippable(lines[i])) continue;
    if (lineIndent(lines[i]) <= listIndent) return i;
  }
  return lines.length;
}

function findListLine(lines, matchIndex) {
  const matchIndent = lineIndent(lines[matchIndex]);
  for (let i = matchIndex - 1; i >= 0; i--) {
    if (isSkippable(lines[i])) continue;
    const indent = lineIndent(lines[i]);
    if (indent < matchIndent && lines[i].trimStart().startsWith('- ')) return i;
  }
  return -1;
}

function jobHeaderAt(lines, index, jobIndent) {
  for (let i = index; i >= 0; i--) {
    if (isSkippable(lines[i])) continue;
    const indent = lineIndent(lines[i]);
    if (indent === jobIndent) return lines[i].trim();
    if (indent < jobIndent) break;
  }
  return null;
}

function checkRootScripts(repoRoot, errors) {
  const pkgPath = join(repoRoot, 'package.json');
  if (!existsSync(pkgPath)) {
    errors.push('root package.json unreadable');
    return;
  }
  let scripts;
  try {
    scripts = JSON.parse(readFileSync(pkgPath, 'utf8')).scripts;
  } catch {
    errors.push('root package.json unreadable');
    return;
  }
  for (const [key, expected] of ROOT_SCRIPT_PAIRS) {
    if (!scripts || scripts[key] === undefined) errors.push(`root script missing: ${key}`);
    else if (scripts[key] !== expected) errors.push(`root script mismatch: ${key}`);
  }
}

function checkWorkflowRunLine(lines, jobIndent, expected, errors) {
  const matches = [];
  const nearMisses = [];
  for (let i = 0; i < lines.length; i++) {
    if (isSkippable(lines[i])) continue;
    const trimmed = lines[i].trim();
    if (trimmed === expected) matches.push(i);
    else if (isNearMiss(trimmed, expected)) nearMisses.push(trimmed);
  }
  if (matches.length > 1) {
    errors.push(`workflow line duplicated: ${expected}`);
    return;
  }
  if (matches.length === 0) {
    if (nearMisses.length > 0) {
      for (const line of nearMisses) errors.push(`workflow line near miss: ${line}`);
    } else {
      errors.push(`workflow line missing: ${expected}`);
    }
    return;
  }
  const matchIndex = matches[0];
  const matchIndent = lineIndent(lines[matchIndex]);
  const listIndex = findListLine(lines, matchIndex);
  if (listIndex < 0) {
    errors.push(`workflow step list line not found: ${expected}`);
    return;
  }
  const listIndent = lineIndent(lines[listIndex]);
  const keyIndent = listIndent + 2;
  if (matchIndent !== keyIndent) {
    errors.push(`workflow line wrong indent: ${expected}`);
    return;
  }
  const listForbidden = forbiddenKeyOnText(listLineBody(lines[listIndex]));
  if (listForbidden) {
    errors.push(`workflow step has forbidden key ${listForbidden}: ${expected}`);
    return;
  }
  const stepEnd = stepEndIndex(lines, listIndex);
  for (let i = listIndex + 1; i < stepEnd; i++) {
    if (isSkippable(lines[i])) continue;
    if (lineIndent(lines[i]) !== keyIndent) continue;
    const key = forbiddenKeyOnText(lines[i]);
    if (key) {
      errors.push(`workflow step has forbidden key ${key}: ${expected}`);
      return;
    }
  }
  const jobHeader = jobHeaderAt(lines, matchIndex, jobIndent);
  if (jobHeader !== 'gate:') {
    errors.push(`workflow line not in job gate: ${expected}`);
    return;
  }
  const stepsIndex = nearestAbove(lines, listIndex, listIndent);
  if (stepsIndex < 0 || !STEPS_LINE_RE.test(lines[stepsIndex].trim())) {
    errors.push(`workflow line not a step of job gate: ${expected}`);
    return;
  }
  const stepsIndent = lineIndent(lines[stepsIndex]);
  const gateIndex = nearestAbove(lines, stepsIndex, stepsIndent);
  if (
    gateIndex < 0 ||
    lineIndent(lines[gateIndex]) !== jobIndent ||
    lines[gateIndex].trim() !== 'gate:'
  ) {
    errors.push(`workflow line not a step of job gate: ${expected}`);
  }
}

function checkRootAndCi(repoRoot) {
  const errors = [];
  checkRootScripts(repoRoot, errors);
  const workflowPath = join(repoRoot, '.github/workflows/studio-gate.yml');
  if (!existsSync(workflowPath)) {
    errors.push('workflow file missing');
    return errors;
  }
  const lines = readFileSync(workflowPath, 'utf8').split('\n');
  let jobsIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lineIndent(lines[i]) === 0 && lines[i].trim() === 'jobs:') {
      jobsIdx = i;
      break;
    }
  }
  if (jobsIdx < 0) {
    errors.push('workflow jobs section missing');
    return errors;
  }
  let jobIndent = null;
  for (let i = jobsIdx + 1; i < lines.length; i++) {
    if (isSkippable(lines[i])) continue;
    jobIndent = lineIndent(lines[i]);
    break;
  }
  if (jobIndent === null || !gateJobExists(lines, jobIndent)) {
    errors.push('workflow job gate not found');
  }
  for (const expected of WORKFLOW_RUN_LINES) {
    checkWorkflowRunLine(lines, jobIndent ?? 2, expected, errors);
  }
  return errors;
}

function gateJobExists(lines, jobIndent) {
  for (let i = 0; i < lines.length; i++) {
    if (isSkippable(lines[i])) continue;
    if (lineIndent(lines[i]) === jobIndent && lines[i].trim() === 'gate:') return true;
  }
  return false;
}

function tokensFrom(rest, key) {
  if (!rest) return { errors: [`scripts.${key}: missing test file tokens`], tokens: [] };
  const tokens = rest.split(' ');
  for (const token of tokens) {
    if (!token) return { errors: [`scripts.${key}: empty token in runner list`], tokens: [] };
    if (!TOKEN_RE.test(token)) {
      return { errors: [`scripts.${key}: invalid runner token ${token}`], tokens: [] };
    }
  }
  return { errors: [], tokens };
}

function parseUnit(script) {
  const errors = [];
  if (!script.includes(CHECK_CMD)) {
    errors.push('scripts.test: check-test-wiring must be listed in test script');
    return { errors, tokens: [] };
  }
  if (script.startsWith('#')) errors.push('scripts.test: check-test-wiring must not be commented out');
  if (script.startsWith('echo ')) errors.push('scripts.test: check-test-wiring must not be prefixed with echo');
  if (script.startsWith('true || ')) errors.push('scripts.test: check-test-wiring must not be prefixed with true ||');
  if (script.endsWith(' || true')) errors.push('scripts.test: check-test-wiring must not be suffixed with || true');
  const parts = script.split(' && ');
  if (parts[0] !== CHECK_CMD) errors.push('scripts.test: check-test-wiring must be the first command');
  if (parts.length !== 2) {
    errors.push('scripts.test: test script must be exactly two commands joined by &&');
    return { errors, tokens: [] };
  }
  const runner = parts[1];
  if (!runner.startsWith(`${TEST_RUNNER} `)) {
    if (!runner.includes('--experimental-strip-types')) errors.push('scripts.test: missing --experimental-strip-types flag');
    else if (!runner.includes('--test')) errors.push('scripts.test: missing --test flag');
    else errors.push(`scripts.test: runner prefix must match ${TEST_RUNNER}`);
    return { errors, tokens: [] };
  }
  const tok = tokensFrom(runner.slice(TEST_RUNNER.length + 1), 'test');
  return { errors: [...errors, ...tok.errors], tokens: tok.tokens };
}

function parseIntegration(script) {
  const key = 'test:integration';
  if (!script.startsWith(`${INTEGRATION_RUNNER} `)) {
    const errors = [];
    if (!script.includes('--experimental-strip-types')) errors.push(`scripts.${key}: missing --experimental-strip-types flag`);
    else if (!script.includes('--test')) errors.push(`scripts.${key}: missing --test flag`);
    else if (!script.includes('--test-concurrency=1')) errors.push(`scripts.${key}: missing --test-concurrency=1`);
    else if (!script.includes('--test-timeout=180000')) errors.push(`scripts.${key}: missing --test-timeout=180000`);
    else errors.push(`scripts.${key}: runner prefix must match ${INTEGRATION_RUNNER}`);
    return { errors, tokens: [] };
  }
  const tok = tokensFrom(script.slice(INTEGRATION_RUNNER.length + 1), key);
  return { errors: tok.errors, tokens: tok.tokens };
}

function walkNested(dir, prefix, errors) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkNested(full, rel, errors);
    else if (entry.name.includes('.test.')) errors.push(`nested test file not allowed: ${rel}`);
  }
}

function diskTests(studioRoot) {
  const errors = [];
  const testDir = join(studioRoot, 'test');
  if (!existsSync(testDir)) return { errors: ['test/: directory missing'], disk: new Set() };
  const disk = new Set();
  for (const entry of readdirSync(testDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      walkNested(join(testDir, entry.name), join('test', entry.name), errors);
      continue;
    }
    if (!entry.name.includes('.test.')) continue;
    const rel = `test/${entry.name}`;
    if (!/\.test\.(ts|mjs)$/.test(entry.name)) errors.push(`unsupported test extension: ${rel}`);
    else disk.add(rel);
  }
  return { errors, disk };
}

function dupes(tokens, key, errors) {
  const seen = new Map();
  for (const token of tokens) seen.set(token, (seen.get(token) ?? 0) + 1);
  for (const [file, n] of seen) if (n > 1) errors.push(`scripts.${key}: duplicate listed test: ${file}`);
}

export function checkTestWiring({ studioRoot, repoRoot = resolve(studioRoot, '../..') }) {
  const errors = [];
  const pkgPath = join(studioRoot, 'package.json');
  if (!existsSync(pkgPath)) return { ok: false, errors: ['package.json missing'] };
  const scripts = JSON.parse(readFileSync(pkgPath, 'utf8')).scripts ?? {};
  if (!existsSync(join(studioRoot, 'scripts/studio-traps-typecheck-guard.mjs'))) {
    errors.push('scripts/studio-traps-typecheck-guard.mjs must exist');
  }
  if (!existsSync(join(studioRoot, 'scripts/executed-tests-reporter.mjs'))) {
    errors.push('scripts/executed-tests-reporter.mjs must exist');
  }
  if (scripts['typecheck:traps'] !== TYPECHECK_TRAPS_EXPECTED) {
    errors.push('scripts.typecheck:traps must match the expected command string');
  }
  const unit = parseUnit(scripts.test ?? '');
  const integration = parseIntegration(scripts['test:integration'] ?? '');
  errors.push(...unit.errors, ...integration.errors);
  const { errors: diskErrors, disk } = diskTests(studioRoot);
  errors.push(...diskErrors);
  if (disk.size === 0) errors.push('test/: no test/*.test.* files discovered');
  dupes(unit.tokens, 'test', errors);
  dupes(integration.tokens, 'test:integration', errors);
  const unitSet = new Set(unit.tokens);
  const intSet = new Set(integration.tokens);
  for (const file of unitSet) {
    if (intSet.has(file)) errors.push(`test listed in both test and test:integration: ${file}`);
    if (!existsSync(join(studioRoot, file))) errors.push(`scripts.test: listed test missing on disk: ${file}`);
  }
  for (const file of intSet) {
    if (!existsSync(join(studioRoot, file))) errors.push(`scripts.test:integration: listed test missing on disk: ${file}`);
  }
  const union = new Set([...unitSet, ...intSet]);
  for (const file of disk) if (!union.has(file)) errors.push(`on-disk test not listed: ${file}`);
  errors.push(...checkRootAndCi(repoRoot));
  return { ok: errors.length === 0, errors, counts: { test: unitSet.size, 'test:integration': intSet.size } };
}

export function studioRootFromImportMeta(importMetaUrl) {
  return join(dirname(fileURLToPath(importMetaUrl)), '..');
}

function isCliMain(importMetaUrl) {
  if (!process.argv[1]) return false;
  const moduleHref = pathToFileURL(realpathSync(fileURLToPath(importMetaUrl))).href;
  const invokedHref = pathToFileURL(realpathSync(resolve(process.argv[1]))).href;
  return invokedHref === moduleHref;
}

if (isCliMain(import.meta.url)) {
  const studioRoot = studioRootFromImportMeta(import.meta.url);
  const result = checkTestWiring({ studioRoot });
  if (!result.ok) {
    for (const error of result.errors) console.error(error);
    process.exitCode = 1;
  } else {
    console.log(`test files in scripts.test: ${result.counts.test}`);
    console.log(`test files in scripts.test:integration: ${result.counts['test:integration']}`);
  }
}