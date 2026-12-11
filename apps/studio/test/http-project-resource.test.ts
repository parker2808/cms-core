import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { defineRoute } from '../src/server/http/define-route.ts';
import { studioRequestUrl } from '../src/server/http/studio-request.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-06T15:00:00.000Z');
const postInput = z.object({ ping: z.string().min(1) }).strict();

test('P2-R63: can() resource uses query projectId only, not body projectId', async () => {
  const db = createAuthTestDb(() => BASE);
  const viewer = await seedSession(db, BASE, 'member', { projects: { 'p-seen': 'viewer' } });
  const route = defineRoute(
    {
      action: 'project.read',
      methods: ['POST'],
      input: postInput,
      resolveResource: (_input, request) => {
        const projectId = studioRequestUrl(request).searchParams.get('projectId');
        if (!projectId) throw new Error('missing projectId');
        return { projectId, scope: 'project' as const };
      },
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const hidden = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/p?projectId=p-hidden`, {
      method: 'POST',
      headers: actionHeaders(viewer.plain, viewer.csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(hidden.status, 404);

  const smuggled = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/p?projectId=p-hidden`, {
      method: 'POST',
      headers: actionHeaders(viewer.plain, viewer.csrf),
      body: JSON.stringify({ ping: 'x', projectId: 'p-seen' }),
    }),
  );
  assert.equal(smuggled.status, 422);
});