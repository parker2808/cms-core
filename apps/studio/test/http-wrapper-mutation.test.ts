import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

import { CSRF_HEADER } from '../src/server/http/csrf-verify.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { copyAuthMutationTree, createStudioLintSandbox } from './auth-temp-sandbox.ts';
import {
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
  sessionCookie,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-05T00:00:00.000Z');
const routeInput = studioRouteInputSchema(z.object({ ping: z.string() }).strict());

async function postWithoutCsrfStatus(sandboxDir: string): Promise<number> {
  const href = `${pathToFileURL(join(sandboxDir, 'src/server/http/define-route.ts')).href}?m=${Date.now()}`;
  const { defineRoute: defineRouteMutant } = (await import(href)) as typeof import('../src/server/http/define-route.ts');
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const route = defineRouteMutant(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: routeInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
      method: 'POST',
      headers: {
        origin: HTTP_TEST_ORIGIN,
        cookie: sessionCookie(owner.plain),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  return response.status;
}

function patchDefineRoute(sandboxDir: string, from: string, to: string) {
  const abs = join(sandboxDir, 'src/server/http/define-route.ts');
  const source = readFileSync(abs, 'utf8');
  if (!source.includes(from)) throw new Error(`anchor missing: ${from.slice(0, 40)}`);
  writeFileSync(abs, source.replace(from, to));
}

async function productionRouteCsrfDenied(): Promise<number> {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: routeInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
      method: 'POST',
      headers: {
        origin: HTTP_TEST_ORIGIN,
        cookie: sessionCookie(owner.plain),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  return response.status;
}

test('mutation proof: skip CSRF changes outcome (matrix test must catch)', async () => {
  const sandbox = createStudioLintSandbox();
  try {
    copyAuthMutationTree(sandbox);
    patchDefineRoute(
      sandbox.studioDir,
      'const csrf = verifyCsrfForWriteRequest(request, session.csrfHash);',
      'const csrf = { ok: true as const, presentedToken: "" };',
    );
    const status = await postWithoutCsrfStatus(sandbox.studioDir);
    assert.equal(status, 200, 'mutant skips CSRF');
    assert.equal(await productionRouteCsrfDenied(), 403, 'production defineRoute still rejects missing CSRF header');
  } finally {
    sandbox.cleanup();
  }
});

test('mutation proof: skip can() changes outcome (matrix test must catch)', async () => {
  const sandbox = createStudioLintSandbox();
  try {
    copyAuthMutationTree(sandbox);
    patchDefineRoute(
      sandbox.studioDir,
      'const denyStatus = authorizeAction(session.actor, config.action, resource);',
      'const denyStatus = null;',
    );
    const href = `${pathToFileURL(join(sandbox.studioDir, 'src/server/http/define-route.ts')).href}?c=${Date.now()}`;
    const { defineRoute: defineRouteMutant } = (await import(href)) as typeof import('../src/server/http/define-route.ts');
    const db = createAuthTestDb(() => BASE);
    const member = await seedSession(db, BASE, 'member');
    const route = defineRouteMutant(
      {
        action: 'settings.manage',
        methods: ['POST'],
        input: routeInput,
        resolveResource: () => ({}),
        handler: async () => ({ ok: true }),
      },
      { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
    );
    const response = await route.POST!(
      asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
        method: 'POST',
        headers: {
          origin: HTTP_TEST_ORIGIN,
          cookie: sessionCookie(member.plain),
          [CSRF_HEADER]: member.csrf,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ping: 'x' }),
      }),
    );
    assert.equal(response.status, 200, 'mutant skips can()');
    const control = defineRoute(
      {
        action: 'settings.manage',
        methods: ['POST'],
        input: routeInput,
        resolveResource: () => ({}),
        handler: async () => ({ ok: true }),
      },
      { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
    );
    const denied = await control.POST!(
      asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
        method: 'POST',
        headers: {
          origin: HTTP_TEST_ORIGIN,
          cookie: sessionCookie(member.plain),
          [CSRF_HEADER]: member.csrf,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ping: 'x' }),
      }),
    );
    assert.equal(denied.status, 403, 'production route still 403 for member settings.manage');
  } finally {
    sandbox.cleanup();
  }
});