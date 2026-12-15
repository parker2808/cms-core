#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TYPECHECK_TRAPS_EXPECTED =
  'node scripts/studio-traps-typecheck-guard.mjs && tsc --noEmit -p test/types/tsconfig.json';
const CHECK_CMD = 'node scripts/check-test-wiring.mjs';
const TEST_RUNNER = 'node --experimental-strip-types --test';
const INTEGRATION_RUNNER =
  'node --experimental-strip-types --test --test-concurrency=1 --test-timeout=180000';
const TOKEN_RE = /^test\/[A-Za-z0-9._-]+\.test\.(ts|mjs)$/;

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
    else errors.push('scripts.test: runner prefix must match node --experimental-strip-types --test');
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
    else errors.push(`scripts.${key}: runner prefix must match node --experimental-strip-types --test --test-concurrency=1 --test-timeout=180000`);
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

export function checkTestWiring({ studioRoot }) {
  const errors = [];
  const pkgPath = join(studioRoot, 'package.json');
  if (!existsSync(pkgPath)) return { ok: false, errors: ['package.json missing'] };
  const scripts = JSON.parse(readFileSync(pkgPath, 'utf8')).scripts ?? {};
  if (!existsSync(join(studioRoot, 'scripts/studio-traps-typecheck-guard.mjs'))) {
    errors.push('scripts/studio-traps-typecheck-guard.mjs must exist');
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