import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Action, AuthenticatedActor } from '../src/server/auth/policy.ts';
import { STUDIO_ACTIONS } from '../src/server/auth/policy.ts';
import { authorizeAction } from '../src/server/http/permission-status.ts';

const PROJECT = 'p1';

function actor(
  role: 'owner' | 'member',
  projects: Record<string, 'editor' | 'viewer'>,
): AuthenticatedActor {
  return { memberId: 'm', role, projects };
}

test('P2-R32: assigned viewer draft.edit is 403 (project visible)', () => {
  const viewer = actor('member', { [PROJECT]: 'viewer' });
  const status = authorizeAction(viewer, 'draft.edit', {
    projectId: PROJECT,
    scope: 'project',
  });
  assert.equal(status, 403);
});

test('P2-R32: unassigned release.publish is 404; assigned viewer is 403', () => {
  const unassigned = actor('member', {});
  assert.equal(
    authorizeAction(unassigned, 'release.publish', { projectId: PROJECT, scope: 'project' }),
    404,
  );
  const viewer = actor('member', { [PROJECT]: 'viewer' });
  assert.equal(
    authorizeAction(viewer, 'release.publish', { projectId: PROJECT, scope: 'project' }),
    403,
  );
});

test('P2-R32: unassigned project.read is 404; assigned viewer is 200 path', () => {
  const unassigned = actor('member', {});
  assert.equal(
    authorizeAction(unassigned, 'project.read', { projectId: PROJECT, scope: 'project' }),
    404,
  );
  const viewer = actor('member', { [PROJECT]: 'viewer' });
  assert.equal(
    authorizeAction(viewer, 'project.read', { projectId: PROJECT, scope: 'project' }),
    null,
  );
});

test('P2-R32 matrix sample: owner always allowed', () => {
  const owner = actor('owner', { [PROJECT]: 'editor' });
  for (const action of STUDIO_ACTIONS as readonly Action[]) {
    const resource =
      action === 'draft.edit.shared'
        ? { scope: 'shared' as const }
        : { projectId: PROJECT, scope: 'project' as const };
    assert.equal(authorizeAction(owner, action, resource), null);
  }
});