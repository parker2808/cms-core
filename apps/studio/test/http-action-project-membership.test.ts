import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { defineAction } from '../src/server/http/define-action.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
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