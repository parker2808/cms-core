import { z } from 'zod';

import { getClientIp } from '../../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../src/server/http/route-structured-input.ts';
import { releasePort, resolveProjectResource } from '../../../../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../../../../src/server/projects/project-validation.ts';
import { saveTokens } from '../../../../../../../src/server/tokens/save-tokens.ts';
import { parseTokenSaveBody } from '../../../../../../../src/server/tokens/token-doc.ts';
import { tokenSaveBodySchema } from '../../../../../../../src/server/tokens/token-save-body.ts';

// S4 P9b: PUT /api/studio/drafts/tokens/[scope]/default replaces one project's token override (saveTokens, P7).
// The scope comes from the path only, checked by projectKeySchema: `ALPHA` and the reserved `shared` are
// 422 for every signed-in actor, before authorization. The body uses the same input schema as the shared
// route (P9a), so a refused body is 422 for every actor, whether or not the project exists. The resource
// is the path's project, so an unknown key and an unassigned key are both 404 with the same body and
// headers (design X4). draft.edit is for an editor of that project: a viewer gets 403.

const emptySchema = z.object({}).strict();
const scopeParamsSchema = z.object({ scope: projectKeySchema }).strict();

export const PUT = defineRoute({
  action: 'draft.edit',
  methods: ['PUT'],
  input: studioRouteInputSchema(tokenSaveBodySchema, emptySchema, scopeParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.scope),
  handler: async ({ input, actor, db, requestId, request }) => {
    const parsed = parseTokenSaveBody(input.body);
    if (!parsed.ok) {
      // Not reachable: the input schema ran the same parse and answered 422 already.
      throw new Error('studio.token_body_unparsed');
    }
    return saveTokens(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      { scope: 'project', key: input.params.scope },
      { expectedRevision: parsed.expectedRevision, doc: parsed.doc },
    );
  },
}).PUT;
