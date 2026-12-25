import { z } from 'zod';

import { getClientIp } from '../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../src/server/http/route-structured-input.ts';
import { releasePort, resolveProjectResource } from '../../../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../../../src/server/projects/project-validation.ts';
import { applyTokenImport, previewTokenImport } from '../../../../../../src/server/tokens/import-tokens.ts';
import { tokenImportBodySchema } from '../../../../../../src/server/tokens/token-import-body.ts';

// S4 P12b: POST /api/studio/tokens/[scope]/import previews a pasted theme CSS against one project's override
// (previewTokenImport, P11), or applies it when the body has `apply` (applyTokenImport, P11). The scope comes
// from the path only, checked by projectKeySchema: `ALPHA` and the reserved `shared` are 422 for every
// signed-in actor, before authorization (the static `shared` segment is the shared route, P12a). The body uses
// the same input schema as the shared route, so a refused body is 422 for every actor, whether or not the
// project exists. The resource is the path's project, so an unknown key and an unassigned key are both 404
// with the same body and headers (design X4). draft.edit is for an editor of that project: a viewer gets 403.
// A preview writes nothing. An apply that is stale is 409 and writes and audits nothing. The response carries
// the counts and name lists the service returns, with the same limit as the shared route (P12a): an ignored
// entry is up to 80 characters of pasted text that was not accepted. For malformed CSS it can include part of a
// value. It goes only to the caller and is not stored or logged by the route; any UI must render it as text. The
// response has no field holding the full paste. The body never carries scope.

const emptySchema = z.object({}).strict();
const scopeParamsSchema = z.object({ scope: projectKeySchema }).strict();

export const POST = defineRoute({
  action: 'draft.edit',
  methods: ['POST'],
  input: studioRouteInputSchema(tokenImportBodySchema, emptySchema, scopeParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.scope),
  handler: async ({ input, actor, db, requestId, request }) => {
    const ctx = { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort };
    const target = { scope: 'project', key: input.params.scope } as const;
    const { css, apply } = input.body;

    if (apply === undefined) {
      const result = await previewTokenImport(ctx, target, css);
      if (!result.ok) {
        // Not reachable: the input schema caps css at the parser's own limit, and answered 422 already.
        throw new Error('studio.import_css_unparsed');
      }
      return result.preview;
    }

    const result = await applyTokenImport(ctx, target, { css, expectedRevision: apply.expectedRevision });
    if (!result.ok) {
      // Not reachable, as above.
      throw new Error('studio.import_css_unparsed');
    }
    return {
      scope: result.scope,
      revision: result.revision,
      changed: result.changed,
      acceptedCount: result.acceptedCount,
      ignoredCount: result.ignoredCount,
    };
  },
}).POST;
