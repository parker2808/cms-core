import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { canonicalStringify, readRelease } from '@parker2808/cms-core/release';

import { loggableCode } from '../src/server/delivery/handler.ts';
import {
  deliveryTokenPrefix,
  formatDeliveryToken,
  hashDeliveryToken,
} from '../src/server/delivery/token-format.ts';
import { RELEASE_MAX_BYTES } from '../src/server/releases/release-doc.ts';
import type { ServiceHarness, StandardWorld } from './delivery-fixtures.ts';
import {
  bearer,
  BETA_MARKER,
  docOfCanonicalBytes,
  makeHarness,
  paramsFor,
  publishRelease,
  sameprefixWrong,
  setChannel,
  standardWorld,
} from './delivery-fixtures.ts';

// S6 P6 route rows (design sections 4 and 8, Revision 1 R1.1, R1.4 and item 4). Real handler, in-memory read handle.

const ALPHA_PRODUCTION = paramsFor('alpha', 'production');
// S6 P6b: the ETag version is v2 (the serialization now covers the image host list).
const ETAG_PATTERN = /^"v2\.alpha\.production\.[0-9a-f]{32}"$/;

type Fixture = StandardWorld & { h: ServiceHarness };

function fixture(): Fixture {
  const world = standardWorld();
  return { ...world, h: makeHarness(world.world, { ip: null }) };
}

function get(f: Fixture, token: string, params = ALPHA_PRODUCTION, headers: Record<string, string> = {}) {
  return f.h.service.handle(f.h.nextRequest({ ...bearer(token), ...headers }), params);
}

function masked(text: string): unknown {
  const json = JSON.parse(text) as { requestId?: unknown };
  return { ...json, requestId: null };
}

function assertNoPublicCaching(response: Response): void {
  for (const [name, value] of response.headers) {
    const lower = `${name} ${value}`.toLowerCase();
    assert.ok(!lower.includes('public'), `${name}: ${value}`);
    assert.ok(!lower.includes('s-maxage'), `${name}: ${value}`);
    assert.ok(!name.toLowerCase().startsWith('access-control-'), `CORS header present: ${name}`);
  }
}

test('a 200 carries the envelope for the project and channel, which the package reader accepts', async () => {
  const f = fixture();
  const response = await get(f, f.tokenA);
  assert.equal(response.status, 200);
  const text = await response.text();
  const envelope = readRelease(JSON.parse(text));
  assert.equal(envelope.schemaVersion, 1);
  assert.equal(envelope.project, 'alpha');
  assert.equal(envelope.channel, 'production');
  assert.equal(envelope.channelRevision, 1);
  assert.equal(envelope.release.seq, 1);
  assert.deepEqual(
    envelope.items.map((item) => `${item.scope}/${item.key}`),
    ['alpha/default', 'shared/default'],
  );
  assert.ok(!text.includes(BETA_MARKER), 'alpha must never see beta items');
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
});

test('the 200 headers are private only: ETag, no-cache, Vary, and no public or CORS header anywhere', async () => {
  const f = fixture();
  const response = await get(f, f.tokenA);
  assert.match(response.headers.get('etag') ?? '', ETAG_PATTERN);
  assert.equal(response.headers.get('cache-control'), 'private, no-cache');
  assert.match(response.headers.get('vary') ?? '', /Authorization/);
  assertNoPublicCaching(response);
});

test('a same-revision poll is 304 with no body, no item read and no write', async () => {
  const f = fixture();
  const first = await get(f, f.tokenA);
  const etag = first.headers.get('etag') ?? '';
  await first.text();
  f.world.calls.length = 0;
  const second = await get(f, f.tokenA, ALPHA_PRODUCTION, { 'if-none-match': etag });
  assert.equal(second.status, 304);
  assert.equal(await second.text(), '');
  assert.equal(second.headers.get('etag'), etag);
  assert.equal(second.headers.get('cache-control'), 'private, no-cache');
  assert.ok(!f.world.calls.includes('findItems'), 'a 304 reads no items');
  assert.ok(!f.world.calls.includes('findBlobs'), 'a 304 reads no blobs');
  assert.ok(!f.world.calls.includes('touchToken'), 'a 304 writes nothing');
  assertNoPublicCaching(second);
});

test('the 304 still needs a valid token: a wrong secret with the matching tag is 401', async () => {
  const f = fixture();
  const first = await get(f, f.tokenA);
  const etag = first.headers.get('etag') ?? '';
  const response = await get(f, sameprefixWrong(f.tokenA), ALPHA_PRODUCTION, { 'if-none-match': etag });
  assert.equal(response.status, 401);
});

test('If-None-Match accepts a weak tag and a list', async () => {
  const f = fixture();
  const etag = (await get(f, f.tokenA)).headers.get('etag') ?? '';
  assert.equal((await get(f, f.tokenA, ALPHA_PRODUCTION, { 'if-none-match': `W/${etag}` })).status, 304);
  assert.equal((await get(f, f.tokenA, ALPHA_PRODUCTION, { 'if-none-match': `"other", ${etag}` })).status, 304);
  assert.equal((await get(f, f.tokenA, ALPHA_PRODUCTION, { 'if-none-match': '"other"' })).status, 200);
});

test('publish then rollback between two polls is not a 304: the ETag covers the channel revision', async () => {
  const f = fixture();
  // The client's first poll: release 1 at revision 1.
  const firstPoll = await get(f, f.tokenA);
  const heldEtag = firstPoll.headers.get('etag') ?? '';
  const held = readRelease(JSON.parse(await firstPoll.text()));
  assert.equal(held.release.seq, 1);
  assert.equal(held.channelRevision, 1);

  // Between two polls: publish release 2 and move to it (revision 2), then roll back to release 1 (revision 3).
  publishRelease(f.world, {
    id: 'rel-2',
    seq: 2,
    items: [
      { scope: 'shared', doc: { values: { brand: 'shared-1' } } },
      { scope: 'alpha', doc: { values: { brand: 'alpha-2' } } },
      { scope: 'beta', doc: { values: { brand: 'beta-2' } } },
    ],
  });
  setChannel(f.world, 'p-alpha', 'production', 'rel-2');
  setChannel(f.world, 'p-alpha', 'production', 'rel-1');

  const secondPoll = await get(f, f.tokenA, ALPHA_PRODUCTION, { 'if-none-match': heldEtag });
  assert.equal(secondPoll.status, 200, 'the same checksum at a new revision must not answer 304');
  assert.notEqual(secondPoll.headers.get('etag'), heldEtag);
  const body = readRelease(JSON.parse(await secondPoll.text()), {
    lastSeenSeq: held.release.seq,
    lastSeenChannelRevision: held.channelRevision,
  });
  assert.equal(body.channelRevision, 3);
  assert.equal(body.release.seq, 1, 'the client accepts the rollback because the revision rose (P9-R6)');
});

test('a changed channel revision alone changes the ETag', async () => {
  const f = fixture();
  const first = (await get(f, f.tokenA)).headers.get('etag');
  // Same release, moved to itself: revision 2, identical checksum.
  setChannel(f.world, 'p-alpha', 'production', 'rel-1');
  const second = (await get(f, f.tokenA)).headers.get('etag');
  assert.notEqual(second, first);
});

test('items summing to exactly the publish size limit answer 200', async () => {
  const f = fixture();
  publishRelease(f.world, {
    id: 'rel-at-limit',
    seq: 2,
    items: [
      { scope: 'shared', doc: docOfCanonicalBytes(1000) },
      { scope: 'alpha', doc: docOfCanonicalBytes(RELEASE_MAX_BYTES - 1000) },
    ],
  });
  setChannel(f.world, 'p-alpha', 'production', 'rel-at-limit');
  assert.equal(Buffer.byteLength(canonicalStringify(docOfCanonicalBytes(RELEASE_MAX_BYTES - 1000)), 'utf8'), RELEASE_MAX_BYTES - 1000);
  const response = await get(f, f.tokenA);
  assert.equal(response.status, 200);
  readRelease(JSON.parse(await response.text()));
});

test('one byte over the publish size limit is 500 INTEGRITY and is recorded once', async () => {
  const f = fixture();
  publishRelease(f.world, {
    id: 'rel-over-limit',
    seq: 2,
    items: [
      { scope: 'shared', doc: docOfCanonicalBytes(1000) },
      { scope: 'alpha', doc: docOfCanonicalBytes(RELEASE_MAX_BYTES - 999) },
    ],
  });
  setChannel(f.world, 'p-alpha', 'production', 'rel-over-limit');
  const response = await get(f, f.tokenA);
  assert.equal(response.status, 500);
  assert.equal((masked(await response.text()) as { error: { code: string } }).error.code, 'INTEGRITY');
  await get(f, f.tokenA);
  await f.h.flush();
  assert.equal(f.h.audits.integrity.length, 1, 'one integrity record per release per hour');
});

test('a tampered blob is 500 INTEGRITY, not served, and the stored doc is not in the body', async () => {
  const f = fixture();
  const alphaChecksum = f.world.items.get('rel-1')?.find((item) => item.scope === 'alpha')?.blobChecksum ?? '';
  f.world.blobs.set(alphaChecksum, { values: { brand: 'tampered-value' } });
  const response = await get(f, f.tokenA);
  const text = await response.text();
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(!text.includes('tampered-value'));
  await f.h.flush();
  assert.equal(f.h.audits.integrity.length, 1);
});

test('an item set that differs from the stored checksum is 500, both when an item is missing and when one is extra', async () => {
  const missing = fixture();
  const items = missing.world.items.get('rel-1') ?? [];
  missing.world.items.set('rel-1', items.filter((item) => item.scope !== 'alpha'));
  assert.equal((await get(missing, missing.tokenA)).status, 500);

  const extra = fixture();
  const sharedChecksum = extra.world.items.get('rel-1')?.find((item) => item.scope === 'shared')?.blobChecksum ?? '';
  extra.world.items.set('rel-1', [
    ...(extra.world.items.get('rel-1') ?? []),
    { kind: 'tokens', scope: 'alpha', key: 'extra', blobChecksum: sharedChecksum },
  ]);
  assert.equal((await get(extra, extra.tokenA)).status, 500);
});

test('a project with no checksum row uses the shared row, and with its own items it is 500', async () => {
  const shared = fixture();
  publishRelease(shared.world, {
    id: 'rel-shared-only',
    seq: 2,
    items: [{ scope: 'shared', doc: { values: { brand: 'shared-only' } } }],
  });
  shared.world.checksums.delete('rel-shared-only|alpha');
  shared.world.checksums.delete('rel-shared-only|beta');
  setChannel(shared.world, 'p-alpha', 'production', 'rel-shared-only');
  const ok = await get(shared, shared.tokenA);
  assert.equal(ok.status, 200);
  const envelope = readRelease(JSON.parse(await ok.text()));
  assert.deepEqual(envelope.items.map((item) => item.scope), ['shared']);

  const own = fixture();
  own.world.checksums.delete('rel-1|alpha');
  assert.equal((await get(own, own.tokenA)).status, 500);
});

test('an authorized token on a channel with no pointer gets 404 NO_RELEASE', async () => {
  const f = fixture();
  setChannel(f.world, 'p-alpha', 'empty', null);
  const response = await get(f, f.tokenA, paramsFor('alpha', 'empty'));
  assert.equal(response.status, 404);
  assert.equal((masked(await response.text()) as { error: { code: string } }).error.code, 'NO_RELEASE');
});

test('every project, channel and token mismatch gets the same 404 body', async () => {
  const f = fixture();
  const cases: [string, string, Parameters<typeof get>[2]][] = [
    ['beta token on alpha', f.tokenB, paramsFor('alpha', 'production')],
    ['wrong-case key', f.tokenA, paramsFor('ALPHA', 'production')],
    ['missing channel', f.tokenA, paramsFor('alpha', 'missing')],
    ['other project path', f.tokenA, paramsFor('beta', 'production')],
    ['channel-limited token, other channel', f.tokenStaging, paramsFor('alpha', 'production')],
    ['unknown project', f.tokenA, paramsFor('nope', 'production')],
  ];
  const expected = { error: { code: 'NOT_FOUND', message: 'Not found.' }, requestId: null };
  for (const [label, token, params] of cases) {
    const response = await get(f, token, params);
    assert.equal(response.status, 404, label);
    assert.equal(response.headers.get('cache-control'), 'no-store', label);
    assert.deepEqual(masked(await response.text()), expected, label);
  }
});

test('every unauthorized case gets the same 401 body (unknown, wrong secret, revoked)', async () => {
  const f = fixture();
  const revokedToken = formatDeliveryToken(randomBytes(32));
  const revokedWorld = f.world;
  const revokedPrefix = deliveryTokenPrefix(revokedToken);
  revokedWorld.tokens.set(revokedPrefix, {
    id: 't-revoked-2',
    projectId: 'p-alpha',
    hash: hashDeliveryToken(revokedToken),
    channelName: null,
    revokedAt: new Date(),
    lastUsedAt: new Date(),
  });
  const expected = { error: { code: 'UNAUTHORIZED', message: 'Missing or invalid delivery token.' }, requestId: null };
  for (const token of [formatDeliveryToken(randomBytes(32)), sameprefixWrong(f.tokenA), revokedToken]) {
    const response = await get(f, token);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(masked(await response.text()), expected);
  }
});

test('a channel-limited token reads its own channel', async () => {
  const f = fixture();
  const response = await get(f, f.tokenStaging, paramsFor('alpha', 'staging'));
  assert.equal(response.status, 200);
});

test('a beta token reads beta items, and its project sees beta only through its own token', async () => {
  const f = fixture();
  const response = await get(f, f.tokenB, paramsFor('beta', 'production'));
  assert.equal(response.status, 200);
  assert.ok((await response.text()).includes(BETA_MARKER));
});

test('a database or configuration failure is 503 with no detail', async () => {
  const f = fixture();
  f.world.failNext.add('db');
  const configResponse = await get(f, f.tokenA);
  assert.equal(configResponse.status, 503);
  assert.equal(configResponse.headers.get('cache-control'), 'no-store');
  assert.equal((masked(await configResponse.text()) as { error: { code: string } }).error.code, 'UNAVAILABLE');
  f.world.failNext.delete('db');
  f.world.failNext.add('findTokenByPrefix');
  const readResponse = await get(f, f.tokenA);
  assert.equal(readResponse.status, 503);
});

test('a 503 writes one code-only log line: no message, stack, token or URL', async () => {
  const f = fixture();
  f.world.failNext.add('findTokenByPrefix');
  const response = await get(f, f.tokenA);
  assert.equal(response.status, 503);
  assert.equal(f.h.logs.length, 1);
  const line = JSON.stringify(f.h.logs[0]);
  assert.deepEqual(Object.keys(f.h.logs[0] as object).sort(), ['code', 'event', 'level', 'requestId']);
  assert.equal((f.h.logs[0] as { code: string }).code, 'unexpected');
  assert.ok(!line.includes('armed failure'), 'the error message is never logged');
  assert.ok(!line.includes(f.tokenA), 'no token in the log');
});

test('loggableCode keeps only a short upper-case code and never reads a message', () => {
  assert.equal(loggableCode({ code: 'P2025' }), 'P2025');
  assert.equal(loggableCode({ code: 'has a space' }), 'unexpected');
  assert.equal(loggableCode({ code: 'https://example.test/x' }), 'unexpected');
  assert.equal(loggableCode(new Error('contains https://example.test and a token')), 'unexpected');
  assert.equal(loggableCode(null), 'unexpected');
});

test('no response carries a token, a token prefix or a public cache header, across every outcome', async () => {
  const f = fixture();
  const responses: Response[] = [];
  responses.push(await get(f, f.tokenA));
  const etag = responses[0]!.headers.get('etag') ?? '';
  responses.push(await get(f, f.tokenA, ALPHA_PRODUCTION, { 'if-none-match': etag }));
  responses.push(await get(f, f.tokenB, paramsFor('alpha', 'production')));
  responses.push(await get(f, sameprefixWrong(f.tokenA)));
  responses.push(await get(f, f.tokenA, paramsFor('alpha', 'missing')));
  const bodies: string[] = [];
  for (const response of responses) {
    assertNoPublicCaching(response);
    const text = await response.text();
    bodies.push(text, [...response.headers.values()].join(' '));
  }
  const everything = bodies.join('\n');
  for (const token of [f.tokenA, f.tokenStaging, f.tokenB]) {
    assert.ok(!everything.includes(token), 'a plaintext token must never appear in a response');
  }
  assert.ok(!everything.includes('cmsd_'), 'no token prefix in a response');
});
