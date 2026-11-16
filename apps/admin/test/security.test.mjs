import assert from 'node:assert/strict';
import process from 'node:process';
import { test } from 'node:test';

import { adminOrigin, allowedRequest, apiOrigin, permittedPath, safeCookie } from '../src/lib/security.ts';

const { Request } = globalThis;

test('only CMS Page/admin/auth and published Page paths can be proxied', () => {
  assert.equal(permittedPath(['admin', 'pages', 'home', 'draft']), 'admin/pages/home/draft');
  assert.equal(permittedPath(['public', 'pages', 'home']), 'public/pages/home');
  assert.equal(permittedPath(['admin', 'pages', 'home', 'versions']), 'admin/pages/home/versions');
  assert.equal(permittedPath(['admin', 'pages', 'home', 'versions', '12', 'restore']), 'admin/pages/home/versions/12/restore');
  for (const path of [['public', 'pages', '..'], ['public', 'pages', 'home', 'draft'], ['admin', 'users'], ['admin', 'pages', '..'], ['admin', 'pages', 'home', 'draft', 'extra'], ['admin', 'pages', 'home%2fsecret'], ['admin', 'pages', 'home', 'restore'], ['admin', 'pages', 'home', 'preview'], ['admin', 'pages', 'home', 'versions', '12']])
    assert.equal(permittedPath(path), null);
});

test('denies cross-origin and missing CSRF on writes without relaxing GET origin', () => {
  const origin = 'https://admin.example.test';
  const request = (method, headers) => new Request(`${origin}/api/cms/admin/pages`, { method, headers });
  assert.equal(allowedRequest(request('GET', {}), origin), true);
  assert.equal(allowedRequest(request('GET', { origin: 'https://evil.test' }), origin), false);
  assert.equal(allowedRequest(request('POST', { origin, 'x-cms-csrf': 'secret' }), origin, 'secret'), true);
  assert.equal(allowedRequest(request('POST', { origin, 'x-cms-csrf': 'wrong' }), origin, 'secret'), false);
  assert.equal(allowedRequest(request('POST', { 'x-cms-csrf': 'secret' }), origin, 'secret'), false);
  assert.equal(allowedRequest(request('POST', { origin }), origin, 'secret'), false);
  assert.equal(allowedRequest(request('POST', { origin: 'https://evil.test', 'x-cms-csrf': 'secret' }), origin, 'secret'), false);
});

test('never forwards Domain or unsafe cookie attributes', () => {
  assert.equal(safeCookie('__Host-cms_session=abc; Domain=evil.test; Path=/wrong; SameSite=None; Max-Age=100'), '__Host-cms_session=abc; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=100');
  assert.equal(safeCookie('portfolio_session=abc'), null);
  assert.equal(safeCookie('cms_session=abc\r\nX-Foo: bar'), null);
});

test('fails closed on missing or mismatched production origins', () => {
  const oldAdmin = process.env.ADMIN_ORIGIN;
  const oldApi = process.env.CMS_API_ORIGIN;
  try {
    process.env.ADMIN_ORIGIN = 'https://admin.example.test';
    process.env.CMS_API_ORIGIN = 'https://cms.example.test';
    assert.equal(adminOrigin(new Request('https://admin.example.test/en/login')), 'https://admin.example.test');
    assert.equal(adminOrigin(new Request('https://evil.test/en/login')), null);
    assert.equal(apiOrigin(), 'https://cms.example.test');
    process.env.CMS_API_ORIGIN = 'https://cms.example.test/evil';
    assert.equal(apiOrigin(), null);
  } finally {
    if (oldAdmin === undefined) delete process.env.ADMIN_ORIGIN; else process.env.ADMIN_ORIGIN = oldAdmin;
    if (oldApi === undefined) delete process.env.CMS_API_ORIGIN; else process.env.CMS_API_ORIGIN = oldApi;
  }
});
