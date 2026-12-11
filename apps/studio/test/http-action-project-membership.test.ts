import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

import { defineAction } from '../src/server/http/define-action.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { copyAuthMutationTree, createStudioLintSandbox } from './auth-temp-sandbox.ts';
import { actionHeaders, HTTP_TEST_ORIGIN, seedSession } from './http-test-helpers.ts';

const BASE = new Date('2026-03-08T00:00:00.000Z');
const projectActionInput = z
  .object({
    projectId: z.string().min(1),
    note: z.string().min(1),
  })
  .strict();

test('defineAction denies unknown projectId before handler (404)', async () => {
  const db = createAuthTestDb(() => BASE);
  const member = await seedSession(db, BASE, 'member', { projects: { 'p-known': 'viewer' } });
  let handlerCalled = false;
  const action = defineAction(
    {
      action: 'project.read',
      input: projectActionInput,
      resolveResource: (input) => ({ projectId: input.projectId, scope: 'project' }),
      handler: async () => {
        handlerCalled = true;
        return { ok: true };
      },
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(member.plain, member.csrf),
    },
  );
  const result = (await action(member.csrf, {
    projectId: 'p-hidden',
    note: 'x',
  })) as { ok: boolean; error?: { code: string } };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'NOT_FOUND');
  assert.equal(handlerCalled, false);
});

test('defineAction owner bypasses projectId membership gate (empty actor.projects)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  let handlerCalled = false;
  const action = defineAction(
    {
      action: 'project.read',
      input: projectActionInput,
      resolveResource: (input) => ({ projectId: input.projectId, scope: 'project' }),
      handler: async () => {
        handlerCalled = true;
        return { ok: true };
      },
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const result = (await action(owner.csrf, {
    projectId: 'p-unassigned',
    note: 'x',
  })) as { ok: boolean; data?: { ok: boolean } };
  assert.equal(result.ok, true);
  assert.equal(handlerCalled, true);
});

test('defineAction member with project membership reaches handler', async () => {
  const db = createAuthTestDb(() => BASE);
  const member = await seedSession(db, BASE, 'member', { projects: { 'p-known': 'viewer' } });
  let handlerCalled = false;
  const action = defineAction(
    {
      action: 'project.read',
      input: projectActionInput,
      resolveResource: (input) => ({ projectId: input.projectId, scope: 'project' }),
      handler: async () => {
        handlerCalled = true;
        return { ok: true };
      },
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(member.plain, member.csrf),
    },
  );
  const result = (await action(member.csrf, {
    projectId: 'p-known',
    note: 'x',
  })) as { ok: boolean };
  assert.equal(result.ok, true);
  assert.equal(handlerCalled, true);
});

test('mutation: removing owner bypass denies owner with unassigned projectId', async () => {
  const sandbox = createStudioLintSandbox();
  try {
    copyAuthMutationTree(sandbox);
    const abs = join(sandbox.studioDir, 'src/server/http/action-project-guard.ts');
    const source = readFileSync(abs, 'utf8');
    const patched = source.replace(
      `  if (isWorkspaceOwner(actor)) {
    return null;
  }
`,
      '',
    );
    if (patched === source) throw new Error('owner bypass anchor missing');
    writeFileSync(abs, patched);
    const href = `${pathToFileURL(abs).href}?m=${Date.now()}`;
    const { denyActionProjectMembership: denyImpl } = (await import(href)) as typeof import('../src/server/http/action-project-guard.ts');
    const owner = { memberId: 'o', role: 'owner' as const, projects: {} };
    assert.equal(denyImpl(owner, { projectId: 'p-any' }), 404);
  } finally {
    sandbox.cleanup();
  }
});