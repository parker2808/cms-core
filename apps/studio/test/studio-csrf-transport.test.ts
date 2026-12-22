import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createStudioCsrfTransport } from '../src/client/studio-csrf-transport.ts';

type Call = { url: string; init: RequestInit };
type Step = 'hang-headers' | 'hang-body' | 'reject' | { status: number; body?: unknown };

/** Fake fetch: each call consumes the next step (the last step repeats); records every call. */
function fakeFetch(steps: Step[]) {
  const calls: Call[] = [];
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)] ?? { status: 500 };
    if (step === 'hang-headers') return new Promise<Response>(() => {});
    if (step === 'reject') return Promise.reject(new TypeError('network down'));
    if (step === 'hang-body') return Promise.resolve(new Response(new ReadableStream({ start() {} }), { status: 200 }));
    return Promise.resolve(
      new Response(step.body === undefined ? null : JSON.stringify(step.body), { status: step.status }),
    );
  };
  return { fetch, calls };
}

/** Real-time bounded await: a promise still pending after ms fails the NAMED row instead of hanging. */
async function within<T>(p: Promise<T>, label: string, ms = 500): Promise<T> {
  const pending = Symbol('pending');
  const r = await Promise.race([p, new Promise<typeof pending>((res) => setTimeout(() => res(pending), ms))]);
  assert.notEqual(r, pending, `${label}: still pending after ${ms} ms`);
  return r as T;
}

const SHORT = 20;

test('prop token: getToken returns it and construction sends no request', () => {
  const f = fakeFetch([{ status: 500 }]);
  const t = createStudioCsrfTransport({ initialToken: 'prop', fetch: f.fetch });
  assert.equal(t.getToken(), 'prop');
  assert.equal(f.calls.length, 0);
});

test('empty or null prop token: getToken is null', () => {
  assert.equal(createStudioCsrfTransport({ initialToken: null, fetch: fakeFetch([]).fetch }).getToken(), null);
  assert.equal(createStudioCsrfTransport({ initialToken: '', fetch: fakeFetch([]).fetch }).getToken(), null);
});

test('refresh POST request init: method, credentials, cache, redirect, no CSRF header', async () => {
  const f = fakeFetch([{ status: 200, body: { token: 'tok-1' } }]);
  const t = createStudioCsrfTransport({ initialToken: null, fetch: f.fetch });
  await within(t.refresh(), 'refresh init');
  const [call] = f.calls;
  assert.ok(call);
  assert.equal(call.url, '/api/studio/session/csrf');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.credentials, 'same-origin');
  assert.equal(call.init.cache, 'no-store');
  assert.equal(call.init.redirect, 'error');
  assert.equal(new Headers(call.init.headers).has('x-studio-csrf'), false);
});

test('refresh 200 stores the new token; refresh 401 is session_revoked', async () => {
  const f = fakeFetch([{ status: 200, body: { token: 'new' } }, { status: 401 }]);
  const t = createStudioCsrfTransport({ initialToken: 'old', fetch: f.fetch });
  assert.deepEqual(await within(t.refresh(), 'refresh ok'), { ok: true });
  assert.equal(t.getToken(), 'new');
  assert.deepEqual(await within(t.refresh(), 'refresh 401'), { ok: false, reason: 'session_revoked' });
  assert.equal(t.getToken(), 'new');
});

test('refresh with a non-JSON 401 body still reads as session_revoked', async () => {
  const t = createStudioCsrfTransport({ initialToken: 'old', fetch: fakeFetch([{ status: 401 }]).fetch });
  assert.deepEqual(await within(t.refresh(), 'html 401'), { ok: false, reason: 'session_revoked' });
});

test('refresh 500 gives unavailable and keeps the old token', async () => {
  const t = createStudioCsrfTransport({ initialToken: 'old', fetch: fakeFetch([{ status: 500 }]).fetch });
  assert.deepEqual(await within(t.refresh(), 'refresh 500'), { ok: false, reason: 'unavailable' });
  assert.equal(t.getToken(), 'old');
});

test('refresh 200 with a malformed body gives invalid_response and keeps the old token', async () => {
  const t = createStudioCsrfTransport({ initialToken: 'old', fetch: fakeFetch([{ status: 200, body: { token: '' } }]).fetch });
  assert.deepEqual(await within(t.refresh(), 'bad refresh'), { ok: false, reason: 'invalid_response' });
  assert.equal(t.getToken(), 'old');
});

test('network rejection during refresh gives unavailable and is not retried', async () => {
  const f = fakeFetch(['reject']);
  const t = createStudioCsrfTransport({ initialToken: 'old', fetch: f.fetch });
  assert.deepEqual(await within(t.refresh(), 'reject'), { ok: false, reason: 'unavailable' });
  assert.equal(f.calls.length, 1);
});

test('hung refresh headers time out, concurrent waiters settle, and a later refresh recovers', async () => {
  const f = fakeFetch(['hang-headers', { status: 200, body: { token: 'after' } }]);
  const t = createStudioCsrfTransport({ initialToken: 'old', fetch: f.fetch, timeoutMs: SHORT });
  const waiters = await within(Promise.all([t.refresh(), t.refresh()]), 'hung refresh waiters');
  assert.deepEqual(waiters, [{ ok: false, reason: 'unavailable' }, { ok: false, reason: 'unavailable' }]);
  assert.equal(f.calls.length, 1);
  assert.equal(t.getToken(), 'old');
  assert.equal(f.calls[0]?.init.signal?.aborted, true);
  assert.deepEqual(await within(t.refresh(), 'recovery'), { ok: true });
  assert.equal(t.getToken(), 'after');
  assert.equal(f.calls.length, 2);
});

test('hung refresh body read times out to unavailable', async () => {
  const t = createStudioCsrfTransport({ initialToken: 'old', fetch: fakeFetch(['hang-body']).fetch, timeoutMs: SHORT });
  assert.deepEqual(await within(t.refresh(), 'hung body'), { ok: false, reason: 'unavailable' });
  assert.equal(t.getToken(), 'old');
});

test('source is memory-only: no storage, DOM or console access', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/client/studio-csrf-transport.ts', import.meta.url)), 'utf8');
  assert.doesNotMatch(src, /localStorage|sessionStorage|document\.|console\./);
});
