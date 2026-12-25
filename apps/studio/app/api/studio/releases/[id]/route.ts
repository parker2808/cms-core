import { z } from 'zod';

import { getClientIp } from '../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../src/server/http/route-structured-input.ts';
import { getRelease, releaseIdParamSchema } from '../../../../../src/server/releases/read-releases.ts';

// S5 P10: GET /api/studio/releases/[id] is one release with its visible items and their documents (design 2.6).
// Authorized as `project.read` on the shared layer, like the list: an unassigned member is 404 and anonymous 401.
// An unknown id, or one that does not match the stored id exactly, is 404. The id is checked for shape first, so a
// malformed one is 422. A non-owner never sees notes, checksum or createdById, and their counts cover only the
// items they can see.
const emptySchema = z.object({}).strict();
const paramsSchema = z.object({ id: releaseIdParamSchema }).strict();

export const GET = defineRoute({
  action: 'project.read',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema, emptySchema, paramsSchema),
  resolveResource: () => ({ scope: 'shared' }),
  handler: async ({ input, actor, db, requestId, request }) =>
    getRelease(
      { db, actor, requestId, clientIp: getClientIp(request), route: '/api/studio/releases/[id]' },
      input.params.id,
    ),
}).GET;
