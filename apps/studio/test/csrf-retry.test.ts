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
const inv = () => ({ ok: false as const, error: { code: 'CSRF_INVALID' as const } });
const ok = () => ({ ok: true as const, v: 1 });
type Rsp = { status: number; body: unknown };

/** Token at arrival; rotates on each refresh (csrf-issue-response.ts:82). forceInvalid: reject every token. */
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
  assert.equal((await e.run()).retried, false);
  assert.equal(e.refreshes, 0);
});
test('CSRF_INVALID then success', async () => {
  const e = env('c-old', 's0');
  const p = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c-new' } });
  assert.equal((await p).retried, true);
  assert.deepEqual(e.calls, ['c-old', 'c-new']);
});
test('CSRF_INVALID then CSRF_INVALID', async () => {
  const e = env('c-old', 's0'); e.forceInvalid = true;
  const p = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c-new' } });
  const o = await p;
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
    let n = 0;
    await runWithCsrfRetry({ call: async () => result, getToken: () => 't', refresh: async () => { n += 1; return { ok: true }; } });
    assert.equal(n, 0);
  });
}
async function assertFailedRefresh(req: () => Rsp | Promise<Rsp>, reason: string) {
  const first = inv();
  const ot: string[] = [];
  const { refresh } = createCsrfRefresher({ requestRefresh: req, onToken: (t) => ot.push(t) });
  const o = await runWithCsrfRetry({ call: async () => first, getToken: () => 'c-old', refresh });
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
  assert.deepEqual(await p, { result: first, retried: false, refreshFailure: 'session_revoked' });
  assert.equal(ot.length, 0);
});
for (const [label, fn, reason] of [
  ['503', () => ({ status: 503, body: {} }), 'unavailable'], ['201', () => ({ status: 201, body: { token: 'x' } }), 'unavailable'],
  ['no token', () => ({ status: 200, body: {} }), 'invalid_response'], ['empty token', () => ({ status: 200, body: { token: '' } }), 'invalid_response'],
  ['non-string token', () => ({ status: 200, body: { token: 1 } }), 'invalid_response'], ['array body', () => ({ status: 200, body: [] }), 'invalid_response'],
  ['null body', () => ({ status: 200, body: null }), 'invalid_response'],
] as const) {
  test(`refresh failure ${label}`, async () => assertFailedRefresh(fn, reason));
}
test('refresh rejected requestRefresh', async () => assertFailedRefresh(() => Promise.reject(new Error('rej')), 'unavailable'));
test('sync throw requestRefresh', async () => assertFailedRefresh(() => { throw new Error('sync'); }, 'unavailable'));
test('onToken throws then later refresh again', async () => {
  const first = inv();
  let c = 'c-old', n = 0;
  const { refresh } = createCsrfRefresher({
    requestRefresh: () => ({ status: 200, body: { token: n === 0 ? 'bad' : 'good' } }),
    onToken: (t) => { n += 1; if (t === 'bad') throw new Error('ot'); c = t; },
  });
  assert.deepEqual(await runWithCsrfRetry({ call: async () => first, getToken: () => c, refresh }),
    { result: first, retried: false, refreshFailure: 'unavailable' });
  await runWithCsrfRetry({ call: async () => inv(), getToken: () => c, refresh });
  assert.equal(n, 2);
});
test('N concurrent CSRF_INVALID single-flight', async () => {
  const e = env('c-old', 's0');
  const ps = [e.run(), e.run(), e.run()];
  await e.pumpRefresh({ status: 200, body: { token: 'c-shared' } });
  await Promise.all(ps);
  assert.equal(e.refreshes, 1);
});
test('late failure after settle', async () => {
  const e = env('c-old', 's0'); e.holdNextCall = true; const st = { a: false, b: false };
  const a = e.run().then((o) => { st.a = true; return o; }); const b = e.run().then((o) => { st.b = true; return o; });
  await e.pumpRefresh({ status: 200, body: { token: 'c1' } }); e.releaseCall(); await flush();
  assert.ok(st.a && st.b); const [oa, ob] = await Promise.all([a, b]);
  assert.deepEqual(oa.result, ok()); assert.deepEqual(ob.result, ok()); assert.equal(e.refreshes, 1);
});
test('A retry in flight when B late failure', async () => {
  const e = env('c-old', 's0'); e.holdNextCall = true; const st = { b: false };
  const b = e.run().then((o) => { st.b = true; return o; }); const a = e.run();
  await e.pumpRefresh({ status: 200, body: { token: 'c1' } }); assert.deepEqual((await a).result, ok());
  e.releaseCall(); await flush(); assert.ok(st.b); assert.deepEqual((await b).result, ok()); assert.equal(e.refreshes, 1);
});
test('call during in-flight refresh old token', async () => {
  const e = env('c-old', 's0'); const a = e.run(); await flush(); const b = e.run();
  e.respond({ status: 200, body: { token: 'c1' } }); await Promise.all([a, b]); assert.equal(e.refreshes, 1);
});
test('failing refresh joiners then later refresh', async () => {
  const first = inv();
  let c = 'c-old', rc = 0;
  const { refresh } = createCsrfRefresher({ requestRefresh: () => { rc += 1; return { status: 503, body: {} }; }, onToken: (t) => { c = t; } });
  const outs = await Promise.all([0, 1, 2].map(() => runWithCsrfRetry({ call: async () => first, getToken: () => c, refresh })));
  for (const o of outs) assert.deepEqual(o, { result: first, retried: false, refreshFailure: 'unavailable' });
  assert.equal(rc, 1); const e2 = env('c-old', 's0'); const p = e2.run();
  await e2.pumpRefresh({ status: 200, body: { token: 'c2' } }); assert.equal((await p).retried, true);
});
test('sequential fail refresh ok then fail again', async () => {
  const e = env('c-old', 's0'); const p1 = e.run(); await e.pumpRefresh({ status: 200, body: { token: 'c1' } }); await p1;
  e.client = 'c-old'; const p2 = e.run(); await e.pumpRefresh({ status: 200, body: { token: 'c2' } });
  assert.equal((await p2).retried, true); assert.equal(e.refreshes, 2);
});
test('changed-token retry CSRF_INVALID no refresh', async () => {
  let c = 'c-old', rc = 0;
  const o = await runWithCsrfRetry({ call: async (t) => { if (t === 'c-old') c = 'c-new'; return inv(); }, getToken: () => c,
    refresh: async () => { rc += 1; return { ok: true }; } });
  assert.equal(o.retried, true); assert.equal(isCsrfInvalidResult(o.result), true); assert.equal(rc, 0);
});
test('getToken read after refresh', async () => {
  const seen: string[] = []; let c = 'c-old';
  const { refresh } = createCsrfRefresher({ requestRefresh: () => ({ status: 200, body: { token: 'c-new' } }), onToken: (t) => { c = t; } });
  await runWithCsrfRetry({ call: async (t) => { seen.push(t); return inv(); }, getToken: () => c, refresh });
  assert.deepEqual(seen, ['c-old', 'c-new']);
});
test('call throws on first attempt', async () => assert.rejects(() => runWithCsrfRetry({
  call: async () => { throw new Error('a'); }, getToken: () => 't', refresh: async () => ({ ok: true }),
}), /a/));
test('call throws on retry', async () => {
  const e = env('c-old', 's0');
  const p = runWithCsrfRetry({ call: async (t) => (t === 'c-old' ? inv() : Promise.reject(new Error('b'))), getToken: () => e.client, refresh: e.refresh });
  await e.pumpRefresh({ status: 200, body: { token: 'c-new' } });
  await assert.rejects(p, /b/);
});
test('unawaited refresh onToken throw', async () => {
  const caught: unknown[] = [];
  const h = (err: unknown) => caught.push(err);
  process.on('unhandledRejection', h);
  const { refresh } = createCsrfRefresher({
    requestRefresh: () => ({ status: 200, body: { token: 't' } }),
    onToken: () => { throw new Error('ot'); },
  });
  void refresh(); await flush();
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
  const o = await refresh();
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