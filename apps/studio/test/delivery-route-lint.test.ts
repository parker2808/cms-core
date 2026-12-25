import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// S6 P6 static rows (design section 4): the delivery route reads a bearer token only. No cookie, session, Auth.js or
// request wrapper; no defineRoute; no public or s-maxage cache value; no CORS header; GET only. ESLint enforces the
// imports too; this scan keeps the rule visible in the test run.

const STUDIO = fileURLToPath(new URL('..', import.meta.url));
const ROUTE = join(STUDIO, 'app/api/delivery/v1/[project]/[channel]/route.ts');
const SOURCE_DIR = join(STUDIO, 'src/server/delivery');

function sourceFiles(): { path: string; text: string }[] {
  const files = readdirSync(SOURCE_DIR)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(SOURCE_DIR, name));
  files.push(ROUTE);
  return files.map((path) => ({ path, text: readFileSync(path, 'utf8') }));
}

const FORBIDDEN_IMPORTS = [
  /from\s+['"]next\/headers['"]/,
  /from\s+['"]next-auth[^'"]*['"]/,
  /from\s+['"]@auth\/[^'"]*['"]/,
  /from\s+['"][^'"]*\/(server\/)?auth\/[^'"]*['"]/,
  /from\s+['"][^'"]*\/(server\/)?http\/[^'"]*['"]/,
];

test('no delivery file imports cookies, sessions, Auth.js, or the request wrapper, and none calls the recorder factory', () => {
  for (const { path, text } of sourceFiles()) {
    for (const pattern of FORBIDDEN_IMPORTS) {
      assert.doesNotMatch(text, pattern, path);
    }
    assert.doesNotMatch(text, /\bcookies\s*\(/, path);
    assert.doesNotMatch(text, /getOpsErrorRecorderDb/, path);
  }
});

test('the delivery source never imports or calls defineRoute (comments may name it)', () => {
  for (const { path, text } of sourceFiles()) {
    assert.doesNotMatch(text, /import[^;]*\bdefineRoute\b/, path);
    assert.doesNotMatch(text, /\bdefineRoute\s*\(/, path);
  }
});

test('no delivery file sends a public or s-maxage cache value or any CORS header', () => {
  for (const { path, text } of sourceFiles()) {
    assert.doesNotMatch(text, /s-maxage/i, path);
    assert.doesNotMatch(text, /['"]\s*public[,'"]/i, path);
    assert.doesNotMatch(text, /access-control-/i, path);
  }
});

test('the route file exports GET only, so there is no OPTIONS or other method handler', () => {
  const text = readFileSync(ROUTE, 'utf8');
  const exported = [...text.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+([A-Z]+)\b/g)].map((match) => match[1]);
  assert.deepEqual(exported, ['GET']);
});
