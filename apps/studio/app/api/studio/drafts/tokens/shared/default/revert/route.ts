import { z } from 'zod';

import { getClientIp } from '../../../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../../src/server/http/route-structured-input.ts';
import { releasePort } from '../../../../../../../../src/server/projects/project-resource.ts';
import { revertTokens } from '../../../../../../../../src/server/releases/revert.ts';
import { revertBodySchema } from '../../../../../../../../src/server/releases/revert-body.ts';

// S5 P11: POST /api/studio/drafts/tokens/shared/default/revert copies the latest release's shared document
// back into the shared draft (revertTokens, design 2.5). The shared layer is owner-only (draft.edit.shared),
// so every other signed-in actor is 403 (a member with no project read is 404 first, as in the PUT route).
// The body is the strict { expectedRevision } schema and carries no scope: the route is the shared layer.

const emptySchema = z.object({}).strict();

export const POST = defineRoute({
  action: 'draft.edit.shared',
  methods: ['POST'],
  input: studioRouteInputSchema(revertBodySchema, emptySchema, emptySchema),
  resolveResource: () => ({ scope: 'shared' }),
  handler: async ({ input, actor, db, requestId, request }) =>
    revertTokens(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      { scope: 'shared' },
      { expectedRevision: input.body.expectedRevision },
    ),
}).POST;
