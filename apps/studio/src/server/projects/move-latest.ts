import { z } from 'zod';

import type { StudioTx } from '../db/studio-db-types.ts';
import { releaseIdSchema } from './project-validation.ts';

// S3 P17. Runs inside the caller's transaction (S5 publish). No caller in this PR.

const nonEmptyIdSchema = z.string().min(1);

export type MoveLatestForPublishInput = {
  releaseId: string;
  actorId: string;
  auditId: string;
  at: Date;
};

/**
 * Points every active `latest` channel not already on `releaseId` at it (P16b, under the project and
 * channel locks; S5 P4 stamps `updatedById` with `actorId`), then writes the `ChannelMove` history in one
 * createMany: one row per moved channel, reason `publish`, from the channel's previous release, to
 * `releaseId`, carrying `actorId`, `auditId` and `at`. Returns the number of channels moved; zero moves
 * write no history rows and make no createMany call. The helper has no runtime check, so the three ids
 * are validated first: a bad value throws before any read, lock or write.
 */
export async function moveLatestForPublish(
  tx: StudioTx,
  input: MoveLatestForPublishInput,
): Promise<number> {
  const releaseId = releaseIdSchema.parse(input.releaseId);
  const actorId = nonEmptyIdSchema.parse(input.actorId);
  const auditId = nonEmptyIdSchema.parse(input.auditId);

  const moved = await tx.moveLatestChannels(releaseId, actorId);
  if (moved.length > 0) {
    await tx.channelMove.createMany({
      data: moved.map((row) => ({
        projectKey: row.projectKey,
        channelName: row.channelName,
        fromRelease: row.fromRelease,
        toRelease: releaseId,
        reason: 'publish',
        actorId,
        auditId,
        at: input.at,
      })),
    });
  }
  return moved.length;
}
