import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { defineRoute } from '../src/server/http/define-route.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-06T15:00:00.000Z');
const postInput = studioRouteInputSchema(
  z.object({ ping: z.string().min(1) }).strict(),
  z.object({ projectId: z.string().min(1) }).strict(),
);

test('P2-R63: can() resource uses query projectId only, not body projectId', async () => {
  const db = createAuthTestDb(() => BASE);
  const viewer = await seedSession(db, BASE, 'member', { projects: { 'p-seen': 'viewer' } });
  const route = defineRoute(
    {
      action: 'project.read',
      methods: ['POST'],
      input: postInput,
      resolveResource: ({ query }) => {
        const projectId = query.projectId;
        if (typeof projectId !== 'string' || projectId.length === 0) {
          throw new Error('missing projectId');
        }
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

  const optionalBodyProjectInput = studioRouteInputSchema(
    z.object({ ping: z.string().min(1), projectId: z.string().min(1).optional() }).strict(),
    z.object({ projectId: z.string().min(1) }).strict(),
  );
  const optionalBodyRoute = defineRoute(
    {
      action: 'project.read',
      methods: ['POST'],
      input: optionalBodyProjectInput,
      resolveResource: ({ query }) => {
        const projectId = query.projectId;
        if (typeof projectId !== 'string' || projectId.length === 0) {
          throw new Error('missing projectId');
        }
        return { projectId, scope: 'project' as const };
      },
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const bodyOnlyProject = await optionalBodyRoute.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/p`, {
      method: 'POST',
      headers: actionHeaders(viewer.plain, viewer.csrf),
      body: JSON.stringify({ ping: 'x', projectId: 'p-hidden' }),
    }),
  );
  assert.equal(bodyOnlyProject.status, 422);
});