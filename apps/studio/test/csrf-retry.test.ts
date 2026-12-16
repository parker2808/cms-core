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

/** Bounded await: killing mutants must fail with `label: settled`, not hang/cancel siblings. */
async function settle<T>(p: Promise<T>, label: string): Promise<T> {
  const st = { d: false, v: undefined as T, e: undefined as unknown };
  void p.then((v) => { st.d = true; st.v = v; }, (e) => { st.d = true; st.e = e; });
  await flushes();
  assert.ok(st.d, `${label}: settled`);
  if (st.e !== undefined) throw st.e;
  return st.v;
}
const settleAll = <T>(ps: Promise<T>[], label: string) => Promise.all(ps.map((p, i) => settle(p, `${label} ${i}`)));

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
  const o = await settle(e.run(), 'success on first call');
  assert.deepEqual(o, { result: ok(), retried: false });
  assert.equal(e.calls.length, 1);
  assert.equal(e.refreshes, 0);
});
test('CSRF_INVALID then success', async () => {
  const e = env('c-old', 's0');
  const p = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c-new' } });
  const o = await settle(p, 'CSRF_INVALID then success');
  assert.equal(o.retried, true);
  assert.deepEqual(o.result, { ok: true, v: 1 });
  assert.deepEqual(e.calls, ['c-old', 'c-new']);
});
test('CSRF_INVALID then CSRF_INVALID', async () => {
  const e = env('c-old', 's0'); e.forceInvalid = true;
  const p = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c-new' } });
  const o = await settle(p, 'CSRF_INVALID then CSRF_INVALID');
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
    let n = 0, calls = 0;
    const o = await settle(runWithCsrfRetry({
      call: async () => { calls += 1; return result; },
      getToken: () => 't',
      refresh: async () => { n += 1; return { ok: true }; },
    }), `no retry on ${name}`);
    assert.equal(n, 0);
    assert.equal(calls, 1);
    assert.deepEqual(o, { result, retried: false });
  });
}
async function assertFailedRefresh(req: () => Rsp | Promise<Rsp>, reason: string, label: string) {
  const first = inv();
  const ot: string[] = [];
  const { refresh } = createCsrfRefresher({ requestRefresh: req, onToken: (t) => ot.push(t) });
  const o = await settle(runWithCsrfRetry({ call: async () => first, getToken: () => 'c-old', refresh }), label);
  assert.deepEqual(o, { result: first, retried: false, refreshFailure: reason });
  assert.equal(ot.length, 0);
}
test('refresh 401 session_revoked', async () => {
  const first = inv();
  const ot: string[] = [];
  let answer: ((v: Rsp) => void) | undefined;
  const { refresh } = createCsrfRefresher({
    requestRefresh: () => new Promise((resolve) => { answer = resolve; }),
    onToken: (t) => ot.push(t),
  });
  const p = runWithCsrfRetry({ call: async () => first, getToken: () => 'c-old', refresh });
  await flush();
  answer!({ status: 401, body: {} });
  assert.deepEqual(await settle(p, 'refresh 401 session_revoked'), { result: first, retried: false, refreshFailure: 'session_revoked' });
  assert.equal(ot.length, 0);
});
for (const [label, fn, reason] of [
  ['503', () => ({ status: 503, body: {} }), 'unavailable'], ['201', () => ({ status: 201, body: { token: 'x' } }), 'unavailable'],
  ['no token', () => ({ status: 200, body: {} }), 'invalid_response'], ['empty token', () => ({ status: 200, body: { token: '' } }), 'invalid_response'],
  ['non-string token', () => ({ status: 200, body: { token: 1 } }), 'invalid_response'], ['array body', () => ({ status: 200, body: [] }), 'invalid_response'],
  ['null body', () => ({ status: 200, body: null }), 'invalid_response'],
] as const) {
  test(`refresh failure ${label}`, async () => assertFailedRefresh(fn, reason, `refresh failure ${label}`));
}
test('refresh rejected requestRefresh', async () => assertFailedRefresh(() => Promise.reject(new Error('rej')), 'unavailable', 'refresh rejected requestRefresh'));
test('sync throw requestRefresh', async () => assertFailedRefresh(() => { throw new Error('sync'); }, 'unavailable', 'sync throw requestRefresh'));
test('onToken throws then later refresh again', async () => {
  const first = inv();
  let c = 'c-old', n = 0;
  const { refresh } = createCsrfRefresher({
    requestRefresh: () => ({ status: 200, body: { token: n === 0 ? 'bad' : 'good' } }),
    onToken: (t) => { n += 1; if (t === 'bad') throw new Error('ot'); c = t; },
  });
  assert.deepEqual(await settle(runWithCsrfRetry({ call: async () => first, getToken: () => c, refresh }), 'onToken throws first'),
    { result: first, retried: false, refreshFailure: 'unavailable' });
  await settle(runWithCsrfRetry({ call: async () => inv(), getToken: () => c, refresh }), 'onToken throws second');
  assert.equal(n, 2);
});
test('N concurrent CSRF_INVALID single-flight', async () => {
  const e = env('c-old', 's0');
  const ps = [e.run(), e.run(), e.run()];
  await e.pumpRefresh({ status: 200, body: { token: 'c-shared' } });
  const outs = await settleAll(ps, 'N concurrent');
  outs.forEach((o) => assert.equal(o.retried, true));
  assert.equal(e.calls.filter((t) => t === 'c-shared').length, 3);
  assert.equal(e.refreshes, 1);
});
test('late failure after settle', async () => {
  const e = env('c-old', 's0'); e.holdNextCall = true;
  const pa = e.run(), pb = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c1' } });
  e.releaseCall();
  const outs = await settleAll([pa, pb], 'late failure');
  assert.deepEqual(outs[0]!.result, ok()); assert.deepEqual(outs[1]!.result, ok());
  assert.equal(e.refreshes, 1);
});
test('A retry in flight when B late failure', async () => {
  const e = env('c-old', 's0'); e.holdNextCall = true;
  const pb = e.run(), pa = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c1' } });
  assert.deepEqual((await settle(pa, 'A retry a')).result, ok());
  e.releaseCall();
  assert.deepEqual((await settle(pb, 'A retry b')).result, ok());
  assert.equal(e.refreshes, 1);
});
test('call during in-flight refresh old token', async () => {
  const e = env('c-old', 's0');
  const pa = e.run();
  await flush();
  const pb = e.run();
  e.respond({ status: 200, body: { token: 'c1' } });
  await settleAll([pa, pb], 'in-flight');
  assert.equal(e.refreshes, 1);
});
test('failing refresh joiners then later refresh', async () => {
  const first = inv();
  let c = 'c-old', rc = 0;
  const { refresh } = createCsrfRefresher({ requestRefresh: () => { rc += 1; return { status: 503, body: {} }; }, onToken: (t) => { c = t; } });
  const ps = [0, 1, 2].map(() => runWithCsrfRetry({ call: async () => first, getToken: () => c, refresh }));
  const outs = await settleAll(ps, 'failing refresh joiners');
  for (const o of outs) assert.deepEqual(o, { result: first, retried: false, refreshFailure: 'unavailable' });
  assert.equal(rc, 1);
  const e2 = env('c-old', 's0');
  const p = e2.run();
  await e2.pumpRefresh({ status: 200, body: { token: 'c2' } });
  assert.equal((await settle(p, 'failing refresh later')).retried, true);
});
test('sequential fail refresh ok then fail again', async () => {
  const e = env('c-old', 's0');
  const p1 = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c1' } });
  await settle(p1, 'sequential p1');
  e.client = 'c-old';
  const p2 = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c2' } });
  assert.equal((await settle(p2, 'sequential p2')).retried, true);
  assert.equal(e.refreshes, 2);
});
test('changed-token retry CSRF_INVALID no refresh', async () => {
  let c = 'c-old', rc = 0;
  const o = await settle(runWithCsrfRetry({ call: async (t) => { if (t === 'c-old') c = 'c-new'; return inv(); }, getToken: () => c,
    refresh: async () => { rc += 1; return { ok: true }; } }), 'changed-token retry');
  assert.equal(o.retried, true); assert.equal(isCsrfInvalidResult(o.result), true); assert.equal(rc, 0);
});
test('getToken read after refresh', async () => {
  const seen: string[] = []; let c = 'c-old';
  const { refresh } = createCsrfRefresher({ requestRefresh: () => ({ status: 200, body: { token: 'c-new' } }), onToken: (t) => { c = t; } });
  await settle(runWithCsrfRetry({ call: async (t) => { seen.push(t); return inv(); }, getToken: () => c, refresh }), 'getToken read after refresh');
  assert.deepEqual(seen, ['c-old', 'c-new']);
});
test('call throws on first attempt', async () => {
  await assert.rejects(() => settle(runWithCsrfRetry({
    call: async () => { throw new Error('a'); }, getToken: () => 't', refresh: async () => ({ ok: true }),
  }), 'call throws first'), /a/);
});
test('call throws on retry', async () => {
  const e = env('c-old', 's0');
  const p = runWithCsrfRetry({ call: async (t) => (t === 'c-old' ? inv() : Promise.reject(new Error('b'))), getToken: () => e.client, refresh: e.refresh });
  await e.pumpRefresh({ status: 200, body: { token: 'c-new' } });
  await assert.rejects(() => settle(p, 'call throws on retry'), /b/);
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
] as const) {
  test(`predicate ${name}`, () => assert.equal(isCsrfInvalidResult(value), exp));
}
test('token marker absent on failed outcome', async () => {
  const mark = 'MARKER_NO_LEAK';
  const { refresh } = createCsrfRefresher({
    requestRefresh: () => Promise.reject(new Error(mark)),
    onToken: () => {},
  });
  const o = await settle(refresh(), 'token marker absent');
  assert.ok(!JSON.stringify(o).includes(mark));
});
test('characterization', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const code = readFileSync(join(dir, '../src/client/csrf-retry.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const t of ['console.', 'localStorage', 'sessionStorage', 'document', 'window', 'fetch(']) {
    assert.ok(!code.includes(t), t);
  }
});