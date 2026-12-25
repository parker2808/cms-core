import { z } from 'zod';

// The POST body of both revert routes (S5 P11, design 2.5). It carries only the revision the client read:
// no document and no scope. The route is the scope, and the document comes from the latest release.
// Strict, so an unknown key is 422 for every signed-in actor, before authorization.

export const revertBodySchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();

export type RevertBody = z.infer<typeof revertBodySchema>;
