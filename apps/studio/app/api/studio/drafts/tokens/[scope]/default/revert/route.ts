import { z } from 'zod';

import { getClientIp } from '../../../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../../src/server/http/route-structured-input.ts';
import { releasePort, resolveProjectResource } from '../../../../../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../../../../../src/server/projects/project-validation.ts';
import { revertTokens } from '../../../../../../../../src/server/releases/revert.ts';
import { revertBodySchema } from '../../../../../../../../src/server/releases/revert-body.ts';

// S5 P11: POST /api/studio/drafts/tokens/[scope]/default/revert copies the latest release's document for
// one project back into its draft (revertTokens, design 2.5). The scope is the path key, checked by
// projectKeySchema, so `ALPHA` and the reserved `shared` are 422 for every signed-in actor. The body is the
// strict { expectedRevision } schema. The resource is the path's project: an unknown key and an unassigned
// key are both 404. draft.edit is for an editor of that project: a viewer gets 403.

const emptySchema = z.object({}).strict();
const scopeParamsSchema = z.object({ scope: projectKeySchema }).strict();

export const POST = defineRoute({
  action: 'draft.edit',
  methods: ['POST'],
  input: studioRouteInputSchema(revertBodySchema, emptySchema, scopeParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.scope),
  handler: async ({ input, actor, db, requestId, request }) =>
    revertTokens(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      { scope: 'project', key: input.params.scope },
      { expectedRevision: input.body.expectedRevision },
    ),
}).POST;
