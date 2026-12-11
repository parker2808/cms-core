import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  memberCannotChangeOwnRole,
  onlyOwnerMayChangeRoles,
  wouldRemoveLastActiveOwner,
} from '../src/server/auth/invariants.ts';
import {
  type Action,
  type AuthenticatedActor,
  buildPermissionMatrix,
  can,
  canForResolvedScope,
  type Resource,
  STUDIO_ACTIONS,
} from '../src/server/auth/policy.ts';
import { denyActionProjectMembership } from '../src/server/http/action-project-guard.ts';
import { httpStatusForPermissionDeny } from '../src/server/http/permission-status.ts';

const PROJECT = 'proj_lilp';
const P1 = 'proj_p1';
const P2 = 'proj_p2';

/** P2-R15 section 4 and WF-2.3 wireframe matrix (line 423): Members screen resource shape. */
const EXPECTED_MATRIX: Record<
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

function resourceForMatrixAction(action: Action, projectId = PROJECT): Resource {
  if (action === 'draft.edit.shared') {
    return { scope: 'shared' };
  }
  return { projectId, scope: 'project' };
}

const owner: AuthenticatedActor = {
  memberId: 'm1',
  role: 'owner',
  projects: { [PROJECT]: 'editor' },
};

const editor: AuthenticatedActor = {
  memberId: 'm2',
  role: 'member',
  projects: { [PROJECT]: 'editor' },
};

const viewer: AuthenticatedActor = {
  memberId: 'm3',
  role: 'member',
  projects: { [PROJECT]: 'viewer' },
};

const unassigned: AuthenticatedActor = {
  memberId: 'm4',
  role: 'member',
  projects: {},
};

const projectRes: Resource = { projectId: PROJECT, scope: 'project' };
const sharedRes: Resource = { scope: 'shared' };
const emptyRes: Resource = {};

const PROTOTYPE_IDS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'] as const;

const PROJECT_SCOPED_ACTIONS: Action[] = STUDIO_ACTIONS.filter(
  (action) => action !== 'draft.edit.shared',
);

test('P2-R15: full 14x3 matrix matches plan table via can()', () => {
  const actors: Record<'owner' | 'editor' | 'viewer', AuthenticatedActor> = {
    owner,
    editor,
    viewer,
  };
  for (const action of STUDIO_ACTIONS) {
    const resource = resourceForMatrixAction(action);
    const expected = EXPECTED_MATRIX[action];
    for (const column of ['owner', 'editor', 'viewer'] as const) {
      assert.equal(
        can(actors[column], action, resource),
        expected[column],
        `${action} ${column} matrix resource`,
      );
    }
  }
});

test('P2-R15: buildPermissionMatrix matches explicit literal table', () => {
  const rows = buildPermissionMatrix(PROJECT);
  assert.equal(rows.length, 14);
  for (const action of STUDIO_ACTIONS) {
    const row = rows.find((entry) => entry.action === action);
    assert.ok(row, `missing row ${action}`);
    const expected = EXPECTED_MATRIX[action];
    assert.equal(row.owner, expected.owner, `${action} owner`);
    assert.equal(row.editor, expected.editor, `${action} editor`);
    assert.equal(row.viewer, expected.viewer, `${action} viewer`);
  }
});

test('P2-R15: anonymous denied for every action and resource shape', () => {
  const resources: Resource[] = [projectRes, sharedRes, emptyRes, { projectId: P2, scope: 'project' }];
  for (const action of STUDIO_ACTIONS) {
    for (const resource of resources) {
      assert.equal(can(null, action, resource), false, `anonymous ${action}`);
    }
  }
});

test('P2-R15: owner allowed for every action across project, shared and empty resource', () => {
  const resources: Resource[] = [projectRes, sharedRes, emptyRes];
  for (const action of STUDIO_ACTIONS) {
    for (const resource of resources) {
      assert.equal(can(owner, action, resource), true, `owner ${action}`);
    }
  }
});

test('P2-R15: member roles x every action x project, shared and empty resource', () => {
  type MemberColumn = 'editor' | 'viewer';
  const members: Record<MemberColumn, AuthenticatedActor> = { editor, viewer };
  const resources: Resource[] = [projectRes, sharedRes, emptyRes];

  function wantMember(
    action: Action,
    column: MemberColumn,
    resource: Resource,
  ): boolean {
    if (action === 'project.read' && resource.scope === 'shared') {
      return true;
    }
    if (action === 'project.read' && resource.projectId === PROJECT) {
      return true;
    }
    if (action === 'draft.edit' && resource.projectId === PROJECT && resource.scope === 'project') {
      return column === 'editor';
    }
    if (action === 'draft.edit.shared' && resource.scope === 'shared') {
      return false;
    }
    return false;
  }

  for (const action of STUDIO_ACTIONS) {
    for (const column of ['editor', 'viewer'] as const) {
      for (const resource of resources) {
        assert.equal(
          can(members[column], action, resource),
          wantMember(action, column, resource),
          `${column} ${action} ${JSON.stringify(resource)}`,
        );
      }
    }
  }
});

test('P2 fix P2-1: prototype-named project ids denied for unassigned member', () => {
  for (const projectId of PROTOTYPE_IDS) {
    const resource: Resource = { projectId, scope: 'project' };
    for (const action of PROJECT_SCOPED_ACTIONS) {
      assert.equal(
        can(unassigned, action, resource),
        false,
        `unassigned ${action} ${projectId}`,
      );
      assert.equal(can(null, action, resource), false, `anonymous ${action} ${projectId}`);
    }
  }
});

test('P2 fix P2-2: cross-project deny when assigned only to P1', () => {
  const viewerP1: AuthenticatedActor = {
    memberId: 'm-v1',
    role: 'member',
    projects: { [P1]: 'viewer' },
  };
  const editorP1: AuthenticatedActor = {
    memberId: 'm-e1',
    role: 'member',
    projects: { [P1]: 'editor' },
  };
  const p2Res: Resource = { projectId: P2, scope: 'project' };

  for (const actor of [viewerP1, editorP1]) {
    for (const action of PROJECT_SCOPED_ACTIONS) {
      assert.equal(
        can(actor, action, p2Res),
        false,
        `${actor.memberId} ${action} on P2`,
      );
    }
  }
});

test('P2 fix P2-2: per-project roles viewer P1 and editor P2', () => {
  const mixed: AuthenticatedActor = {
    memberId: 'm-mixed',
    role: 'member',
    projects: { [P1]: 'viewer', [P2]: 'editor' },
  };
  const p1Res: Resource = { projectId: P1, scope: 'project' };
  const p2Res: Resource = { projectId: P2, scope: 'project' };

  assert.equal(can(mixed, 'project.read', p1Res), true);
  assert.equal(can(mixed, 'project.read', p2Res), true);
  assert.equal(can(mixed, 'draft.edit', p1Res), false);
  assert.equal(can(mixed, 'draft.edit', p2Res), true);
  for (const action of STUDIO_ACTIONS) {
    if (action === 'project.read' || action === 'draft.edit') {
      continue;
    }
    assert.equal(can(mixed, action, p1Res), false, `${action} P1`);
    assert.equal(can(mixed, action, p2Res), false, `${action} P2`);
  }
});

test('P2-R63: project.read shared scope and draft.edit.shared', () => {
  assert.equal(can(unassigned, 'project.read', sharedRes), false);
  assert.equal(can(editor, 'project.read', sharedRes), true);
  assert.equal(can(viewer, 'project.read', sharedRes), true);
  assert.equal(can(editor, 'draft.edit.shared', sharedRes), false);
  assert.equal(can(viewer, 'draft.edit.shared', sharedRes), false);
  assert.equal(can(owner, 'draft.edit.shared', sharedRes), true);
});

test('P2-R63: scope helper matches can()', () => {
  assert.equal(canForResolvedScope(editor, 'project.read', 'shared'), true);
  assert.equal(canForResolvedScope(unassigned, 'project.read', 'shared'), false);
  assert.equal(canForResolvedScope(editor, 'draft.edit.shared', 'shared'), false);
  assert.equal(canForResolvedScope(owner, 'draft.edit.shared', 'shared'), true);
});

test('P2-R3: member never project.manage on assigned project', () => {
  assert.equal(can(editor, 'project.manage', projectRes), false);
});

test('P2-R16: owner remains and role change invariants', () => {
  const roster = [
    { memberId: 'a', role: 'owner' as const, status: 'active' as const },
    { memberId: 'b', role: 'member' as const, status: 'active' as const },
  ];
  assert.equal(wouldRemoveLastActiveOwner(roster, 'b'), false);
  assert.equal(
    wouldRemoveLastActiveOwner(
      [{ memberId: 'a', role: 'owner', status: 'active' }],
      'a',
    ),
    true,
  );
  const disabledOwnerRoster = [
    { memberId: 'o1', role: 'owner' as const, status: 'disabled' as const },
    { memberId: 'o2', role: 'owner' as const, status: 'active' as const },
  ];
  assert.equal(wouldRemoveLastActiveOwner(disabledOwnerRoster, 'o1'), false);
  const twoOwners = [
    { memberId: 'o1', role: 'owner' as const, status: 'active' as const },
    { memberId: 'o2', role: 'owner' as const, status: 'active' as const },
  ];
  assert.equal(wouldRemoveLastActiveOwner(twoOwners, 'o1'), false);
  assert.equal(memberCannotChangeOwnRole('x', 'x'), true);
  assert.equal(memberCannotChangeOwnRole('x', 'y'), false);
  assert.equal(onlyOwnerMayChangeRoles('owner'), true);
  assert.equal(onlyOwnerMayChangeRoles('member'), false);
});

test('assigned member: prototype-named project ids deny project.read and draft.edit (closeout)', () => {
  const memberP1: AuthenticatedActor = {
    memberId: 'm-p1-editor',
    role: 'member',
    projects: { [P1]: 'editor' },
  };
  const onP1: Resource = { projectId: P1, scope: 'project' };
  assert.equal(can(memberP1, 'project.read', onP1), true);
  assert.equal(can(memberP1, 'draft.edit', onP1), true);
  for (const projectId of ['toString', '__proto__', 'constructor'] as const) {
    const spoofed: Resource = { projectId, scope: 'project' };
    assert.equal(can(memberP1, 'project.read', spoofed), false, `project.read ${projectId}`);
    assert.equal(can(memberP1, 'draft.edit', spoofed), false, `draft.edit ${projectId}`);
  }
});

test('httpStatusForPermissionDeny and denyActionProjectMembership return 404 for toString project id', () => {
  const memberP1: AuthenticatedActor = {
    memberId: 'm-p1-editor',
    role: 'member',
    projects: { [P1]: 'editor' },
  };
  assert.equal(
    httpStatusForPermissionDeny(memberP1, 'project.read', {
      projectId: 'toString',
      scope: 'project',
    }),
    404,
  );
  assert.equal(denyActionProjectMembership(memberP1, { projectId: 'toString' }), 404);
});