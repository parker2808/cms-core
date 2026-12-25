import { z } from 'zod';

// The POST body of the restore-to-draft route (S5 P12, design 2.5). It carries only the draft-set checksum the
// client read on /review: no document and no scope. The release is the route's path id. Strict, so an unknown
// key is 422 for every signed-in actor, before authorization.

export const restoreBodySchema = z
  .object({
    expectedDraftSetChecksum: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export type RestoreBody = z.infer<typeof restoreBodySchema>;
