import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createStudioCsrfSession, type StudioMethod } from '../src/client/studio-csrf.ts';

type Call = { url: string; init: RequestInit };
type Reply = { status: number; body?: unknown } | 'reject' | 'hang';

/** Scripted fetch: each call consumes the next reply (the last repeats) and records the call. */
function scripted(replies: Reply[]) {
  const calls: Call[] = [];
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)] ?? { status: 500 };
    if (reply === 'reject') return Promise.reject(new TypeError('network down'));
    if (reply === 'hang') return abortable(init.signal);
    return Promise.resolve(new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status }));
  };
  return { fetch, calls };
}

/** A promise that rejects with AbortError when the signal aborts (or immediately if it already has). */
function abortable(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise((_, reject) => {
    const abort = () => reject(new DOMException('aborted', 'AbortError'));
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

/** Real-time bounded await: a promise still pending after ms fails the NAMED row instead of hanging. */
async function within<T>(p: Promise<T>, label: string, ms = 500): Promise<T> {
  const pending = Symbol('pending');
  const r = await Promise.race([p, new Promise<typeof pending>((res) => setTimeout(() => res(pending), ms))]);
  assert.notEqual(r, pending, `${label}: still pending after ${ms} ms`);
  return r as T;
}

const csrfHeader = (c: Call | undefined) => (c ? new Headers(c.init.headers).get('x-studio-csrf') : undefined);
const INVALID = { error: { code: 'CSRF_INVALID' } };
const TOKEN = (token: string) => ({ token });
const PATH = '/api/studio/projects/p1' as const;

test('write methods send the token header; GET never does, even with a token', async () => {
  const f = scripted([{ status: 200, body: { ok: true } }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) await within(s.apiFetch(PATH, { method }), method);
  await within(s.apiFetch(PATH, { method: 'GET' }), 'GET');
  assert.deepEqual(f.calls.slice(0, 4).map((c) => c.init.method), ['POST', 'PUT', 'PATCH', 'DELETE']);
  assert.deepEqual(f.calls.slice(0, 4).map(csrfHeader), ['tok', 'tok', 'tok', 'tok']);
  assert.equal(csrfHeader(f.calls[4]), null);
  assert.equal(f.calls[4]?.init.method, 'GET');
});

// S5 U2: the publish request sends its Idempotency-Key header; the CSRF header and the content type are still written here.
test('idempotency key: a write sends the key with the token; a GET never does', async () => {
  const f = scripted([{ status: 201, body: { id: 'rel', seq: 1 } }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  const key = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await within(s.apiFetch('/api/studio/releases', { method: 'POST', json: { draftSetChecksum: 'c' }, headers: { 'Idempotency-Key': key } }), 'post');
  const headers = new Headers(f.calls[0]?.init.headers);
  assert.equal(headers.get('idempotency-key'), key);
  assert.equal(headers.get('x-studio-csrf'), 'tok');
  assert.equal(headers.get('content-type'), 'application/json');
  await within(s.apiFetch(PATH, { method: 'GET' }), 'get');
  assert.equal(new Headers(f.calls[1]?.init.headers).get('idempotency-key'), null);
});

test('method is case-folded: lowercase post sends the token as POST, lowercase get sends none', async () => {
  const f = scripted([{ status: 200, body: { ok: true } }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  await within(s.apiFetch(PATH, { method: 'post' as unknown as StudioMethod }), 'post');
  await within(s.apiFetch(PATH, { method: 'get' as unknown as StudioMethod }), 'get');
  assert.equal(f.calls[0]?.init.method, 'POST');
  assert.equal(csrfHeader(f.calls[0]), 'tok');
  assert.equal(f.calls[1]?.init.method, 'GET');
  assert.equal(csrfHeader(f.calls[1]), null);
});

test('method allowlist: TRACE throws TypeError with zero fetches', async () => {
  const f = scripted([{ status: 200 }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  await assert.rejects(s.apiFetch(PATH, { method: 'TRACE' as unknown as StudioMethod }), TypeError);
  assert.equal(f.calls.length, 0);
});

test('init flags: same-origin credentials, redirect error, caller signal, JSON body with content-type', async () => {
  const f = scripted([{ status: 200, body: { ok: true } }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  const signal = new AbortController().signal;
  await within(s.apiFetch(PATH, { method: 'POST', json: { a: 1 }, signal }), 'flags');
  const init = f.calls[0]?.init;
  assert.equal(f.calls[0]?.url, PATH);
  assert.equal(init?.credentials, 'same-origin');
  assert.equal(init?.redirect, 'error');
  assert.equal(init?.signal, signal);
  assert.equal(init?.body, '{"a":1}');
  assert.equal(new Headers(init?.headers).get('content-type'), 'application/json');
});

test('GET with json throws before any request', async () => {
  const f = scripted([{ status: 200 }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  await assert.rejects(s.apiFetch(PATH, { method: 'GET', json: {} }), TypeError);
  assert.equal(f.calls.length, 0);
});

test('path guard: escaping or non-plain paths throw TypeError with zero fetches', async () => {
  const bad: string[] = [
    '/api/studio/../auth/x',
    '/api/studio/%2e%2e/auth/x',
    '/api/studio/\tx',
    '/api/studio/..\\auth\\x',
    '//evil.example/api/studio/x',
    'https://evil.example/api/studio/x',
    '/api/auth/session',
    '/api/studio/a b',
    '/api/studio/é',
  ];
  for (const path of bad) {
    const f = scripted([{ status: 200 }]);
    const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
    const p = path as `/api/studio/${string}`;
    await assert.rejects(s.apiFetch(p, { method: 'POST' }), TypeError, path);
    await assert.rejects(s.apiFetch(p), TypeError, `GET ${path}`);
    assert.equal(f.calls.length, 0, path);
  }
});

test('path guard: a plain path with a query or fragment is sent unchanged', async () => {
  const f = scripted([{ status: 200, body: { ok: true } }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  await within(s.apiFetch('/api/studio/list?limit=5#top'), 'query');
  assert.equal(f.calls[0]?.url, '/api/studio/list?limit=5#top');
});

test('adapter: a 409 keeps the server reason (busy, stale, project_archived); a body without one keeps the old shape', async () => {
  const busy = scripted([{ status: 409, body: { error: { code: 'CONFLICT', reason: 'busy' } } }]);
  const s1 = createStudioCsrfSession({ initialToken: null, fetch: busy.fetch });
  assert.deepEqual(await within(s1.apiFetch(PATH), 'busy'), { ok: false, error: { code: 'CONFLICT', status: 409, reason: 'busy' } });
  const plain = scripted([{ status: 409, body: { error: { code: 'CONFLICT' } } }]);
  const s2 = createStudioCsrfSession({ initialToken: null, fetch: plain.fetch });
  assert.deepEqual(await within(s2.apiFetch(PATH), 'plain'), { ok: false, error: { code: 'CONFLICT', status: 409 } });
});

test('adapter: 2xx JSON is data even when the body has an error field', async () => {
  const f = scripted([{ status: 200, body: { error: { code: 'X' } } }]);
  const s = createStudioCsrfSession({ initialToken: null, fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH), 'data'), { ok: true, data: { error: { code: 'X' } } });
});

test('adapter: 2xx without JSON is INVALID_RESPONSE; non-2xx error code keeps status', async () => {
  const unparsable = scripted([{ status: 200 }]);
  const s1 = createStudioCsrfSession({ initialToken: null, fetch: unparsable.fetch });
  assert.deepEqual(await within(s1.apiFetch(PATH), 'bad 2xx'), { ok: false, error: { code: 'INVALID_RESPONSE' } });
  const notFound = scripted([{ status: 404, body: { error: { code: 'NOT_FOUND' } } }]);
  const s2 = createStudioCsrfSession({ initialToken: null, fetch: notFound.fetch });
  assert.deepEqual(await within(s2.apiFetch(PATH), '404'), { ok: false, error: { code: 'NOT_FOUND', status: 404 } });
});

test('adapter: non-2xx without an error code is UNAVAILABLE with status', async () => {
  const f = scripted([{ status: 500 }]);
  const s = createStudioCsrfSession({ initialToken: null, fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH), '500'), { ok: false, error: { code: 'UNAVAILABLE', status: 500 } });
});

test('adapter: a non-string error code is not passed through; non-2xx gives UNAVAILABLE', async () => {
  const f = scripted([{ status: 400, body: { error: { code: 5 } } }]);
  const s = createStudioCsrfSession({ initialToken: null, fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH), 'code 5'), { ok: false, error: { code: 'UNAVAILABLE', status: 400 } });
});

test('adapter: any 2xx status with JSON is ok, not only 200', async () => {
  const f = scripted([{ status: 201, body: { id: 7 } }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH, { method: 'POST' }), '201'), { ok: true, data: { id: 7 } });
});

test('body read: a non-SyntaxError rejection from json() rejects apiFetch after exactly one write', async () => {
  const calls: Call[] = [];
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    return Promise.resolve(Object.assign(new Response(null, { status: 200 }), { json: () => Promise.reject(new TypeError('body read failed')) }));
  };
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch });
  await assert.rejects(within(s.apiFetch(PATH, { method: 'POST' }), 'body read'), TypeError);
  assert.equal(calls.length, 1);
});

test('adapter: CSRF_INVALID on a non-403 status is UNAVAILABLE and the write is not replayed', async () => {
  const f = scripted([{ status: 400, body: INVALID }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH, { method: 'POST' }), '400 csrf'), {
    ok: false,
    error: { code: 'UNAVAILABLE', status: 400 },
  });
  assert.equal(f.calls.length, 1);
});

test('retry: 403 CSRF_INVALID refreshes once and replays an identical body with the new token', async () => {
  const f = scripted([{ status: 403, body: INVALID }, { status: 200, body: TOKEN('new') }, { status: 200, body: { ok: 1 } }]);
  const s = createStudioCsrfSession({ initialToken: 'old', fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH, { method: 'POST', json: { n: 2 } }), 'retry'), { ok: true, data: { ok: 1 } });
  assert.deepEqual(f.calls.map(csrfHeader), ['old', null, 'new']);
  assert.deepEqual(f.calls.map((c) => c.init.method), ['POST', 'POST', 'POST']);
  assert.equal(f.calls[2]?.init.body, f.calls[0]?.init.body);
});

test('body is stringified once and the same string is replayed', async () => {
  let stringified = 0;
  const json = { toJSON: () => (stringified += 1, { n: 2 }) };
  const f = scripted([{ status: 403, body: INVALID }, { status: 200, body: TOKEN('new') }, { status: 200, body: {} }]);
  const s = createStudioCsrfSession({ initialToken: 'old', fetch: f.fetch });
  await within(s.apiFetch(PATH, { method: 'POST', json }), 'once');
  assert.equal(stringified, 1);
  assert.equal(f.calls[2]?.init.body, '{"n":2}');
});

test('a second CSRF_INVALID after the retry is returned as is', async () => {
  const f = scripted([{ status: 403, body: INVALID }, { status: 200, body: TOKEN('new') }, { status: 403, body: INVALID }]);
  const s = createStudioCsrfSession({ initialToken: 'old', fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH, { method: 'POST' }), 'second 403'), {
    ok: false,
    error: { code: 'CSRF_INVALID', status: 403 },
  });
  assert.equal(f.calls.length, 3);
});

test('refresh 401 maps to UNAUTHORIZED with refreshFailure session_revoked and no retry', async () => {
  const f = scripted([{ status: 403, body: INVALID }, { status: 401 }]);
  const s = createStudioCsrfSession({ initialToken: 'old', fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH, { method: 'POST' }), 'revoked'), {
    ok: false,
    error: { code: 'UNAUTHORIZED' },
    refreshFailure: 'session_revoked',
  });
  assert.equal(f.calls.length, 2);
});

test('other refresh failures keep CSRF_INVALID and carry refreshFailure', async () => {
  const f = scripted([{ status: 403, body: INVALID }, { status: 500 }]);
  const s = createStudioCsrfSession({ initialToken: 'old', fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH, { method: 'POST' }), 'refresh 500'), {
    ok: false,
    error: { code: 'CSRF_INVALID', status: 403 },
    refreshFailure: 'unavailable',
  });
  assert.equal(f.calls.length, 2);
});

test('no token: bootstrap GET then the write with the issued token', async () => {
  const f = scripted([{ status: 200, body: TOKEN('t1') }, { status: 200, body: { ok: true } }]);
  const s = createStudioCsrfSession({ initialToken: null, fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH, { method: 'POST' }), 'bootstrap'), { ok: true, data: { ok: true } });
  assert.deepEqual(f.calls.map((c) => c.init.method), ['GET', 'POST']);
  assert.deepEqual(f.calls.map(csrfHeader), [null, 't1']);
});

test('failed bootstrap sends no write and maps 401 to UNAUTHORIZED, other statuses to UNAVAILABLE', async () => {
  const revoked = scripted([{ status: 401 }]);
  const s1 = createStudioCsrfSession({ initialToken: null, fetch: revoked.fetch });
  assert.deepEqual(await within(s1.apiFetch(PATH, { method: 'POST' }), 'boot 401'), { ok: false, error: { code: 'UNAUTHORIZED' } });
  assert.deepEqual(revoked.calls.map((c) => c.init.method), ['GET']);
  const down = scripted([{ status: 500 }]);
  const s2 = createStudioCsrfSession({ initialToken: null, fetch: down.fetch });
  assert.deepEqual(await within(s2.apiFetch(PATH, { method: 'PUT' }), 'boot 500'), { ok: false, error: { code: 'UNAVAILABLE' } });
  assert.deepEqual(down.calls.map((c) => c.init.method), ['GET']);
});

test('bootstrap 403 CSRF_INVALID refreshes, then the write uses the new token', async () => {
  const f = scripted([{ status: 403, body: INVALID }, { status: 200, body: TOKEN('r1') }, { status: 200, body: {} }]);
  const s = createStudioCsrfSession({ initialToken: null, fetch: f.fetch });
  assert.deepEqual(await within(s.apiFetch(PATH, { method: 'DELETE' }), 'boot refresh'), { ok: true, data: {} });
  assert.deepEqual(f.calls.map(csrfHeader), [null, null, 'r1']);
});

test('network rejection on a write rejects and is not retried', async () => {
  const f = scripted(['reject']);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  await assert.rejects(within(s.apiFetch(PATH, { method: 'POST' }), 'reject'), TypeError);
  assert.equal(f.calls.length, 1);
});

test('caller abort: the refresh gets no caller signal and still finishes; the replay is aborted', async () => {
  const calls: Call[] = [];
  let release: (r: Response) => void = () => {};
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    if (calls.length === 1) return Promise.resolve(new Response(JSON.stringify(INVALID), { status: 403 }));
    if (calls.length === 2) return new Promise<Response>((res) => { release = res; });
    return abortable(init.signal);
  };
  const s = createStudioCsrfSession({ initialToken: 'old', fetch });
  const caller = new AbortController();
  const pending = s.apiFetch(PATH, { method: 'POST', signal: caller.signal });
  await within(new Promise((r) => setTimeout(r, 5)), 'settle');
  caller.abort();
  release(new Response(JSON.stringify(TOKEN('new')), { status: 200 }));
  await assert.rejects(within(pending, 'abort'), { name: 'AbortError' });
  assert.equal(calls[0]?.init.signal, caller.signal);
  assert.notEqual(calls[1]?.init.signal, caller.signal);
  assert.equal(csrfHeader(calls[2]), 'new');
});

// F2b: runAction (Server Action envelope, same retry and revoke mapping as apiFetch)
type ActionCall = { csrf: string; input: unknown };
const OK = { ok: true, data: { id: 1 } };
const ACTION_INVALID = { ok: false, error: { code: 'CSRF_INVALID' } };

/** Scripted Server Action: each call consumes the next reply (the last repeats) and records token and input. */
function recorder(replies: unknown[]) {
  const calls: ActionCall[] = [];
  const action = (csrf: string, input: unknown): Promise<unknown> => {
    calls.push({ csrf, input });
    return Promise.resolve(replies[Math.min(calls.length - 1, replies.length - 1)]);
  };
  return { action, calls };
}

test('runAction: the action gets the current token first and the same input reference', async () => {
  const f = scripted([{ status: 200 }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  const a = recorder([OK]);
  const input = { name: 'x' };
  assert.deepEqual(await within(s.runAction(a.action, input), 'action'), OK);
  assert.deepEqual(a.calls, [{ csrf: 'tok', input }]);
  assert.equal(a.calls[0]?.input, input);
  assert.equal(f.calls.length, 0);
});

test('runAction: no token bootstraps once, then the action gets the issued token', async () => {
  const f = scripted([{ status: 200, body: TOKEN('issued') }]);
  const s = createStudioCsrfSession({ initialToken: null, fetch: f.fetch });
  const a = recorder([OK]);
  await within(s.runAction(a.action, 1), 'bootstrap');
  assert.deepEqual(f.calls.map((c) => c.init.method), ['GET']);
  assert.deepEqual(a.calls.map((c) => c.csrf), ['issued']);
});

test('runAction: a failed bootstrap never calls the action; 401 is UNAUTHORIZED', async () => {
  const f = scripted([{ status: 401 }]);
  const s = createStudioCsrfSession({ initialToken: null, fetch: f.fetch });
  const a = recorder([OK]);
  assert.deepEqual(await within(s.runAction(a.action, 1), 'fail'), { ok: false, error: { code: 'UNAUTHORIZED' } });
  assert.equal(a.calls.length, 0);
});

test('runAction: CSRF_INVALID refreshes once and replays the same input with the new token', async () => {
  const f = scripted([{ status: 200, body: TOKEN('new') }]);
  const s = createStudioCsrfSession({ initialToken: 'old', fetch: f.fetch });
  const a = recorder([ACTION_INVALID, OK]);
  const input = { n: 1 };
  assert.deepEqual(await within(s.runAction(a.action, input), 'retry'), OK);
  assert.deepEqual(a.calls.map((c) => c.csrf), ['old', 'new']);
  assert.equal(a.calls[1]?.input, input);
  assert.deepEqual(f.calls.map((c) => c.init.method), ['POST']);
});

test('runAction: a second CSRF_INVALID is returned as is after one replay', async () => {
  const f = scripted([{ status: 200, body: TOKEN('new') }]);
  const s = createStudioCsrfSession({ initialToken: 'old', fetch: f.fetch });
  const a = recorder([ACTION_INVALID, ACTION_INVALID]);
  assert.deepEqual(await within(s.runAction(a.action, 1), 'second'), ACTION_INVALID);
  assert.equal(a.calls.length, 2);
});

test('runAction: refresh 401 is UNAUTHORIZED with session_revoked and the action is not replayed', async () => {
  const f = scripted([{ status: 401 }]);
  const s = createStudioCsrfSession({ initialToken: 'old', fetch: f.fetch });
  const a = recorder([ACTION_INVALID, OK]);
  assert.deepEqual(await within(s.runAction(a.action, 1), 'revoked'), {
    ok: false,
    error: { code: 'UNAUTHORIZED' },
    refreshFailure: 'session_revoked',
  });
  assert.equal(a.calls.length, 1);
});

test('runAction: other refresh failures keep CSRF_INVALID and carry refreshFailure', async () => {
  const f = scripted([{ status: 500 }]);
  const s = createStudioCsrfSession({ initialToken: 'old', fetch: f.fetch });
  const a = recorder([ACTION_INVALID]);
  assert.deepEqual(await within(s.runAction(a.action, 1), 'unavailable'), {
    ok: false,
    error: { code: 'CSRF_INVALID' },
    refreshFailure: 'unavailable',
  });
  assert.equal(a.calls.length, 1);
});

test('runAction: malformed results are INVALID_RESPONSE; success without data is ok; requestId is kept', async () => {
  const INVALID = { ok: false, error: { code: 'INVALID_RESPONSE' } };
  const cases: [unknown, unknown][] = [
    [undefined, INVALID],
    ['text', INVALID],
    [null, INVALID],
    [{ ok: 'yes', data: 1 }, INVALID],
    [{ ok: false }, INVALID],
    [{ ok: false, error: { code: 5 } }, INVALID],
    [{ ok: true }, { ok: true, data: undefined }],
    [{ ok: false, error: { code: 'NOPE', requestId: 'r9' } }, { ok: false, error: { code: 'NOPE', requestId: 'r9' } }],
  ];
  for (const [value, expected] of cases) {
    const f = scripted([{ status: 200 }]);
    const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
    const a = recorder([value]);
    assert.deepEqual(await within(s.runAction(a.action, 1), 'malformed'), expected, JSON.stringify(value));
    assert.equal(a.calls.length, 1, 'malformed result is not retried');
  }
});

test('runAction: a thrown action rejects with no retry and no refresh', async () => {
  const f = scripted([{ status: 200, body: TOKEN('x') }]);
  const s = createStudioCsrfSession({ initialToken: 'tok', fetch: f.fetch });
  let calls = 0;
  const action = (): Promise<never> => { calls += 1; return Promise.reject(new Error('boom')); };
  await assert.rejects(within(s.runAction(action, 1), 'throw'), /boom/);
  assert.equal(calls, 1);
  assert.equal(f.calls.length, 0);
});
