import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readRelease, ReleaseReadError } from '@parker2808/cms-core/release';

import { servedImageHosts } from '../src/server/delivery/image-hosts.ts';
import {
  bearer,
  makeHarness,
  paramsFor,
  type ServiceHarness,
  setImageHosts,
  standardWorld,
} from './delivery-fixtures.ts';

// S6 P6b rows (design section 4; Revision 1 R1.4): the project's image host list in the envelope and the ETag.
// Served only when it passes the served rule; covered by the checksum; absent when empty; a change is never a 304.

const HOSTS = ['cdn.example.test', 'images.example.org'];

function hasKey(body: unknown, key: string): boolean {
  return typeof body === 'object' && body !== null && key in body;
}

function alphaRequest(h: ServiceHarness, token: string, headers: Record<string, string> = {}) {
  return h.service.handle(h.nextRequest({ ...bearer(token), ...headers }), paramsFor('alpha', 'production'));
}

test('the served list is the valid list, and an invalid stored value is refused (unit)', () => {
  assert.deepEqual(servedImageHosts([]), []);
  assert.deepEqual(servedImageHosts(HOSTS), HOSTS);
  for (const bad of [
    ['*'],
    ['*.example.test'],
    ['cdn.example.test;img-src *'],
    ['https://cdn.example.test'],
    ['cdn.example.test/path'],
    ['cdn example.test'],
    ['localhost'],
    ['10.0.0.1'],
    ['CDN.example.test'],
    [''],
    ['x.test'.repeat(60)],
    Array.from({ length: 21 }, (_, i) => `h${i}.example.test`),
    'cdn.example.test',
    null,
  ]) {
    assert.equal(servedImageHosts(bad), null, JSON.stringify(bad));
  }
});

test('a project with image hosts gets them in the envelope, and readRelease verifies the checksum', async () => {
  const { world, tokenA } = standardWorld();
  setImageHosts(world, 'p-alpha', HOSTS);
  const h = makeHarness(world, { ip: null });
  const response = await alphaRequest(h, tokenA);
  assert.equal(response.status, 200);
  const body: unknown = await response.json();
  const envelope = readRelease(body);
  assert.deepEqual(envelope.imageHosts, HOSTS);
});

test('the checksum covers the image host list: a changed list fails readRelease with CHECKSUM', async () => {
  const { world, tokenA } = standardWorld();
  setImageHosts(world, 'p-alpha', HOSTS);
  const h = makeHarness(world, { ip: null });
  const body = (await (await alphaRequest(h, tokenA)).json()) as { imageHosts: string[] };
  const tampered = { ...body, imageHosts: ['evil.example.test'] };
  assert.throws(
    () => readRelease(tampered),
    (error: unknown) => error instanceof ReleaseReadError && error.code === 'CHECKSUM',
  );
});

test('an empty list is left out of the envelope, and that envelope verifies too', async () => {
  const { world, tokenA } = standardWorld();
  setImageHosts(world, 'p-alpha', []);
  const h = makeHarness(world, { ip: null });
  const body: unknown = await (await alphaRequest(h, tokenA)).json();
  assert.equal(hasKey(body, 'imageHosts'), false, 'the key is absent, not an empty list');
  assert.equal(readRelease(body).imageHosts, undefined);
});

test('the list is per project: beta is not given alpha hosts', async () => {
  const { world, tokenB } = standardWorld();
  setImageHosts(world, 'p-alpha', HOSTS);
  const h = makeHarness(world, { ip: null });
  const response = await h.service.handle(h.nextRequest(bearer(tokenB)), paramsFor('beta', 'production'));
  assert.equal(response.status, 200);
  const body: unknown = await response.json();
  assert.equal(hasKey(body, 'imageHosts'), false);
});

test('a changed list is a new ETag and a 200; an unchanged list is a 304 (P6b)', async () => {
  const { world, tokenA } = standardWorld();
  const h = makeHarness(world, { ip: null });

  const first = await alphaRequest(h, tokenA);
  const tag = first.headers.get('etag');
  assert.ok(tag !== null);

  const unchanged = await alphaRequest(h, tokenA, { 'if-none-match': tag });
  assert.equal(unchanged.status, 304);

  setImageHosts(world, 'p-alpha', ['cdn.example.test']);
  const changed = await alphaRequest(h, tokenA, { 'if-none-match': tag });
  assert.equal(changed.status, 200, 'a changed list must not answer 304');
  const newTag = changed.headers.get('etag');
  assert.ok(newTag !== null && newTag !== tag);
  const body = (await changed.json()) as { imageHosts: string[] };
  assert.deepEqual(body.imageHosts, ['cdn.example.test']);

  const again = await alphaRequest(h, tokenA, { 'if-none-match': newTag });
  assert.equal(again.status, 304);
});

test('an invalid stored list is never served: 500 INTEGRITY, no envelope, and no 304 for a matching tag', async () => {
  const bad: unknown[] = [
    ['*'],
    ['cdn.example.test;img-src *'],
    ['https://cdn.example.test'],
    ['cdn.example.test/path'],
    ['cdn example.test'],
    ['10.0.0.1'],
    ['CDN.example.test'],
    Array.from({ length: 21 }, (_, i) => `h${i}.example.test`),
    'cdn.example.test',
    null,
  ];
  for (const stored of bad) {
    const { world, tokenA } = standardWorld();
    setImageHosts(world, 'p-alpha', HOSTS);
    const h = makeHarness(world, { ip: null });
    const tag = (await alphaRequest(h, tokenA)).headers.get('etag');
    assert.ok(tag !== null);

    setImageHosts(world, 'p-alpha', stored);
    const response = await alphaRequest(h, tokenA, { 'if-none-match': tag });
    const text = await response.text();
    assert.equal(response.status, 500, JSON.stringify(stored));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = JSON.parse(text) as { error: { code: string } };
    assert.equal(body.error.code, 'INTEGRITY');
    assert.equal(text.includes('imageHosts'), false, 'no envelope fragment is served');
    assert.ok(h.logs.some((line) => (line as { code?: string }).code === 'IMAGE_HOSTS'));
  }
});
