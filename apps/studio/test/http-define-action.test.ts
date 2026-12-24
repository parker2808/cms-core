import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { defineAction } from '../src/server/http/define-action.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { actionHeaders, HTTP_TEST_ORIGIN, seedSession } from './http-test-helpers.ts';

const BASE = new Date('2026-03-04T00:00:00.000Z');
const inputSchema = z.object({ note: z.string().min(1) }).strict();

test('defineAction mirrors route CSRF and validation', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const action = defineAction(
    {
      action: 'settings.manage',
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async ({ input }) => ({ echo: input.note }),
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const ok = (await action(owner.csrf, { note: 'hi' })) as {
    ok: boolean;
    data?: { echo: string };
  };
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data, { echo: 'hi' });

  const bad = (await action('wrong', { note: 'hi' })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(bad.ok, false);
  assert.equal(bad.error?.code, 'CSRF_INVALID');
});

test('defineAction FormData _csrf path', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const form = new FormData();
  form.set('_csrf', owner.csrf);
  form.set('input', JSON.stringify({ note: 'form' }));
  const action = defineAction(
    {
      action: 'settings.manage',
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async ({ input }) => input,
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const result = (await action(form)) as { ok: boolean; data?: { note: string } };
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { note: 'form' });
});

test('defineAction FormData plain fields omit _csrf from parse input', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const form = new FormData();
  form.set('_csrf', owner.csrf);
  form.set('note', 'plain');
  const action = defineAction(
    {
      action: 'settings.manage',
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async ({ input }) => input,
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const result = (await action(form)) as { ok: boolean; data?: { note: string } };
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { note: 'plain' });
});

test('defineAction FormData rejects unknown extra field with 422', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const form = new FormData();
  form.set('_csrf', owner.csrf);
  form.set('note', 'ok');
  form.set('extra', 'nope');
  const action = defineAction(
    {
      action: 'settings.manage',
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const result = (await action(form)) as { ok: boolean; error?: { code: string } };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'VALIDATION_ERROR');
});

async function runForm(build: (csrf: string) => FormData, schema: z.ZodType = inputSchema) {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const seen: { called: boolean; input?: unknown } = { called: false };
  const action = defineAction(
    {
      action: 'settings.manage',
      input: schema,
      resolveResource: () => ({}),
      handler: async ({ input }) => {
        seen.called = true;
        seen.input = input;
        return input;
      },
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const result = (await action(build(owner.csrf))) as { ok: boolean; error?: { code: string } };
  return { code: result.error?.code ?? 'OK', called: seen.called, input: seen.input };
}

test('defineAction FormData rejects File, duplicate and __proto__ fields', async () => {
  const cases: Array<[string, (csrf: string) => FormData]> = [
    ['File beside plain field', (csrf) => {
      const f = new FormData();
      f.set('_csrf', csrf);
      f.set('note', 'ok');
      f.set('file', new File(['x'], 'a.txt'));
      return f;
    }],
    ['File as input', (csrf) => {
      const f = new FormData();
      f.set('_csrf', csrf);
      f.set('input', new File(['{"note":"ok"}'], 'i.json'));
      return f;
    }],
    ['input JSON plus extra field', (csrf) => {
      const f = new FormData();
      f.set('_csrf', csrf);
      f.set('input', JSON.stringify({ note: 'ok' }));
      f.set('extra', 'nope');
      return f;
    }],
    ['duplicate plain field', (csrf) => {
      const f = new FormData();
      f.set('_csrf', csrf);
      f.append('note', 'a');
      f.append('note', 'b');
      return f;
    }],
    ['duplicate input', (csrf) => {
      const f = new FormData();
      f.set('_csrf', csrf);
      f.append('input', JSON.stringify({ note: 'a' }));
      f.append('input', JSON.stringify({ note: 'b' }));
      return f;
    }],
    ['duplicate _csrf', (csrf) => {
      const f = new FormData();
      f.append('_csrf', csrf);
      f.append('_csrf', csrf);
      f.set('note', 'ok');
      return f;
    }],
    ['__proto__ field', (csrf) => {
      const f = new FormData();
      f.set('_csrf', csrf);
      f.set('note', 'ok');
      f.set('__proto__', 'x');
      return f;
    }],
    ['File under $ACTION_ prefix', (csrf) => {
      const f = new FormData();
      f.set('_csrf', csrf);
      f.set('note', 'ok');
      f.set('$ACTION_1:0', new File(['x'], 'a.txt'));
      return f;
    }],
  ];
  for (const [name, build] of cases) {
    const run = await runForm(build);
    assert.equal(run.code, 'VALIDATION_ERROR', name);
    assert.equal(run.called, false, name);
  }
});

test('defineAction FormData CSRF failure wins over invalid form shape', async () => {
  const withFile = await runForm(() => {
    const f = new FormData();
    f.set('_csrf', 'wrong');
    f.set('note', 'ok');
    f.set('file', new File(['x'], 'a.txt'));
    return f;
  });
  assert.equal(withFile.code, 'CSRF_INVALID');
  assert.equal(withFile.called, false);

  const malformedInput = await runForm(() => {
    const f = new FormData();
    f.set('_csrf', 'wrong');
    f.set('input', '{not json');
    f.set('extra', 'nope');
    return f;
  });
  assert.equal(malformedInput.code, 'CSRF_INVALID');
  assert.equal(malformedInput.called, false);
});

test('defineAction FormData ignores Next $ACTION_ keys in plain and input forms', async () => {
  const plain = await runForm((csrf) => {
    const f = new FormData();
    f.set('_csrf', csrf);
    f.set('note', 'ok');
    f.set('$ACTION_REF_1', '');
    f.set('$ACTION_1:0', '[]');
    f.set('$ACTION_KEY', 'k');
    return f;
  });
  assert.equal(plain.code, 'OK');
  assert.deepEqual(plain.input, { note: 'ok' });

  const json = await runForm((csrf) => {
    const f = new FormData();
    f.set('_csrf', csrf);
    f.set('input', JSON.stringify({ note: 'ok' }));
    f.set('$ACTION_REF_1', '');
    f.set('$ACTION_KEY', 'k');
    return f;
  });
  assert.equal(json.code, 'OK');
  assert.deepEqual(json.input, { note: 'ok' });
});

test('defineAction FormData accepts constructor and toString as first field names', async () => {
  const schema = z.object({ constructor: z.string(), toString: z.string() }).strict();
  const run = await runForm((csrf) => {
    const f = new FormData();
    f.set('_csrf', csrf);
    f.set('constructor', 'a');
    f.set('toString', 'b');
    return f;
  }, schema);
  assert.equal(run.code, 'OK');
  assert.deepEqual(run.input, { constructor: 'a', toString: 'b' });
});

async function clientIpSeenByAction(
  extra: Record<string, string>,
  vercel: string | undefined,
): Promise<string | null | undefined> {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const seen: { ip?: string | null } = {};
  const action = defineAction(
    {
      action: 'settings.manage',
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async ({ clientIp }) => {
        seen.ip = clientIp;
        return {};
      },
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf, extra),
    },
  );
  const saved = process.env.VERCEL;
  try {
    if (vercel === undefined) {
      delete process.env.VERCEL;
    } else {
      process.env.VERCEL = vercel;
    }
    const result = (await action(owner.csrf, { note: 'ip' })) as { ok: boolean };
    assert.equal(result.ok, true);
  } finally {
    if (saved === undefined) {
      delete process.env.VERCEL;
    } else {
      process.env.VERCEL = saved;
    }
  }
  return seen.ip;
}

test('defineAction ctx.clientIp reads only the trusted Vercel header (S2g PR9, P2-R54)', async () => {
  const spoofed = { 'x-forwarded-for': '198.51.100.7', 'x-real-ip': '198.51.100.8' };
  assert.equal(
    await clientIpSeenByAction({ ...spoofed, 'x-vercel-forwarded-for': '203.0.113.9' }, '1'),
    '203.0.113.9',
  );
  assert.equal(await clientIpSeenByAction(spoofed, '1'), null);
  assert.equal(
    await clientIpSeenByAction({ 'x-vercel-forwarded-for': '203.0.113.9' }, undefined),
    null,
  );
  assert.equal(
    await clientIpSeenByAction({ 'x-vercel-forwarded-for': '203.0.113.9, 198.51.100.7' }, '1'),
    null,
  );
});