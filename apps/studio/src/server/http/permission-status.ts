import type { Action, Actor, AuthenticatedActor, Resource } from '../auth/policy.ts';
import { can } from '../auth/policy.ts';

function hasProjectAssignment(actor: AuthenticatedActor, projectId: string): boolean {
  return Object.hasOwn(actor.projects, projectId);
}

function hasAnyProjectAssignment(actor: AuthenticatedActor): boolean {
  return Object.keys(actor.projects).length > 0;
}

/** Maps can() denial to 403 or 404 (P2-R32, P2-R63). */
export function httpStatusForPermissionDeny(
  actor: AuthenticatedActor,
  action: Action,
  resource: Resource,
): number {
  if (resource.projectId && !hasProjectAssignment(actor, resource.projectId)) {
    return 404;
  }
  if (action === 'project.read' && resource.scope === 'shared' && !hasAnyProjectAssignment(actor)) {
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