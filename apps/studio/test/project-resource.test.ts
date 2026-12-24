import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Action, type AuthenticatedActor, can, type Resource } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { authorizeAction } from '../src/server/http/permission-status.ts';
import {
  releasePort,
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

// Fake transaction for the release port. The Release id column is case-insensitive, so the fake's
// lookup ignores case the way TiDB does: only the port's exact compare can tell 'R1' from 'r1'.
function fakeReleaseTx(head: { releaseId: string | null; seq: number }, stored: string[], calls: string[]): StudioTx {
  return {
    lockReleaseHead: async () => {
      calls.push('tx.lockReleaseHead');
      return head;
    },
    lockReleaseById: async (id: string) => {
      calls.push(`tx.lockReleaseById:${id}`);
      const hit = stored.find((row) => row.toLowerCase() === id.toLowerCase());
      if (hit === undefined) return null;
      return { id: hit, seq: 1, checksum: '', idempotencyKey: '', bodyHash: '', itemCount: 0, sizeBytes: 0 };
    },
  } as unknown as StudioTx;
}

test('S5 P6: lockNewest takes the release head lock and returns its release id, or null before any publish', async () => {
  const calls: string[] = [];
  assert.equal(await releasePort.lockNewest(fakeReleaseTx({ releaseId: 'r-2', seq: 2 }, [], calls)), 'r-2');
  assert.equal(await releasePort.lockNewest(fakeReleaseTx({ releaseId: null, seq: 0 }, [], calls)), null);
  assert.deepEqual(calls, ['tx.lockReleaseHead', 'tx.lockReleaseHead']);
});

test('S5 P6: exists compares the stored id exactly, so a case-only difference is not a release', async () => {
  const calls: string[] = [];
  const tx = fakeReleaseTx({ releaseId: null, seq: 0 }, ['r1'], calls);
  assert.equal(await releasePort.exists(tx, 'r1'), true);
  assert.equal(await releasePort.exists(tx, 'R1'), false, 'the stored r1 must not answer for R1');
  assert.equal(await releasePort.exists(tx, 'r-404'), false);
  assert.deepEqual(calls, ['tx.lockReleaseById:r1', 'tx.lockReleaseById:R1', 'tx.lockReleaseById:r-404']);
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
