import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { isCronAuthorized } from '../src/server/housekeeping/cron-auth.ts';

// Synthetic values only; no real secret is read or printed.
const SECRET = 'synthetic-cron-secret-000';

/** Fake env reader: only CRON_SECRET is set, to `value`. */
function env(value: string | undefined) {
  return (name: string) => (name === 'CRON_SECRET' ? value : undefined);
}

test('row 1: exact "Bearer <secret>" is authorized; secret is trimmed before compare', () => {
  assert.equal(isCronAuthorized(`Bearer ${SECRET}`, env(SECRET)), true);
  assert.equal(isCronAuthorized(`Bearer ${SECRET}`, env(`  ${SECRET}\n`)), true);
});

test('row 2: null, empty, wrong, shorter, longer, lowercase scheme, bare secret, Basic and untrimmed header are rejected without throwing', () => {
  const headers: Array<string | null> = [
    null,
    '',
    `Bearer ${'x'.repeat(SECRET.length)}`,
    `Bearer ${SECRET.slice(0, -1)}`,
    `Bearer ${SECRET}x`,
    `bearer ${SECRET}`,
    SECRET,
    `Basic ${SECRET}`,
    `Bearer ${SECRET} `,
  ];
  for (const header of headers) {
    assert.equal(isCronAuthorized(header, env(SECRET)), false, `header ${String(header)}`);
  }
});

test('row 3: unset, empty or blank secret fails closed, including "Bearer " and "Bearer undefined"', () => {
  const headers = ['Bearer ', 'Bearer undefined', 'Bearer  ', `Bearer ${SECRET}`];
  for (const value of [undefined, '', '   ', '\t\n']) {
    for (const header of headers) {
      assert.equal(isCronAuthorized(header, env(value)), false, `secret ${JSON.stringify(value)} header ${header}`);
    }
  }
});

test('row 3b: secrets shorter than 16 characters fail closed; exactly 16 is accepted', () => {
  const sixteen = 'a'.repeat(16);
  const fifteen = 'a'.repeat(15);
  assert.equal(isCronAuthorized(`Bearer ${sixteen}`, env(sixteen)), true);
  assert.equal(isCronAuthorized(`Bearer ${fifteen}`, env(fifteen)), false);
  assert.equal(isCronAuthorized(`Bearer ${fifteen}`, env(`  ${fifteen}  `)), false);
});

test('row 4: source compares digests with timingSafeEqual and contains no == or !=', () => {
  const source = readFileSync(
    new URL('../src/server/housekeeping/cron-auth.ts', import.meta.url),
    'utf8',
  );
  assert.match(source, /timingSafeEqual\(/);
  assert.match(source, /createHash\('sha256'\)/);
  assert.doesNotMatch(source, /==|!=/);
  assert.match(source, /return timingSafeEqual\(sha256\(header\), sha256\(`Bearer \$\{secret\}`\)\);/);
});
