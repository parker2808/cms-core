import type { Resource } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/studio-db-types.ts';

/**
 * Resource id for a key that matches no project. Project ids are cuids, so no
 * assignment can match it: an editor gets the same 404 for an unknown key as
 * for an existing project they are not assigned to, and cannot tell them apart.
 */
export const UNKNOWN_PROJECT_RESOURCE_ID = '~unknown';

/**
 * Release access for the project and channel services (S3 P7 to P11, S5 P6).
 * - `lockNewest` takes the release head lock and returns the newest release id. It must be the first
 *   statement of any transaction that can add a `latest` channel (create project, add channel, change
 *   policy), so a project cannot appear while a publish runs (design S5 2.4 and 3).
 * - `exists` is a locking read by id. The column is case-insensitive, so it compares the stored id
 *   exactly. Move and rollback take no head lock: releases are immutable.
 */
export type ReleasePort = {
  lockNewest: (tx: StudioTx) => Promise<string | null>;
  exists: (tx: StudioTx, id: string) => Promise<boolean>;
};

/** The production port (S5 P6), built on the transaction's release locking helpers (S5 P5). */
export const releasePort: ReleasePort = {
  lockNewest: async (tx) => (await tx.lockReleaseHead()).releaseId,
  exists: async (tx, id) => {
    const row = await tx.lockReleaseById(id);
    return row !== null && row.id === id;
  },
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
