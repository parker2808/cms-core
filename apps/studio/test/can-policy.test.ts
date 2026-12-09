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

const PROJECT = 'proj_lilp';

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

type Case = {
  name: string;
  actor: AuthenticatedActor | null;
  action: Action;
  resource?: Resource;
  want: boolean;
};

const matrixCases: Case[] = [];

for (const action of STUDIO_ACTIONS) {
  matrixCases.push(
    {
      name: `matrix row ${action}: anonymous default deny`,
      actor: null,
      action,
      resource: projectRes,
      want: false,
    },
    {
      name: `matrix row ${action}: owner`,
      actor: owner,
      action,
      resource: projectRes,
      want: true,
    },
  );
}

const memberDenyOwnerOnly: Action[] = [
  'project.manage',
  'channel.manage',
  'channel.move',
  'draft.edit.shared',
  'release.publish',
  'release.rollback',
  'members.manage',
  'delivery.manage',
  'settings.manage',
  'audit.read',
  'ops.read',
  'ops.export',
];

for (const action of memberDenyOwnerOnly) {
  matrixCases.push(
    {
      name: `matrix row ${action}: editor project`,
      actor: editor,
      action,
      resource: projectRes,
      want: false,
    },
    {
      name: `matrix row ${action}: viewer project`,
      actor: viewer,
      action,
      resource: projectRes,
      want: false,
    },
  );
}

matrixCases.push(
  {
    name: 'matrix row project.read: editor assigned',
    actor: editor,
    action: 'project.read',
    resource: projectRes,
    want: true,
  },
  {
    name: 'matrix row project.read: viewer assigned',
    actor: viewer,
    action: 'project.read',
    resource: projectRes,
    want: true,
  },
  {
    name: 'matrix row project.read: member unassigned',
    actor: unassigned,
    action: 'project.read',
    resource: projectRes,
    want: false,
  },
  {
    name: 'matrix row draft.edit: editor project scope',
    actor: editor,
    action: 'draft.edit',
    resource: projectRes,
    want: true,
  },
  {
    name: 'matrix row draft.edit: viewer project scope',
    actor: viewer,
    action: 'draft.edit',
    resource: projectRes,
    want: false,
  },
  {
    name: 'matrix row draft.edit: editor wrong scope',
    actor: editor,
    action: 'draft.edit',
    resource: sharedRes,
    want: false,
  },
  {
    name: 'P2-R63 project.read shared: editor with assignment',
    actor: editor,
    action: 'project.read',
    resource: sharedRes,
    want: true,
  },
  {
    name: 'P2-R63 project.read shared: unassigned member',
    actor: unassigned,
    action: 'project.read',
    resource: sharedRes,
    want: false,
  },
  {
    name: 'P2-R3 owner tier: member never project.manage',
    actor: editor,
    action: 'project.manage',
    resource: projectRes,
    want: false,
  },
);

test('P2-R15 P2-R16 P2-R3: permission matrix table', () => {
  for (const row of matrixCases) {
    assert.equal(can(row.actor, row.action, row.resource ?? {}), row.want, row.name);
  }
});

test('P2-R15: Members matrix is generated from can()', () => {
  const rows = buildPermissionMatrix(PROJECT);
  assert.equal(rows.length, 14);
  const read = rows.find((row) => row.action === 'project.read');
  assert.ok(read);
  assert.equal(read.owner, true);
  assert.equal(read.editor, true);
  assert.equal(read.viewer, true);
  const manage = rows.find((row) => row.action === 'ops.export');
  assert.ok(manage);
  assert.equal(manage.editor, false);
  assert.equal(manage.viewer, false);
});

test('P2-R63: scope helper matches can()', () => {
  assert.equal(canForResolvedScope(editor, 'project.read', 'shared'), true);
  assert.equal(canForResolvedScope(unassigned, 'project.read', 'shared'), false);
  assert.equal(canForResolvedScope(editor, 'draft.edit.shared', 'shared'), false);
  assert.equal(canForResolvedScope(owner, 'draft.edit.shared', 'shared'), true);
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
  assert.equal(memberCannotChangeOwnRole('x', 'x'), true);
  assert.equal(memberCannotChangeOwnRole('x', 'y'), false);
  assert.equal(onlyOwnerMayChangeRoles('owner'), true);
  assert.equal(onlyOwnerMayChangeRoles('member'), false);
});