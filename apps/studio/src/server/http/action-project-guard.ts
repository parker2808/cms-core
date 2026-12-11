import { type AuthenticatedActor, isWorkspaceOwner } from '../auth/policy.ts';

export function readActionProjectId(input: unknown): string | null {
  if (!input || typeof input !== 'object' || !('projectId' in input)) {
    return null;
  }
  const value = (input as { projectId: unknown }).projectId;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * When an action input carries projectId, verify membership before can() (P2-R63).
 * Unknown or non-member projects deny with 404 (same as hidden project).
 */
export function denyActionProjectMembership(
  actor: AuthenticatedActor,
  input: unknown,
): 404 | null {
  const projectId = readActionProjectId(input);
  if (!projectId) {
    return null;
  }
  if (isWorkspaceOwner(actor)) {
    return null;
  }
  if (!Object.hasOwn(actor.projects, projectId)) {
    return 404;
  }
  return null;
}