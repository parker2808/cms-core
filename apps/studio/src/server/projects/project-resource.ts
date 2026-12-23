import type { Resource } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/studio-db-types.ts';

/**
 * Resource id for a key that matches no project. Project ids are cuids, so no
 * assignment can match it: an editor gets the same 404 for an unknown key as
 * for an existing project they are not assigned to, and cannot tell them apart.
 */
export const UNKNOWN_PROJECT_RESOURCE_ID = '~unknown';

/** Release reads used by the S3 services. Taken as current reads under the project lock (S3 Revision 1, item 3). */
export type ReleasePort = {
  newestId: (tx: StudioTx) => Promise<string | null>;
  exists: (tx: StudioTx, id: string) => Promise<boolean>;
};

/** The only production port until S5: no release exists, so move and rollback answer 422 release_not_found. */
export const noReleases: ReleasePort = {
  newestId: async () => null,
  exists: async () => false,
};

/**
 * Route resource for a project key (S3 P6). Reads only the id, then `can()` decides.
 * `async` so a database failure is a rejected promise (503), never a synchronous throw (422).
 */
export async function resolveProjectResource(
  db: Pick<StudioDb, 'project'>,
  key: string,
): Promise<Resource> {
  const row = await db.project.findUnique({ where: { key }, select: { id: true } });
  return { projectId: row?.id ?? UNKNOWN_PROJECT_RESOURCE_ID, scope: 'project' };
}
