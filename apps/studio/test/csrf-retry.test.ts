import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createCsrfRefresher,
  isCsrfInvalidResult,
  runWithCsrfRetry,
} from '../src/client/csrf-retry.ts';

const flush = () => new Promise<void>((r) => setImmediate(r));
const flushes = async (n = 3) => { for (let i = 0; i < n; i++) await flush(); };
const inv = () => ({ ok: false as const, error: { code: 'CSRF_INVALID' as const } });
const ok = () => ({ ok: true as const, v: 1 });
type Rsp = { status: number; body: unknown };

class SettleTimeoutError extends Error {
  readonly code = 'SETTLE_PENDING';
  readonly label: string;
  constructor(label: string) { super(`still pending: ${label}`); this.name = 'SettleTimeoutError'; this.label = label; }
}
type Settled<T> = { rejected: false; value: T } | { rejected: true; error: unknown };
const SENT = new Error('sentinel');
/** Bounded await: 3 setImmediate flushes (macrotasks) drain every microtask chain of the core; a slower chain fails a NAMED row. */
async function settle<T>(p: Promise<T>, label: string): Promise<Settled<T>> {
  let out: Settled<T> | undefined;
  void p.then((value) => { out = { rejected: false, value }; }, (error: unknown) => { out = { rejected: true, error }; });
  for (let i = 0; i < 3 && out === undefined; i++) await flush();
  if (out === undefined) throw new SettleTimeoutError(label);
  return out;
}
/** Resolved-value form: asserts no rejection, returns the value. */
async function val<T>(p: Promise<T>, label: string): Promise<T> {
  const r = await settle(p, label);
  assert.equal(r.rejected, false, `${label}: unexpected rejection`);
  return (r as { value: T }).value;
}
const valAll = <T>(ps: Promise<T>[], label: string) => Promise.all(ps.map((p, i) => val(p, `${label} ${i}`)));
/** Rejected form: asserts the exact sentinel identity. */
async function rejectedWith(p: Promise<unknown>, label: string) {
  const r = await settle(p, label);
  assert.equal(r.rejected, true, `${label}: expected rejection`);
  assert.equal((r as { error: unknown }).error, SENT);
}
function assertExactRefreshFailure(outcome: unknown, reason: string) {
  assert.deepEqual(outcome, { ok: false, reason });
  assert.ok(!JSON.stringify(outcome).includes('token'));
}
test('helper: pending throws SettleTimeoutError', async () => {
  await assert.rejects(settle(new Promise(() => {}), 'lbl'), (e) => e instanceof SettleTimeoutError && e.code === 'SETTLE_PENDING' && e.label === 'lbl');
});
test('helper: rejection captured as value (sentinel identity, undefined rejection)', async () => {
  const r = await settle(Promise.reject(SENT), 'x');
  assert.equal(r.rejected, true); assert.equal((r as { error: unknown }).error, SENT);
  assert.deepEqual(await settle(Promise.reject(undefined), 'u'), { rejected: true, error: undefined });
  assert.deepEqual(await settle(Promise.resolve(5), 'v'), { rejected: false, value: 5 });
});

function env(client0 = 'c0', server0 = 's0') {
  let client = client0, server = server0, forceInvalid = false, refreshes = 0, holdCall = false;
  const calls: string[] = [], onTokenLog: string[] = [];
  let answerRefresh: ((v: Rsp) => void) | undefined, releaseHeld: (() => void) | undefined;
  const { refresh } = createCsrfRefresher({
    requestRefresh: () => new Promise((resolve) => {
      answerRefresh = (v: Rsp) => {
        refreshes += 1;
        if (v.status === 200 && typeof v.body === 'object' && v.body && !Array.isArray(v.body)) server = String((v.body as { token: string }).token);
        resolve(v);
      };
    }),
    onToken: (t) => { onTokenLog.push(t); client = t; },
  });
  const evaluate = (t: string) => { calls.push(t); return forceInvalid || t !== server ? inv() : ok(); };
  const run = () => runWithCsrfRetry({ call: async (t) => {
    if (holdCall) { holdCall = false; await new Promise<void>((r) => { releaseHeld = () => r(); }); }
    return evaluate(t);
  }, getToken: () => client, refresh });
  return { run, refresh, calls, onTokenLog, get refreshes() { return refreshes; }, get client() { return client; },
    set client(v: string) { client = v; }, set forceInvalid(v: boolean) { forceInvalid = v; },
    set holdNextCall(v: boolean) { holdCall = v; },
    async pumpRefresh(body: Rsp = { status: 200, body: { token: 'c1' } }) { await flush(); answerRefresh?.(body); },
    releaseCall: () => releaseHeld?.(), respond: (v: Rsp) => answerRefresh?.(v) };
}

test('success on first call', async () => {
  const e = env('s0', 's0');
  const o = await val(e.run(), 'success on first call');
  assert.deepEqual(o, { result: ok(), retried: false });
  assert.equal(e.calls.length, 1);
  assert.equal(e.refreshes, 0);
});
test('CSRF_INVALID then success', async () => {
  const e = env('c-old', 's0');
  const first = inv();
  const good = ok();
  const p = runWithCsrfRetry({
    call: async (t) => { e.calls.push(t); return t === 'c-new' ? good : first; },
    getToken: () => e.client,
    refresh: e.refresh,
  });
  await e.pumpRefresh({ status: 200, body: { token: 'c-new' } });
  const o = await val(p, 'CSRF_INVALID then success');
  assert.equal(o.retried, true);
  assert.equal(o.result, good);
  assert.deepEqual(e.calls, ['c-old', 'c-new']);
});
test('CSRF_INVALID then CSRF_INVALID', async () => {
  const e = env('c-old', 's0'); e.forceInvalid = true;
  const p = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c-new' } });
  const o = await val(p, 'CSRF_INVALID then CSRF_INVALID');
  assert.equal(o.retried, true);
  assert.equal(isCsrfInvalidResult(o.result), true);
  assert.equal(e.calls.length, 2);
});
for (const [name, result] of [
  ['FORBIDDEN', { ok: false, error: { code: 'FORBIDDEN' } }],
  ['UNAUTHORIZED', { ok: false, error: { code: 'UNAUTHORIZED' } }],
  ['UNAVAILABLE', { ok: false, error: { code: 'UNAVAILABLE' } }],
  ['VALIDATION_ERROR', { ok: false, error: { code: 'VALIDATION_ERROR' } }],
  ['ok true', { ok: true }], ['non-object', 'x'],
] as const) {
  test(`no retry on ${name}`, async () => {
    let n = 0, calls = 0, g = 0;
    const o = await val(runWithCsrfRetry({
      call: async () => { calls += 1; return result; },
      getToken: () => { g += 1; return 't'; },
      refresh: async () => { n += 1; return { ok: true }; },
    }), `no retry on ${name}`);
    assert.equal(n, 0);
    assert.equal(calls, 1); assert.equal(g, 1);
    assert.deepEqual(o, { result, retried: false });
  });
}
async function assertFailedRefresh(req: () => Rsp | Promise<Rsp>, reason: string, label: string) {
  const first = inv();
  const ot: string[] = []; let n = 0;
  const { refresh } = createCsrfRefresher({ requestRefresh: req, onToken: (t) => ot.push(t) });
  assertExactRefreshFailure(await val(refresh(), `${label} refresh outcome`), reason);
  const o = await val(runWithCsrfRetry({ call: async () => { n += 1; return first; }, getToken: () => 'c-old', refresh }), label);
  assert.equal(o.result, first);
  assert.deepEqual(o, { result: first, retried: false, refreshFailure: reason });
  assert.equal(n, 1);
  assert.equal(ot.length, 0);
}
test('refresh 401 session_revoked', async () => {
  const first = inv();
  const ot: string[] = [];
  let answer: ((v: Rsp) => void) | undefined;
  let calls = 0;
  const { refresh } = createCsrfRefresher({
    requestRefresh: () => new Promise((resolve) => { answer = resolve; }),
    onToken: (t) => ot.push(t),
  });
  const rp = refresh();
  await flush();
  answer!({ status: 401, body: {} });
  assertExactRefreshFailure(await val(rp, 'refresh 401 direct outcome'), 'session_revoked');
  const p = runWithCsrfRetry({ call: async () => { calls += 1; return first; }, getToken: () => 'c-old', refresh });
  await flush();
  answer!({ status: 401, body: {} });
  const o = await val(p, 'refresh 401 session_revoked');
  assert.equal(o.result, first);
  assert.deepEqual(o, { result: first, retried: false, refreshFailure: 'session_revoked' });
  assert.equal(calls, 1);
  assert.equal(ot.length, 0);
});
for (const [label, fn, reason] of [
  ['503', () => ({ status: 503, body: {} }), 'unavailable'], ['201', () => ({ status: 201, body: { token: 'x' } }), 'unavailable'],
  ['no token', () => ({ status: 200, body: {} }), 'invalid_response'], ['empty token', () => ({ status: 200, body: { token: '' } }), 'invalid_response'],
  ['array body', () => ({ status: 200, body: [] }), 'invalid_response'],
  ['null body', () => ({ status: 200, body: null }), 'invalid_response'], ['undefined body', () => ({ status: 200, body: undefined }), 'invalid_response'],
  ['array with own token', () => ({ status: 200, body: Object.assign([], { token: 'x' }) }), 'invalid_response'],
] as const) {
  test(`refresh failure ${label}`, async () => assertFailedRefresh(fn, reason, `refresh failure ${label}`));
}
test('refresh failure non-string token', async () => {
  for (const body of [{ token: 1 }, { token: {} }, { token: true }, { token: ['a'] }]) {
    await assertFailedRefresh(() => ({ status: 200, body }), 'invalid_response', 'refresh failure non-string token');
  }
});
test('refresh rejected requestRefresh', async () => assertFailedRefresh(() => Promise.reject(new Error('rej')), 'unavailable', 'refresh rejected requestRefresh'));
test('sync throw requestRefresh', async () => assertFailedRefresh(() => { throw new Error('sync'); }, 'unavailable', 'sync throw requestRefresh'));
test('onToken throws then later refresh again', async () => {
  const first = inv();
  let c = 'c-old', n = 0, calls = 0;
  const spec = {
    requestRefresh: () => ({ status: 200, body: { token: n === 0 ? 'bad' : 'good' } }),
    onToken: (t: string) => { n += 1; if (t === 'bad') throw new Error('ot'); c = t; },
  };
  const { refresh: refreshProbe } = createCsrfRefresher(spec);
  assertExactRefreshFailure(await val(refreshProbe(), 'onToken throws refresh outcome'), 'unavailable');
  n = 0; c = 'c-old';
  const { refresh } = createCsrfRefresher(spec);
  const o1 = await val(runWithCsrfRetry({ call: async () => { calls += 1; return first; }, getToken: () => c, refresh }), 'onToken throws first');
  assert.equal(o1.result, first);
  assert.deepEqual(o1, { result: first, retried: false, refreshFailure: 'unavailable' });
  assert.equal(calls, 1);
  await val(runWithCsrfRetry({ call: async () => inv(), getToken: () => c, refresh }), 'onToken throws second');
  assert.equal(n, 2);
});
test('N concurrent CSRF_INVALID single-flight', async () => {
  const e = env('c-old', 's0');
  const ps = [e.run(), e.run(), e.run()];
  await e.pumpRefresh({ status: 200, body: { token: 'c-shared' } });
  const outs = await valAll(ps, 'N concurrent');
  outs.forEach((o) => assert.equal(o.retried, true));
  assert.equal(e.calls.filter((t) => t === 'c-shared').length, 3);
  assert.equal(e.refreshes, 1);
});
test('late failure after settle', async () => {
  const e = env('c-old', 's0'); e.holdNextCall = true;
  const pa = e.run(), pb = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c1' } });
  e.releaseCall();
  const outs = await valAll([pa, pb], 'late failure');
  assert.deepEqual(outs[0]!.result, ok()); assert.deepEqual(outs[1]!.result, ok());
  assert.equal(e.refreshes, 1);
});
test('A retry in flight when B late failure', async () => {
  const e = env('c-old', 's0');
  e.holdNextCall = true;
  const pb = e.run();
  const pa = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c1' } });
  assert.deepEqual((await val(pa, 'A retry a')).result, ok());
  e.releaseCall();
  assert.deepEqual((await val(pb, 'A retry b')).result, ok());
  assert.equal(e.refreshes, 1);
});
test('call during in-flight refresh old token', async () => {
  const e = env('c-old', 's0');
  const pa = e.run();
  await flush();
  const pb = e.run();
  e.respond({ status: 200, body: { token: 'c1' } });
  await valAll([pa, pb], 'in-flight');
  assert.equal(e.refreshes, 1);
});
test('failing refresh joiners then later refresh', async () => {
  const first = inv();
  const kinds = [
    ['unavailable', () => ({ status: 503, body: {} }), 'unavailable'],
    ['session_revoked', () => ({ status: 401, body: {} }), 'session_revoked'],
    ['invalid_response', () => ({ status: 200, body: {} }), 'invalid_response'],
    ['rejected', () => Promise.reject(new Error('rej')), 'unavailable'],
  ] as const;
  for (const [kind, failure, reason] of kinds) {
    let c = 'c-old', rc = 0;
    const { refresh } = createCsrfRefresher({
      requestRefresh: () => { rc += 1; return rc === 1 ? failure() : { status: 200, body: { token: 'c2' } }; },
      onToken: (t: string) => { c = t; },
    });
    const ps = [0, 1, 2].map(() => runWithCsrfRetry({ call: async () => first, getToken: () => c, refresh }));
    const outs = await valAll(ps, `failing refresh joiners ${kind}`);
    for (const o of outs) assert.deepEqual(o, { result: first, retried: false, refreshFailure: reason });
    assert.equal(rc, 1);
    const later = await val(runWithCsrfRetry({ call: async () => inv(), getToken: () => c, refresh }), `failing refresh later ${kind}`);
    assert.deepEqual(later, { result: inv(), retried: true });
    assert.equal(rc, 2);
    assert.equal(c, 'c2');
  }
});
test('sequential fail refresh ok then fail again', async () => {
  const e = env('c-old', 's0');
  const p1 = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c1' } });
  assert.equal((await val(p1, 'sequential p1')).retried, true);
  e.client = 'c-old';
  const p2 = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c2' } });
  assert.equal((await val(p2, 'sequential p2')).retried, true);
  assert.equal(e.refreshes, 2);
});
test('changed-token retry CSRF_INVALID no refresh', async () => {
  let c = 'c-old', rc = 0; const seen: string[] = [];
  const o = await val(runWithCsrfRetry({ call: async (t) => { seen.push(t); if (t === 'c-old') c = 'c-new'; return inv(); }, getToken: () => c,
    refresh: async () => { rc += 1; return { ok: true }; } }), 'changed-token retry');
  assert.equal(o.retried, true); assert.equal(isCsrfInvalidResult(o.result), true); assert.equal(rc, 0); assert.deepEqual(seen, ['c-old', 'c-new']);
});
test('getToken read after refresh', async () => {
  const seen: string[] = []; let c = 'c-old';
  const { refresh } = createCsrfRefresher({ requestRefresh: () => ({ status: 200, body: { token: 'c-new' } }), onToken: (t) => { c = t; } });
  await val(runWithCsrfRetry({ call: async (t) => { seen.push(t); return inv(); }, getToken: () => c, refresh }), 'getToken read after refresh');
  assert.deepEqual(seen, ['c-old', 'c-new']);
});
test('call throws on first attempt', async () => {
  await rejectedWith(runWithCsrfRetry({ call: async () => { throw SENT; }, getToken: () => 't', refresh: async () => ({ ok: true }) }), 'call throws first');
});
test('call throws on retry', async () => {
  const e = env('c-old', 's0');
  const p = runWithCsrfRetry({ call: async (t) => { if (t === 'c-old') return inv(); throw SENT; }, getToken: () => e.client, refresh: e.refresh });
  await e.pumpRefresh({ status: 200, body: { token: 'c-new' } });
  await rejectedWith(p, 'call throws on retry');
});
test('refresh ok outcome exactly { ok: true }', async () => {
  const { refresh } = createCsrfRefresher({ requestRefresh: () => ({ status: 200, body: { token: 'x' } }), onToken: () => {} });
  assert.deepEqual(await val(refresh(), 'ok outcome'), { ok: true });
});
test('sequential refreshes same turn each hit requestRefresh', async () => {
  let rc = 0, b: Promise<unknown> | undefined;
  const { refresh } = createCsrfRefresher({ requestRefresh: () => { rc += 1; return { status: 200, body: { token: 't' } }; }, onToken: () => {} });
  const a = refresh();
  void a.then(() => { b = refresh(); });
  await val(a, 'seq a');
  assert.ok(b !== undefined);
  await val(b, 'seq b');
  assert.equal(rc, 2);
});
test('unawaited refresh onToken throw', async () => {
  const caught: unknown[] = [];
  const h = (err: unknown) => caught.push(err);
  process.on('unhandledRejection', h);
  const { refresh } = createCsrfRefresher({
    requestRefresh: () => ({ status: 200, body: { token: 't' } }),
    onToken: () => { throw new Error('ot'); },
  });
  void refresh();
  await flushes();
  process.off('unhandledRejection', h);
  assert.equal(caught.length, 0);
});
for (const [name, value, exp] of [
  ['shape', { ok: false, error: { code: 'CSRF_INVALID' } }, true],
  ['no ok', { error: { code: 'CSRF_INVALID' } }, false],
  ['null err', { ok: false, error: null }, false],
  ['bare', { ok: false }, false], ['undef', undefined, false],
  ['code CSRF_INVALID_X', { ok: false, error: { code: 'CSRF_INVALID_X' } }, false], ['code lowercase', { ok: false, error: { code: 'csrf_invalid' } }, false],
  ['ok zero', { ok: 0, error: { code: 'CSRF_INVALID' } }, false], ['ok empty string', { ok: '', error: { code: 'CSRF_INVALID' } }, false],
] as const) {
  test(`predicate ${name}`, () => {
    assert.equal(isCsrfInvalidResult(value), exp);
    if (name === 'shape') assert.equal(isCsrfInvalidResult({ ok: false, error: 'CSRF_INVALID' }), false);
  });
}
test('token marker absent on failed outcome', async () => {
  const mark = 'MARKER_NO_LEAK';
  const { refresh } = createCsrfRefresher({
    requestRefresh: () => Promise.reject(new Error(mark)),
    onToken: () => {},
  });
  const o = await val(refresh(), 'token marker absent');
  assert.equal((o as { ok: boolean }).ok, false);
  assert.ok(!JSON.stringify(o).includes('token'));
  assert.ok(!JSON.stringify(o).includes(mark));
});
test('characterization', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const code = readFileSync(join(dir, '../src/client/csrf-retry.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const t of ['console.', 'localStorage', 'sessionStorage', 'document', 'window', 'fetch(', 'globalThis', 'navigator', 'location', 'XMLHttpRequest', 'process.']) {
    assert.ok(!code.includes(t), t);
  }
});