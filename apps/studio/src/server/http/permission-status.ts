import type { Action, Actor, AuthenticatedActor, Resource } from '../auth/policy.ts';
import { can } from '../auth/policy.ts';

function hasProjectAssignment(actor: AuthenticatedActor, projectId: string): boolean {
  return Object.hasOwn(actor.projects, projectId);
}

/** Whether the actor may know the targeted project exists (P2-R32, P2-R63). */
export function isProjectVisibleToActor(actor: AuthenticatedActor, resource: Resource): boolean {
  if (actor.role === 'owner') {
    return true;
  }
  if (resource.projectId) {
    return hasProjectAssignment(actor, resource.projectId);
  }
  if (resource.scope === 'shared') {
    if (resource.projectId) {
      return hasProjectAssignment(actor, resource.projectId);
    }
    return Object.keys(actor.projects).length > 0;
  }
  return true;
}

/** Maps can() denial to 403 or 404 (P2-R32). */
export function httpStatusForPermissionDeny(
  actor: AuthenticatedActor,
  action: Action,
  resource: Resource,
): number {
  void action;
  if (resource.projectId && !isProjectVisibleToActor(actor, resource)) {
    return 404;
  }
  if (resource.scope === 'shared' && !isProjectVisibleToActor(actor, resource)) {
    return 404;
  }
  return 403;
}

export function authorizeAction(actor: Actor, action: Action, resource: Resource): number | null {
  if (actor === null) {
    return 401;
  }
  if (can(actor, action, resource)) {
    return null;
  }
  return httpStatusForPermissionDeny(actor, action, resource);
}