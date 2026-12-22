import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { type Action, type Resource, STUDIO_ACTIONS } from '../src/server/auth/policy.ts';
import { defineAction } from '../src/server/http/define-action.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  HTTP_TEST_ORIGIN,
  type SeededSession,
  seedSession,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-05T00:00:00.000Z');
const PROJ_A = 'proj_a';
const PROJ_B = 'proj_b';

/** One input shape for every row: project rows send projectId, shared rows send {}. */
const inputSchema = z.object({ projectId: z.string().min(1).optional() }).strict();

const MATRIX_ACTORS = [
  'anonymous',
  'owner assigned',
  'owner unassigned',
  'editor',
  'viewer',
  'unassigned member',
  'member elsewhere',
] as const;
type ActorKey = (typeof MATRIX_ACTORS)[number];

/** Same literal rows as http-action-matrix.test.ts (docs section 4), in MATRIX_ACTORS order. */
const EXPECTED_HTTP_STATUSES: Record<string, readonly number[]> = {
  'project.read': [401, 200, 200, 200, 200, 404, 404],
  'project.read@shared': [401, 200, 200, 200, 200, 404, 200],
  'project.manage': [401, 200, 200, 403, 403, 404, 404],
  'channel.manage': [401, 200, 200, 403, 403, 404, 404],
  'channel.move': [401, 200, 200, 403, 403, 404, 404],
  'draft.edit': [401, 200, 200, 200, 403, 404, 404],
  'draft.edit.shared': [401, 200, 200, 403, 403, 403, 403],
  'release.publish': [401, 200, 200, 403, 403, 404, 404],
  'release.rollback': [401, 200, 200, 403, 403, 404, 404],
  'members.manage': [401, 200, 200, 403, 403, 404, 404],
  'delivery.manage': [401, 200, 200, 403, 403, 404, 404],
  'settings.manage': [401, 200, 200, 403, 403, 404, 404],
  'audit.read': [401, 200, 200, 403, 403, 404, 404],
  'ops.read': [401, 200, 200, 403, 403, 404, 404],
  'ops.export': [401, 200, 200, 403, 403, 404, 404],
};

/** defineAction returns codes, not HTTP statuses: 401 UNAUTHORIZED, 403 FORBIDDEN, 404 NOT_FOUND. */
const EXPECTED_CODES: Record<number, string> = {
  200: 'OK',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
};

type Row = { label: string; action: Action; shared: boolean };
const ROWS: Row[] = [
  ...STUDIO_ACTIONS.map((action) => ({
    label: action,
    action,
    shared: action === 'draft.edit.shared',
  })),
  { label: 'project.read@shared', action: 'project.read', shared: true },
];

type Spy = { runs: number; memberId?: string; resource?: Resource };

let sharedDb: ReturnType<typeof createAuthTestDb>;
let sessions: Record<Exclude<ActorKey, 'anonymous'>, SeededSession>;
const ANON_HEADERS = new Headers({
  host: 'localhost:3000',
  'x-forwarded-proto': 'http',
  origin: HTTP_TEST_ORIGIN,
});

test.before(async () => {
  sharedDb = createAuthTestDb(() => BASE);
  sessions = {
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

function buildAction(row: Row, headers: Headers, spy: Spy) {
  return defineAction(
    {
      action: row.action,
      input: inputSchema,
      resolveResource: ({ projectId }): Resource => {
        spy.resource = row.shared ? { scope: 'shared' } : { projectId, scope: 'project' };
        return spy.resource;
      },
      handler: async ({ actor }) => {
        spy.runs += 1;
        spy.memberId = actor.memberId;
        return { ok: true };
      },
    },
    {
      db: sharedDb,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      logWrite: () => {},
      headersForTest: headers,
    },
  );
}

for (const row of ROWS) {
  for (const actor of MATRIX_ACTORS) {
    const expected = EXPECTED_HTTP_STATUSES[row.label]![MATRIX_ACTORS.indexOf(actor)]!;
    test(`defineAction ${row.label} / ${actor}`, async () => {
      const session = actor === 'anonymous' ? null : sessions[actor];
      const spy: Spy = { runs: 0 };
      const headers = session ? actionHeaders(session.plain, session.csrf) : ANON_HEADERS;
      const action = buildAction(row, headers, spy);
      const input = row.shared ? {} : { projectId: PROJ_A };
      const result = (await action(session?.csrf ?? '', input)) as {
        ok: boolean;
        error?: { code: string };
      };
      assert.equal(result.ok ? 'OK' : result.error?.code, EXPECTED_CODES[expected], 'code');
      assert.equal(spy.runs, expected === 200 ? 1 : 0, 'handler runs');
      if (expected === 200 && session) {
        assert.equal(spy.memberId, session.memberId);
        assert.deepEqual(
          spy.resource,
          row.shared ? { scope: 'shared' } : { projectId: PROJ_A, scope: 'project' },
        );
      }
    });
  }
}

test('defineAction matrix rows match STUDIO_ACTIONS plus shared project.read', () => {
  const labels = ROWS.map((row) => row.label);
  assert.deepEqual(labels, [...STUDIO_ACTIONS, 'project.read@shared']);
  assert.deepEqual(Object.keys(EXPECTED_HTTP_STATUSES).sort(), [...labels].sort());
  for (const statuses of Object.values(EXPECTED_HTTP_STATUSES)) {
    assert.equal(statuses.length, MATRIX_ACTORS.length);
  }
});
