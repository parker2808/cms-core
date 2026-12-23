import assert from 'node:assert/strict';
import { test } from 'node:test';

import nextConfig from '../next.config.ts';

const EXPECTED_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=63072000',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

async function headerRules() {
  const headers = nextConfig.headers;
  assert.ok(headers, 'next.config must define headers()');
  return headers();
}

test('A1: exactly one header rule, applied to every path', async () => {
  const rules = await headerRules();
  assert.equal(rules.length, 1);
  assert.equal(rules[0]?.source, '/:path*');
});

test('A2: the header set deep-equals the design table', async () => {
  const rules = await headerRules();
  const headers = rules[0]?.headers ?? [];
  const actual: Record<string, string> = {};
  for (const { key, value } of headers) actual[key] = value;
  assert.equal(headers.length, Object.keys(EXPECTED_HEADERS).length);
  assert.deepEqual(actual, EXPECTED_HEADERS);
});

test('A3: no Access-Control-* header is set', async () => {
  const rules = await headerRules();
  for (const { key } of rules[0]?.headers ?? []) {
    assert.equal(key.toLowerCase().startsWith('access-control-'), false, key);
  }
});

test('A4: transpilePackages still includes @parker2808/cms-core', () => {
  assert.ok(nextConfig.transpilePackages?.includes('@parker2808/cms-core'));
});
