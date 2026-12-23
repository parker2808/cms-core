import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Action, type AuthenticatedActor, can, type Resource } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { authorizeAction } from '../src/server/http/permission-status.ts';
import {
  noReleases,
  resolveProjectResource,
  UNKNOWN_PROJECT_RESOURCE_ID,
} from '../src/server/projects/project-resource.ts';

// Fake `project.findUnique` keyed by project key. A Map, so keys like "constructor" cannot hit a prototype.
function fakeProjectDb(rows: Map<string, { id: string }>, calls: unknown[]): Pick<StudioDb, 'project'> {
  return {
    project: {
      findUnique: async (args: { where: { key: string }; select: { id: true } }) => {
        calls.push(args);
        return rows.get(args.where.key) ?? null;
      },
    },
  } as unknown as Pick<StudioDb, 'project'>;
}

const ROWS = new Map([
  ['alpha', { id: 'c-alpha' }],
  ['beta', { id: 'c-beta' }],
]);

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
// Editor on alpha only. Beta exists but is unassigned; "nope" does not exist.
const editor: AuthenticatedActor = {
  memberId: 'm-editor',
  role: 'member',
  projects: { 'c-alpha': 'editor' },
};

const ACTIONS: readonly Action[] = ['project.read', 'project.manage'];

test('S1: a known key resolves to its project id with scope project, reading only the id', async () => {
  const calls: unknown[] = [];
  const db = fakeProjectDb(ROWS, calls);
  assert.deepEqual(await resolveProjectResource(db, 'alpha'), {
    projectId: 'c-alpha',
    scope: 'project',
  });
  assert.deepEqual(calls, [{ where: { key: 'alpha' }, select: { id: true } }]);
});

test('S2: unknown key gives the sentinel; editor gets the same 404 as for an unassigned key; owner passes', async () => {
  const db = fakeProjectDb(ROWS, []);
  const unknown: Resource = await resolveProjectResource(db, 'nope');
  const unassigned: Resource = await resolveProjectResource(db, 'beta');
  assert.equal(unknown.projectId, UNKNOWN_PROJECT_RESOURCE_ID);
  assert.equal(unassigned.projectId, 'c-beta');

  for (const action of ACTIONS) {
    // can(): an editor is denied for unknown and unassigned keys alike.
    assert.equal(can(editor, action, unknown), false, `${action} unknown`);
    assert.equal(can(editor, action, unassigned), false, `${action} unassigned`);
    // The HTTP status matches as well: 404 for both, so unknown is not observable.
    assert.equal(authorizeAction(editor, action, unknown), 404, `${action} unknown status`);
    assert.equal(authorizeAction(editor, action, unassigned), 404, `${action} unassigned status`);
    // Owner always passes can() and therefore authorizeAction().
    assert.equal(can(owner, action, unknown), true, `${action} owner`);
    assert.equal(authorizeAction(owner, action, unknown), null, `${action} owner status`);
  }

  // Control: the same editor passes for an assigned, existing project, so the 404 above is not a blanket deny.
  const assigned = await resolveProjectResource(db, 'alpha');
  assert.equal(authorizeAction(editor, 'project.read', assigned), null);
});

test('S3: noReleases has no newest release and no release exists', async () => {
  const tx = {} as StudioTx;
  assert.equal(await noReleases.newestId(tx), null);
  assert.equal(await noReleases.exists(tx, 'r-any'), false);
});

test('S4 (P5 note): a database failure rejects the promise and never throws synchronously', async () => {
  const failing = {
    project: {
      findUnique: () => {
        throw new Error('db down');
      },
    },
  } as unknown as Pick<StudioDb, 'project'>;
  const pending = resolveProjectResource(failing, 'alpha');
  assert.ok(pending instanceof Promise);
  await assert.rejects(pending, /db down/);
});
