import { z } from 'zod';

import { getClientIp } from '../../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../src/server/http/route-structured-input.ts';
import { releasePort } from '../../../../../../../src/server/projects/project-resource.ts';
import { saveTokens } from '../../../../../../../src/server/tokens/save-tokens.ts';
import { parseTokenSaveBody } from '../../../../../../../src/server/tokens/token-doc.ts';
import { tokenSaveBodySchema } from '../../../../../../../src/server/tokens/token-save-body.ts';

// S4 P9a: PUT /api/studio/drafts/tokens/shared/default replaces the shared token document (saveTokens, P7).
// The shared layer is owner-only (draft.edit.shared). The body is checked by parseTokenSaveBody (P5)
// in the input schema (src/server/tokens/token-save-body.ts), so a bad body is 422 before authorization
// and before any token read, and is the same answer for every signed-in actor. The handler parses it
// again to get the typed document. The body never carries scope: the route is the shared layer.

const emptySchema = z.object({}).strict();

export const PUT = defineRoute({
  action: 'draft.edit.shared',
  methods: ['PUT'],
  input: studioRouteInputSchema(tokenSaveBodySchema, emptySchema, emptySchema),
  resolveResource: () => ({ scope: 'shared' }),
  handler: async ({ input, actor, db, requestId, request }) => {
    const parsed = parseTokenSaveBody(input.body);
    if (!parsed.ok) {
      // Not reachable: the input schema ran the same parse and answered 422 already.
      throw new Error('studio.token_body_unparsed');
    }
    return saveTokens(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      { scope: 'shared' },
      { expectedRevision: parsed.expectedRevision, doc: parsed.doc },
    );
  },
}).PUT;
