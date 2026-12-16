import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import {
  type Action,
  buildPermissionMatrix,
  STUDIO_ACTIONS,
} from '../src/server/auth/policy.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  type SeededSession,
  seedSession,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-03T00:00:00.000Z');
const PROJ_A = 'proj_a';
const PROJ_B = 'proj_b';

const projectQueryInput = studioRouteInputSchema(
  z.object({}).strict(),
  z.object({ projectId: z.string().min(1) }).strict(),
);
const sharedQueryInput = studioRouteInputSchema(z.object({}).strict());

/** Pinned to docs/plans/studio-v2/02-auth-va-quyen.md section 4 table (~lines 81-96). */
const PERMISSION_FLAGS: Record<
  Action,
  { owner: boolean; editor: boolean; viewer: boolean }
> = {
  'project.read': { owner: true, editor: true, viewer: true },
  'project.manage': { owner: true, editor: false, viewer: false },
  'channel.manage': { owner: true, editor: false, viewer: false },
  'channel.move': { owner: true, editor: false, viewer: false },
  'draft.edit': { owner: true, editor: true, viewer: false },
  'draft.edit.shared': { owner: true, editor: false, viewer: false },
  'release.publish': { owner: true, editor: false, viewer: false },
  'release.rollback': { owner: true, editor: false, viewer: false },
  'members.manage': { owner: true, editor: false, viewer: false },
  'delivery.manage': { owner: true, editor: false, viewer: false },
  'settings.manage': { owner: true, editor: false, viewer: false },
  'audit.read': { owner: true, editor: false, viewer: false },
  'ops.read': { owner: true, editor: false, viewer: false },
  'ops.export': { owner: true, editor: false, viewer: false },
};

type ActorKey =
  | 'anonymous'
  | 'owner assigned'
  | 'owner unassigned'
  | 'editor'
  | 'viewer'
  | 'unassigned member'
  | 'member elsewhere';

type RouteMode = 'project' | 'shared';

type MatrixRoute = {
  rowLabel: string;
  action: Action;
  mode: RouteMode;
};

const ROUTES: MatrixRoute[] = STUDIO_ACTIONS.map((action) => ({
  rowLabel: action,
  action,
  mode: action === 'draft.edit.shared' ? 'shared' : 'project',
}));
ROUTES.push({
  rowLabel: 'project.read@shared',
  action: 'project.read',
  mode: 'shared',
});

function expectedStatus(route: MatrixRoute, actor: ActorKey): number {
  if (actor === 'anonymous') {
    return 401;
  }
  const { rowLabel, action, mode } = route;
  if (rowLabel === 'project.read@shared') {
    return actor === 'unassigned member' ? 404 : 200;
  }
  if (action === 'project.read' && mode === 'project') {
    return actor === 'unassigned member' || actor === 'member elsewhere' ? 404 : 200;
  }
  if (action === 'draft.edit') {
    if (actor === 'viewer') return 403;
    if (actor === 'unassigned member' || actor === 'member elsewhere') return 404;
    return 200;
  }
  if (action === 'draft.edit.shared') {
    return actor === 'owner assigned' || actor === 'owner unassigned' ? 200 : 403;
  }
  if (actor === 'owner assigned' || actor === 'owner unassigned') {
    return 200;
  }
  if (actor === 'editor' || actor === 'viewer') {
    return 403;
  }
  return 404;
}

const ROUTE_DEPS = {
  studioOrigin: HTTP_TEST_ORIGIN,
  now: () => BASE,
  logWrite: () => {},
};

let sharedDb: ReturnType<typeof createAuthTestDb>;
let actorSessions: Record<Exclude<ActorKey, 'anonymous'>, SeededSession>;

test.before(async () => {
  sharedDb = createAuthTestDb(() => BASE);
  actorSessions = {
    'owner assigned': await seedSession(sharedDb, BASE, 'owner', {
      projects: { [PROJ_A]: 'editor' },
    }),
    'owner unassigned': await seedSession(sharedDb, BASE, 'owner'),
    editor: await seedSession(sharedDb, BASE, 'member', {
      projects: { [PROJ_A]: 'editor' },
    }),
    viewer: await seedSession(sharedDb, BASE, 'member', {
      projects: { [PROJ_A]: 'viewer' },
    }),
    'unassigned member': await seedSession(sharedDb, BASE, 'member'),
    'member elsewhere': await seedSession(sharedDb, BASE, 'member', {
      projects: { [PROJ_B]: 'viewer' },
    }),
  };
});

function matrixRoute(
  route: MatrixRoute,
  onHandler: (memberId: string) => void,
  resolve?: (queryProjectId: string | undefined) => {
    projectId?: string;
    scope?: 'project' | 'shared';
  },
) {
  const input = route.mode === 'shared' ? sharedQueryInput : projectQueryInput;
  return defineRoute(
    {
      action: route.action,
      methods: ['POST'],
      input,
      resolveResource: ({ query }) => {
        if (resolve) {
          const resolved = resolve(
            'projectId' in query ? (query.projectId as string | undefined) : undefined,
          );
          return resolved;
        }
        if (route.mode === 'shared') {
          return { scope: 'shared' };
        }
        return { projectId: query.projectId as string, scope: 'project' };
      },
      handler: async ({ actor }) => {
        onHandler(actor.memberId);
        return { ok: true };
      },
    },
    { db: sharedDb, ...ROUTE_DEPS },
  );
}

function requestUrl(mode: RouteMode, projectId?: string): string {
  if (mode === 'shared') {
    return `${HTTP_TEST_ORIGIN}/api/studio/matrix`;
  }
  return `${HTTP_TEST_ORIGIN}/api/studio/matrix?projectId=${projectId ?? PROJ_A}`;
}

for (const route of ROUTES) {
  for (const actor of [
    'anonymous',
    'owner assigned',
    'owner unassigned',
    'editor',
    'viewer',
    'unassigned member',
    'member elsewhere',
  ] as const) {
    const rowName = `${route.rowLabel} / ${actor}`;
    const expected = expectedStatus(route, actor);
    test(rowName, async () => {
      let calls = 0;
      let lastMemberId = '';
      const handler = matrixRoute(route, (memberId) => {
        calls += 1;
        lastMemberId = memberId;
      });
      const url = requestUrl(route.mode);
      const init =
        actor === 'anonymous'
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: '{}',
            }
          : {
              method: 'POST',
              headers: actionHeaders(actorSessions[actor].plain, actorSessions[actor].csrf),
              body: '{}',
            };
      const response = await handler.POST!(asStudioRequest(url, init));
      assert.equal(response.status, expected, rowName);
      assert.equal(calls, expected === 200 ? 1 : 0, `${rowName} handler calls`);
      if (expected === 200 && actor !== 'anonymous') {
        assert.equal(lastMemberId, actorSessions[actor as Exclude<ActorKey, 'anonymous'>].memberId);
      }
    });
  }
}

test('buildPermissionMatrix matches pinned literal flags', () => {
  const rows = buildPermissionMatrix(PROJ_A);
  assert.equal(rows.length, 14);
  for (const action of STUDIO_ACTIONS) {
    const row = rows.find((entry) => entry.action === action)!;
    const flags = PERMISSION_FLAGS[action]!;
    assert.equal(row.owner, flags.owner, `${action} owner`);
    assert.equal(row.editor, flags.editor, `${action} editor`);
    assert.equal(row.viewer, flags.viewer, `${action} viewer`);
  }
});

test('project.read / resolver query A resource B actor assigned A is 404', async () => {
  let calls = 0;
  const route = matrixRoute(
    { rowLabel: 'project.read', action: 'project.read', mode: 'project' },
    () => {
      calls += 1;
    },
    () => ({ projectId: PROJ_B, scope: 'project' }),
  );
  const session = actorSessions.editor;
  const response = await route.POST!(
    asStudioRequest(requestUrl('project', PROJ_A), {
      method: 'POST',
      headers: actionHeaders(session.plain, session.csrf),
      body: '{}',
    }),
  );
  assert.equal(response.status, 404);
  assert.equal(calls, 0);
});

test('project.read / resolver query B resource A actor assigned A is 200', async () => {
  let calls = 0;
  const route = matrixRoute(
    { rowLabel: 'project.read', action: 'project.read', mode: 'project' },
    () => {
      calls += 1;
    },
    () => ({ projectId: PROJ_A, scope: 'project' }),
  );
  const session = actorSessions.editor;
  const response = await route.POST!(
    asStudioRequest(requestUrl('project', PROJ_B), {
      method: 'POST',
      headers: actionHeaders(session.plain, session.csrf),
      body: '{}',
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
});