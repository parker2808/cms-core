/**
 * Pure permission check (P2-R15). No DB reads. Default deny.
 */

export type WorkspaceRole = 'owner' | 'member';

export type ProjectRole = 'editor' | 'viewer';

export type ActorRole = 'anonymous' | WorkspaceRole | ProjectRole;

export type AuthenticatedActor = {
  memberId: string;
  role: WorkspaceRole;
  projects: Record<string, ProjectRole>;
};

export type Actor = AuthenticatedActor | null;

export const STUDIO_ACTIONS = [
  'project.read',
  'project.manage',
  'channel.manage',
  'channel.move',
  'draft.edit',
  'draft.edit.shared',
  'release.publish',
  'release.rollback',
  'members.manage',
  'delivery.manage',
  'settings.manage',
  'audit.read',
  'ops.read',
  'ops.export',
] as const;

export type Action = (typeof STUDIO_ACTIONS)[number];

export type ResourceScope = 'shared' | 'project';

export type Resource = {
  projectId?: string;
  scope?: ResourceScope;
};

function assignedProjectRole(
  actor: AuthenticatedActor,
  projectId: string | undefined,
): ProjectRole | undefined {
  if (!projectId) {
    return undefined;
  }
  return Object.hasOwn(actor.projects, projectId) ? actor.projects[projectId] : undefined;
}

function hasAnyProjectAssignment(actor: AuthenticatedActor): boolean {
  return Object.keys(actor.projects).length > 0;
}

/** Workspace owners bypass project-assignment checks ({@link can} uses the same rule). */
export function isWorkspaceOwner(actor: AuthenticatedActor): boolean {
  return actor.role === 'owner';
}

export function can(actor: Actor, action: Action, resource: Resource = {}): boolean {
  if (actor === null) {
    return false;
  }
  if (isWorkspaceOwner(actor)) {
    return true;
  }

  const projectRole = assignedProjectRole(actor, resource.projectId);

  switch (action) {
    case 'project.read':
      if (resource.scope === 'shared') {
        return hasAnyProjectAssignment(actor);
      }
      return projectRole !== undefined;
    case 'draft.edit':
      return projectRole === 'editor' && resource.scope === 'project';
    default:
      return false;
  }
}

export type MatrixColumn = 'owner' | 'editor' | 'viewer';

export type PermissionMatrixRow = {
  action: Action;
  owner: boolean;
  editor: boolean;
  viewer: boolean;
  notes?: string;
};

function resourceForAction(action: Action, projectId: string): Resource {
  if (action === 'draft.edit.shared') {
    return { scope: 'shared' };
  }
  return { projectId, scope: 'project' };
}

/** Rows the Members screen reads (P2-R15). Derived from {@link can}, not duplicated by hand. */
export function buildPermissionMatrix(projectId = 'p-demo'): PermissionMatrixRow[] {
  const ownerActor: AuthenticatedActor = {
    memberId: 'm-owner',
    role: 'owner',
    projects: { [projectId]: 'editor' },
  };
  const editorActor: AuthenticatedActor = {
    memberId: 'm-editor',
    role: 'member',
    projects: { [projectId]: 'editor' },
  };
  const viewerActor: AuthenticatedActor = {
    memberId: 'm-viewer',
    role: 'member',
    projects: { [projectId]: 'viewer' },
  };

  return STUDIO_ACTIONS.map((action) => {
    const resource = resourceForAction(action, projectId);
    return {
      action,
      owner: can(ownerActor, action, resource),
      editor: can(editorActor, action, resource),
      viewer: can(viewerActor, action, resource),
    };
  });
}

/** P2-R63: shared scope uses project.read or draft.edit.shared depending on the route. */
export function canForResolvedScope(
  actor: Actor,
  action: 'project.read' | 'draft.edit.shared',
  scope: ResourceScope,
): boolean {
  return can(actor, action, { scope });
}