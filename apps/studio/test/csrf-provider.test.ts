import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createElement, Fragment, type ReactElement, type ReactNode, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { CsrfProvider, useAction, useApiFetch } from '../src/client/csrf-provider.ts';
import type { StudioClientResult } from '../src/client/studio-csrf.ts';

type Hooks = {
  api: ReturnType<typeof useApiFetch>;
  act: (input: number) => Promise<StudioClientResult<unknown>>;
};

const captured: Hooks[] = [];

/** Captures both hooks during render; the caller invokes them after render. */
const Probe = () => {
  const api = useApiFetch();
  const act = useAction<number, unknown>(async (csrf, input) => ({ ok: true, data: { csrf, input } }));
  captured.push({ api, act });
  return null;
};

/** Renders one provider per token, siblings, and returns the captured hooks in order. */
function mount(...tokens: (string | null)[]): Hooks[] {
  captured.length = 0;
  const providers: ReactNode[] = tokens.map((initialToken) => createElement(CsrfProvider, { initialToken }, createElement(Probe)));
  renderToStaticMarkup(createElement(Fragment, null, ...providers));
  return [...captured];
}

/** Replaces globalThis.fetch for one test; every call records its this value and the request. */
async function withStubFetch(run: (seen: { thisValues: unknown[]; headers: (string | null)[] }) => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  const seen: { thisValues: unknown[]; headers: (string | null)[] } = { thisValues: [], headers: [] };
  const stub = async function (this: unknown, _url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    seen.thisValues.push(this);
    seen.headers.push(new Headers(init?.headers).get('x-studio-csrf'));
    return new Response(JSON.stringify({ token: 'issued' }), { status: 200 });
  };
  globalThis.fetch = stub;
  try {
    await run(seen);
  } finally {
    globalThis.fetch = original;
  }
}

test('hooks outside CsrfProvider throw a named error', () => {
  const Bare = () => { useApiFetch(); return null; };
  assert.throws(() => renderToStaticMarkup(createElement(Bare)), /useApiFetch must be used inside CsrfProvider/);
  const BareAction = () => { useAction(async () => ({ ok: true, data: 1 })); return null; };
  assert.throws(() => renderToStaticMarkup(createElement(BareAction)), /useAction must be used inside CsrfProvider/);
});

test('provider: apiFetch and useAction use the initial token, and fetch is called as a method on globalThis', async () => {
  await withStubFetch(async (seen) => {
    const [h] = mount('tok');
    assert.ok(h);
    const write = await h.api('/api/studio/projects/p1', { method: 'POST' });
    assert.equal(write.ok, true);
    assert.deepEqual(await h.act(7), { ok: true, data: { csrf: 'tok', input: 7 } });
    assert.deepEqual(seen.headers, ['tok']);
    assert.ok(seen.thisValues.length > 0 && seen.thisValues.every((t) => t === globalThis), 'fetch this must be globalThis');
  });
});

test('provider: no initial token bootstraps through fetch with this as globalThis, then the action gets the issued token', async () => {
  await withStubFetch(async (seen) => {
    const [h] = mount(null);
    assert.ok(h);
    assert.deepEqual(await h.act(1), { ok: true, data: { csrf: 'issued', input: 1 } });
    assert.equal(seen.thisValues.length, 1);
    assert.ok(seen.thisValues.every((t) => t === globalThis), 'bootstrap fetch this must be globalThis');
  });
});

test('provider: two providers keep separate tokens', async () => {
  await withStubFetch(async () => {
    const [a, b] = mount('token-a', 'token-b');
    assert.ok(a && b);
    assert.deepEqual(await a.act(1), { ok: true, data: { csrf: 'token-a', input: 1 } });
    assert.deepEqual(await b.act(2), { ok: true, data: { csrf: 'token-b', input: 2 } });
  });
});

test('provider: the initial token is absent from the provider render output', () => {
  const markup = renderToStaticMarkup(createElement(CsrfProvider, { initialToken: 'SECRET-TOKEN-VALUE' }, 'child'));
  assert.equal(markup, 'child');
  assert.ok(!markup.includes('SECRET-TOKEN-VALUE'));
});

test('source characterization: no console, storage or document use in the client files', () => {
  for (const file of ['../src/client/csrf-provider.ts', '../src/client/studio-csrf.ts']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const banned of ['console', 'localStorage', 'sessionStorage', 'document']) {
      assert.ok(!source.includes(banned), `${file} must not mention ${banned}`);
    }
  }
});

test('provider: the session object survives a render-phase rerender of its owner', () => {
  const values: unknown[] = [];
  function Rerender() {
    const [phase, setPhase] = useState(0);
    const element = CsrfProvider({ initialToken: 'tok' }) as ReactElement<{ value: unknown }>;
    values.push(element.props.value);
    if (phase === 0) setPhase(1);
    return null;
  }
  renderToStaticMarkup(createElement(Rerender));
  assert.equal(values.length, 2, 'the owner must render twice');
  assert.ok(values[0] !== null && values[0] === values[1], 'context session must be the same object after a rerender');
});

test('useAction: returned function identity is stable across rerenders with the same action', () => {
  const stable = async (_csrf: string, input: number) => ({ ok: true as const, data: input });
  const identities: unknown[] = [];
  function Probe2() {
    const [phase, setPhase] = useState(0);
    identities.push(useAction<number, number>(stable));
    if (phase === 0) setPhase(1);
    return null;
  }
  renderToStaticMarkup(createElement(CsrfProvider, { initialToken: 'tok' }, createElement(Probe2)));
  assert.equal(identities.length, 2, 'the consumer must render twice');
  assert.ok(identities[0] !== undefined && identities[0] === identities[1], 'useAction identity must be stable');
});
