import { z } from 'zod';

import { getClientIp } from '../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../src/server/http/route-structured-input.ts';
import { releasePort, resolveProjectResource } from '../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../src/server/projects/project-validation.ts';
import { readTokens, type TokenReadTarget } from '../../../../src/server/tokens/read-tokens.ts';

// S4 P8: GET /api/studio/tokens?scope=shared|<project key>. Read only, over readTokens (P6).
// `shared` is a reserved project key, so the literal is tried first and no project can collide.
// defineRoute authorizes the resource with can() before the handler; an unknown project resolves
// to a resource no member is assigned to, so members get the same 404 as for an unassigned project.
// readTokens checks again (owners pass the route check for any key, and an unknown key is 404 there).

const emptySchema = z.object({}).strict();
const tokenQuerySchema = z
  .object({ scope: z.union([z.literal('shared'), projectKeySchema]) })
  .strict();

export const GET = defineRoute({
  action: 'project.read',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema, tokenQuerySchema, emptySchema),
  resolveResource: ({ query }, { db }) =>
    query.scope === 'shared' ? { scope: 'shared' } : resolveProjectResource(db, query.scope),
  handler: async ({ input, actor, db, requestId, request }) => {
    const target: TokenReadTarget =
      input.query.scope === 'shared'
        ? { scope: 'shared' }
        : { scope: 'project', key: input.query.scope };
    return readTokens(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      target,
    );
  },
}).GET;
