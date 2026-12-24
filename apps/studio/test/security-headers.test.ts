import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match.js';

import nextConfig from '../next.config.ts';

const GLOBAL_SOURCE = '/((?!preview/?$).*)';
const PREVIEW_SOURCE = '/preview';

const EXPECTED_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=63072000',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

/** The /preview frame (S5 V1, P8-R18): exact value, so any loosening shows up as a diff. */
const PREVIEW_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'none'; font-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts";

/** Paths that exercise the boundary: the frame itself, its prefix neighbours, a nested path, and ordinary routes. */
const SAMPLE_PATHS = [
  '/',
  '/preview',
  '/preview-view',
  '/preview/x',
  '/tokens',
  '/login',
  '/api/health',
  '/api/studio/projects/alpha/channels',
  '/_next/static/chunks/app.js',
];

async function headerRules() {
  const headers = nextConfig.headers;
  assert.ok(headers, 'next.config must define headers()');
  return headers();
}

/** Next's own matcher for header sources (the one loadCustomRoutes compiles them with). */
function matches(source: string, path: string): boolean {
  return getPathMatch(source, { strict: true, removeUnnamedParams: false })(path) !== false;
}

function headerMap(headers: { key: string; value: string }[]): Record<string, string> {
  const actual: Record<string, string> = {};
  for (const { key, value } of headers) actual[key] = value;
  return actual;
}

test('A1: two header rules: the app-wide rule (every path except /preview) and the /preview rule', async () => {
  const rules = await headerRules();
  assert.deepEqual(
    rules.map((rule) => rule.source),
    [GLOBAL_SOURCE, PREVIEW_SOURCE],
  );
});

test('A2: the app-wide header set is unchanged from the design table', async () => {
  const rules = await headerRules();
  const headers = rules[0]?.headers ?? [];
  assert.equal(headers.length, Object.keys(EXPECTED_HEADERS).length);
  assert.deepEqual(headerMap(headers), EXPECTED_HEADERS);
});

test('A3: no Access-Control-* header is set on any rule', async () => {
  const rules = await headerRules();
  for (const rule of rules) {
    for (const { key } of rule.headers) {
      assert.equal(key.toLowerCase().startsWith('access-control-'), false, key);
    }
  }
});

test('A4: transpilePackages still includes @parker2808/cms-core', () => {
  assert.ok(nextConfig.transpilePackages?.includes('@parker2808/cms-core'));
});

test('B1: /preview is matched by the /preview rule and not by the app-wide rule', () => {
  assert.equal(matches(PREVIEW_SOURCE, '/preview'), true);
  assert.equal(matches(GLOBAL_SOURCE, '/preview'), false);
});

test('B2: every sample path matches exactly one CSP-bearing rule, so the response carries one CSP header', async () => {
  const rules = await headerRules();
  for (const path of SAMPLE_PATHS) {
    const matched = rules.filter((rule) => matches(rule.source, path));
    const csp = matched.flatMap((rule) => rule.headers.filter((h) => h.key === 'Content-Security-Policy'));
    assert.equal(csp.length, 1, `${path} must get exactly one Content-Security-Policy header`);
    const expected = path === '/preview' ? PREVIEW_CSP : "frame-ancestors 'none'";
    assert.equal(csp[0]?.value, expected, path);
  }
});

test('B3: the /preview CSP is exactly the S5 V1 policy', async () => {
  const rules = await headerRules();
  const preview = rules.find((rule) => rule.source === PREVIEW_SOURCE);
  assert.ok(preview, '/preview rule must exist');
  assert.equal(headerMap(preview.headers)['Content-Security-Policy'], PREVIEW_CSP);
});

test('B4: the /preview CSP has no inline code, no nonce and no eval, and allows only the Studio origin to frame it', () => {
  const directives = new Map(
    PREVIEW_CSP.split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/);
      return [name, values.join(' ')];
    }),
  );
  assert.equal(directives.get('script-src'), "'self'");
  assert.equal(directives.get('frame-ancestors'), "'self'");
  assert.equal(directives.get('form-action'), "'none'");
  assert.equal(directives.get('connect-src'), "'none'");
  assert.equal(directives.get('base-uri'), "'none'");
  assert.equal(directives.get('default-src'), "'none'");
  assert.equal(directives.get('sandbox'), 'allow-scripts');
  assert.equal(PREVIEW_CSP.includes("'unsafe-inline'"), false);
  assert.equal(PREVIEW_CSP.includes("'unsafe-eval'"), false);
  assert.equal(PREVIEW_CSP.includes('nonce-'), false);
  assert.equal(PREVIEW_CSP.includes('allow-same-origin'), false);
});

test('B5: the /preview rule carries the same baseline headers as the app-wide rule, and only its CSP differs', async () => {
  const rules = await headerRules();
  const app = headerMap(rules[0]?.headers ?? []);
  const preview = headerMap(rules.find((rule) => rule.source === PREVIEW_SOURCE)?.headers ?? []);
  const { 'Content-Security-Policy': appCsp, 'Cache-Control': appCache, ...appBaseline } = app;
  const { 'Content-Security-Policy': previewCsp, 'Cache-Control': previewCache, ...previewBaseline } = preview;
  assert.deepEqual(previewBaseline, appBaseline);
  assert.equal(appCsp, "frame-ancestors 'none'");
  assert.equal(previewCsp, PREVIEW_CSP);
  assert.equal(appCache, undefined, 'app-wide rule sets no Cache-Control');
  assert.equal(previewCache, 'no-store', '/preview is never cached');
});

test('B6: every rule other than /preview keeps frame-ancestors none', async () => {
  const rules = await headerRules();
  for (const rule of rules) {
    if (rule.source === PREVIEW_SOURCE) continue;
    assert.equal(headerMap(rule.headers)['Content-Security-Policy'], "frame-ancestors 'none'", rule.source);
  }
});
