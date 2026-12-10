import type { Action, Actor, Resource } from '../auth/policy.ts';
import { can } from '../auth/policy.ts';

/** Maps can() denial to 403 or 404 (P2-R32). */
export function httpStatusForPermissionDeny(action: Action, resource: Resource): number {
  if (resource.projectId !== undefined) {
    if (action === 'project.read' || action === 'draft.edit') {
      return 404;
    }
  }
  if (resource.scope === 'shared' && action === 'project.read') {
    return 403;
  }
  return 403;
}

export function authorizeAction(actor: Actor, action: Action, resource: Resource): number | null {
  if (can(actor, action, resource)) {
    return null;
  }
  return httpStatusForPermissionDeny(action, resource);
}