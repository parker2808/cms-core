import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { RETRY_AFTER_SECONDS, TOKEN_REQUESTS_PER_WINDOW } from '../src/server/delivery/limits.ts';
import { deliveryTokenPrefix, formatDeliveryToken } from '../src/server/delivery/token-format.ts';
import {
  bearer,
  CLIENT_IP_HEADER,
  issueToken,
  makeHarness,
  newWorld,
  paramsFor,
  sameprefixWrong,
  standardWorld,
} from './delivery-fixtures.ts';

// S6 P6 authentication rows (design section 4, Revision 1 R1.1). The token is checked first; only a failing request is
// counted against an IP; a cached prefix still compares the full hash; a project's token reads only its own project.

const ALPHA_PRODUCTION = paramsFor('alpha', 'production');

test('malformed authorization answers 401 with no database read and is never counted', async () => {
  const { tokenA, world } = standardWorld();
  const h = makeHarness(world, { ip: '198.51.100.9' });
  const cases: Record<string, string>[] = [
    {},
    { authorization: 'Basic abc' },
    { authorization: 'Bearer short' },
    { authorization: `Token ${tokenA}` },
  ];
  for (const headers of cases) {
    const response = await h.service.handle(h.nextRequest(headers), ALPHA_PRODUCTION);
    assert.equal(response.status, 401);
  }
  // A query-string token is never read.
  const query = new Request(`https://studio.test/api/delivery/v1/alpha/production?token=${tokenA}`);
  assert.equal((await h.service.handle(query, ALPHA_PRODUCTION)).status, 401);
  assert.deepEqual(h.world.calls, [], 'malformed requests must not touch the database');
  // Ten more malformed requests from one IP never reach the limiter: no 429 ever.
  for (let index = 0; index < 10; index += 1) {
    assert.equal((await h.service.handle(h.nextRequest({ authorization: 'Bearer nope' }), ALPHA_PRODUCTION)).status, 401);
  }
  assert.deepEqual(h.world.calls, []);
});

test('a valid token from an IP over the failure limit still gets 200 (the IP limit is for failing requests only)', async () => {
  const { world } = standardWorld();
  const h = makeHarness(world);
  const attackerIp = { [CLIENT_IP_HEADER]: '203.0.113.7' };
  // Six failing requests with well-formed tokens that were never issued. The fifth failure reaches the threshold.
  for (let index = 0; index < 5; index += 1) {
    const unknown = formatDeliveryToken(randomBytes(32));
    assert.equal((await h.service.handle(h.nextRequest({ ...attackerIp, ...bearer(unknown) }), ALPHA_PRODUCTION)).status, 401);
  }
  const sixth = formatDeliveryToken(randomBytes(32));
  const limited = await h.service.handle(h.nextRequest({ ...attackerIp, ...bearer(sixth) }), ALPHA_PRODUCTION);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), String(RETRY_AFTER_SECONDS));
  // The valid token has never been cached on this instance, so its lookup happens after the IP is over the limit.
  const tokenA = issueToken(world, { id: 't-late', projectId: 'p-alpha', channelName: null, lastUsedAt: new Date(h.clock.ms) });
  const valid = await h.service.handle(h.nextRequest({ ...attackerIp, ...bearer(tokenA) }), ALPHA_PRODUCTION);
  assert.equal(valid.status, 200);
});

test('a wrong secret on a cached prefix is 401: every request compares the full hash', async () => {
  const { tokenA, world } = standardWorld();
  const h = makeHarness(world, { ip: null });
  assert.equal((await h.service.handle(h.nextRequest(bearer(tokenA)), ALPHA_PRODUCTION)).status, 200);
  const readsAfterFirst = h.world.calls.filter((name) => name === 'findTokenByPrefix').length;
  assert.equal(readsAfterFirst, 1);
  const wrong = sameprefixWrong(tokenA);
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await h.service.handle(h.nextRequest(bearer(wrong)), ALPHA_PRODUCTION)).status, 401);
  }
  // The wrong secret was answered from the cache, so no second database read happened.
  assert.equal(h.world.calls.filter((name) => name === 'findTokenByPrefix').length, 1);
  // The right secret still passes after the wrong ones.
  assert.equal((await h.service.handle(h.nextRequest(bearer(tokenA)), ALPHA_PRODUCTION)).status, 200);
});

test('an unknown prefix is negatively cached for 30 seconds', async () => {
  const { world } = standardWorld();
  const h = makeHarness(world, { ip: null });
  const unknown = formatDeliveryToken(randomBytes(32));
  assert.equal((await h.service.handle(h.nextRequest(bearer(unknown)), ALPHA_PRODUCTION)).status, 401);
  assert.equal((await h.service.handle(h.nextRequest(bearer(unknown)), ALPHA_PRODUCTION)).status, 401);
  assert.equal(h.world.calls.filter((name) => name === 'findTokenByPrefix').length, 1, 'second attempt is cached');
  h.clock.ms += 31_000;
  assert.equal((await h.service.handle(h.nextRequest(bearer(unknown)), ALPHA_PRODUCTION)).status, 401);
  assert.equal(h.world.calls.filter((name) => name === 'findTokenByPrefix').length, 2, 'after 30 s the database is asked again');
});

test('a failing request counts against the IP only when the IP is known; with no IP the limit never applies', async () => {
  const { world } = standardWorld();
  const h = makeHarness(world, { ip: null });
  for (let index = 0; index < 12; index += 1) {
    const unknown = formatDeliveryToken(randomBytes(32));
    assert.equal((await h.service.handle(h.nextRequest(bearer(unknown)), ALPHA_PRODUCTION)).status, 401);
  }
});

test('the per-token limit applies after a match: wrong secrets do not spend a project budget', async () => {
  const { tokenA, world } = standardWorld();
  const h = makeHarness(world, { ip: null });
  for (let index = 0; index < TOKEN_REQUESTS_PER_WINDOW + 10; index += 1) {
    assert.equal((await h.service.handle(h.nextRequest(bearer(sameprefixWrong(tokenA))), ALPHA_PRODUCTION)).status, 401);
  }
  for (let index = 0; index < TOKEN_REQUESTS_PER_WINDOW; index += 1) {
    assert.equal((await h.service.handle(h.nextRequest(bearer(tokenA)), ALPHA_PRODUCTION)).status, 200);
  }
  const limited = await h.service.handle(h.nextRequest(bearer(tokenA)), ALPHA_PRODUCTION);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), String(RETRY_AFTER_SECONDS));
});

test('a revoked token is 401, and one revoked-use audit is written per token per hour', async () => {
  const world = newWorld();
  const revoked = issueToken(world, {
    id: 't-revoked',
    projectId: 'p-alpha',
    channelName: null,
    revokedAt: new Date(),
    lastUsedAt: new Date(),
  });
  const h = makeHarness(world, { ip: null });
  assert.equal((await h.service.handle(h.nextRequest(bearer(revoked)), ALPHA_PRODUCTION)).status, 401);
  assert.equal((await h.service.handle(h.nextRequest(bearer(revoked)), ALPHA_PRODUCTION)).status, 401);
  await h.flush();
  assert.equal(h.audits.revoked.length, 1);
  h.clock.ms += 61 * 60_000;
  assert.equal((await h.service.handle(h.nextRequest(bearer(revoked)), ALPHA_PRODUCTION)).status, 401);
  await h.flush();
  assert.equal(h.audits.revoked.length, 2);
});

test('a token revoked after it was cached still passes inside the 60 s window, and is 401 after it (the TTL check is what ends it)', async () => {
  const { tokenA, world } = standardWorld();
  const h = makeHarness(world, { ip: null });
  assert.equal((await h.service.handle(h.nextRequest(bearer(tokenA)), ALPHA_PRODUCTION)).status, 200);
  const stored = h.world.tokens.get(deliveryTokenPrefix(tokenA));
  assert.ok(stored, 'the token row exists');
  stored.revokedAt = new Date(h.clock.ms);
  // Inside the cache window: the cached snapshot answers (the documented up-to-60 s delay).
  h.clock.ms += 59_000;
  assert.equal((await h.service.handle(h.nextRequest(bearer(tokenA)), ALPHA_PRODUCTION)).status, 200);
  // Past the window: the cache entry has expired, the database row is revoked, so 401.
  h.clock.ms += 2_000;
  assert.equal((await h.service.handle(h.nextRequest(bearer(tokenA)), ALPHA_PRODUCTION)).status, 401);
});

test('the touch writes lastUsedAt and a valid X-CMS-Package, only when due', async () => {
  const world = newWorld();
  const token = issueToken(world, { id: 't-touch', projectId: 'p-alpha', channelName: null, lastUsedAt: null });
  const h = makeHarness(world, { ip: null });
  // No channel data yet: the request answers 404 after authentication, which is enough to exercise the touch.
  await h.service.handle(h.nextRequest({ ...bearer(token), 'x-cms-package': '0.2.0' }), ALPHA_PRODUCTION);
  await h.flush();
  assert.deepEqual(h.world.touches, [{ id: 't-touch', lastPackage: '0.2.0' }]);
  // Same instance, within five minutes: not due, no write.
  await h.service.handle(h.nextRequest({ ...bearer(token), 'x-cms-package': '0.3.0' }), ALPHA_PRODUCTION);
  await h.flush();
  assert.equal(h.world.touches.length, 1);
  // Six minutes later, a package that is not a semver shape is not stored (lastPackage null).
  h.clock.ms += 6 * 60_000;
  await h.service.handle(h.nextRequest({ ...bearer(token), 'x-cms-package': 'not-a-version-string-long' }), ALPHA_PRODUCTION);
  await h.flush();
  assert.equal(h.world.touches.length, 2);
  assert.deepEqual(h.world.touches[1], { id: 't-touch', lastPackage: null });
});
