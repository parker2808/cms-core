import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { HealthProbeDb, HealthProbeFactory } from '../src/server/db/studio-db-types.ts';
import { checkHealth, type HealthCheckInput } from '../src/server/health/health-check.ts';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const VERSION = 'a1b2c3d';
const EXPECTED = ['20261210000000_s2d_auth_ops_initial'];
const OK_BODY = { ok: true, version: VERSION, db: 'ok', migrations: 'ok' };
const NEVER = (): Promise<never> => new Promise<never>(() => {});

type Counts = { factory: number; ping: number; names: number };

function makeProbe(opts: { ping?: () => Promise<void>; names?: () => Promise<string[]> } = {}) {
  const calls: Counts = { factory: 0, ping: 0, names: 0 };
  const db: HealthProbeDb = {
    ping: () => {
      calls.ping += 1;
      return opts.ping ? opts.ping() : Promise.resolve();
    },
    appliedMigrationNames: () => {
      calls.names += 1;
      return opts.names ? opts.names() : Promise.resolve([...EXPECTED]);
    },
  };
  const probe: HealthProbeFactory = () => {
    calls.factory += 1;
    return db;
  };
  return { probe, calls };
}

function input(probe: HealthProbeFactory, extra: Partial<HealthCheckInput> = {}): HealthCheckInput {
  return { probe, expected: EXPECTED, sha: SHA, ...extra };
}

function deferred(): { promise: Promise<void>; release: () => void } {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  return { promise, release };
}

test('row 5: all ok gives the exact 200 body', async () => {
  const { probe } = makeProbe();
  assert.deepEqual(await checkHealth(input(probe)), { status: 200, body: OK_BODY });
});

test('row 6: ping rejection gives the exact 503 body, leaks no sentinel, skips migrations', async () => {
  const { probe, calls } = makeProbe({ ping: () => Promise.reject(new Error('SENTINEL-6f2c')) });
  const res = await checkHealth(input(probe));
  assert.deepEqual(res, {
    status: 503,
    body: { ok: false, version: VERSION, db: 'error', migrations: 'unknown' },
  });
  assert.equal(JSON.stringify(res).includes('SENTINEL-6f2c'), false);
  assert.equal(calls.names, 0);
});

test('row 11 core: db construction that throws gives 503 db error and leaks no message', async () => {
  const res = await checkHealth(
    input(() => {
      throw new Error('SENTINEL-url');
    }),
  );
  assert.deepEqual(res, {
    status: 503,
    body: { ok: false, version: VERSION, db: 'error', migrations: 'unknown' },
  });
  assert.equal(JSON.stringify(res).includes('SENTINEL-url'), false);
});

test('row 7: ping that never settles gives 503 db error within the injected timeout', { timeout: 2000 }, async () => {
  const { probe, calls } = makeProbe({ ping: NEVER });
  const res = await checkHealth(input(probe, { timeoutMs: 20 }));
  assert.deepEqual(res, {
    status: 503,
    body: { ok: false, version: VERSION, db: 'error', migrations: 'unknown' },
  });
  assert.equal(calls.names, 0);
});

test('row 8: a missing expected migration is pending; an extra applied one is ok', async () => {
  const missing = makeProbe({ names: async () => [] });
  assert.deepEqual(await checkHealth(input(missing.probe)), {
    status: 503,
    body: { ok: false, version: VERSION, db: 'ok', migrations: 'pending' },
  });
  const extra = makeProbe({ names: async () => [...EXPECTED, '20990101000000_future'] });
  assert.deepEqual(await checkHealth(input(extra.probe)), { status: 200, body: OK_BODY });
});

test('row 9: a failing or hanging migration query gives db ok and migrations unknown', { timeout: 2000 }, async () => {
  const unknown = {
    status: 503,
    body: { ok: false, version: VERSION, db: 'ok', migrations: 'unknown' },
  };
  const failing = makeProbe({ names: () => Promise.reject(new Error('SENTINEL-9')) });
  assert.deepEqual(await checkHealth(input(failing.probe)), unknown);
  const hanging = makeProbe({ names: NEVER });
  assert.deepEqual(await checkHealth(input(hanging.probe, { timeoutMs: 20 })), unknown);
});

test('row 10: version is the first 7 characters only for a 40-hex SHA', async () => {
  const cases: Array<[string | undefined, string]> = [
    [SHA, VERSION],
    [undefined, 'unknown'],
    ['a1b2c3d', 'unknown'],
    [SHA.slice(1), 'unknown'],
    [`${SHA}0`, 'unknown'],
    [`g${SHA.slice(1)}`, 'unknown'],
    [SHA.toUpperCase(), 'unknown'],
  ];
  for (const [sha, version] of cases) {
    const res = await checkHealth(input(makeProbe().probe, { sha }));
    assert.equal(res.body.version, version, `sha ${String(sha)}`);
  }
});

test('row 15: concurrent calls share one check: one factory call, one ping, same result', async () => {
  const gate = deferred();
  const { probe, calls } = makeProbe({ ping: () => gate.promise });
  const first = checkHealth(input(probe));
  const second = checkHealth(input(probe));
  gate.release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls.factory, 1);
  assert.equal(calls.ping, 1);
  assert.equal(a, b);
  assert.deepEqual(a, { status: 200, body: OK_BODY });
});

test('row 15: after a failed check settles, the next call pings again', async () => {
  let fail = true;
  const { probe, calls } = makeProbe({
    ping: () => (fail ? Promise.reject(new Error('x')) : Promise.resolve()),
  });
  assert.equal((await checkHealth(input(probe))).status, 503);
  fail = false;
  assert.deepEqual(await checkHealth(input(probe)), { status: 200, body: OK_BODY });
  assert.equal(calls.ping, 2);
});

test('row 15: after a timed-out check settles, the next call pings again', { timeout: 2000 }, async () => {
  let hang = true;
  const { probe, calls } = makeProbe({ ping: () => (hang ? NEVER() : Promise.resolve()) });
  assert.equal((await checkHealth(input(probe, { timeoutMs: 20 }))).status, 503);
  hang = false;
  assert.deepEqual(await checkHealth(input(probe, { timeoutMs: 20 })), { status: 200, body: OK_BODY });
  assert.equal(calls.ping, 2);
});
