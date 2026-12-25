import { z } from 'zod';

import { getClientIp } from '../../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../src/server/http/route-structured-input.ts';
import { diffReleases, releaseIdParamSchema } from '../../../../../../../src/server/releases/read-releases.ts';

// S5 P10: GET /api/studio/releases/[id]/diff/[other] compares two releases (design 2.6). `[id]` is the "before" side
// and `[other]` the "after" side, so the rows say what changed going from [id] to [other], as `git diff` reads.
// Authorized as `project.read` on the shared layer: an unassigned member is 404 and anonymous 401. Both ids must
// exist exactly, else 404. The counts and rows cover only the items the viewer can see.
const emptySchema = z.object({}).strict();
const paramsSchema = z.object({ id: releaseIdParamSchema, other: releaseIdParamSchema }).strict();

export const GET = defineRoute({
  action: 'project.read',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema, emptySchema, paramsSchema),
  resolveResource: () => ({ scope: 'shared' }),
  handler: async ({ input, actor, db, requestId, request }) =>
    diffReleases(
      { db, actor, requestId, clientIp: getClientIp(request), route: '/api/studio/releases/[id]/diff/[other]' },
      input.params.id,
      input.params.other,
    ),
}).GET;
