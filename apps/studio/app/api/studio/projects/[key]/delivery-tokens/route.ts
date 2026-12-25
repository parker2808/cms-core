import { z } from 'zod';

import { getClientIp } from '../../../../../../src/server/audit/client-ip.ts';
import { deliveryTokenCreateBodySchema } from '../../../../../../src/server/delivery/token-body.ts';
import { defineRoute } from '../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../src/server/http/route-structured-input.ts';
import { createDeliveryToken, listDeliveryTokens } from '../../../../../../src/server/projects/delivery-tokens.ts';
import { resolveProjectResource } from '../../../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../../../src/server/projects/project-validation.ts';

const emptySchema = z.object({}).strict();
const keyParamsSchema = z.object({ key: projectKeySchema }).strict();

// S6 P5: owner only (`delivery.manage`). The POST answer is the one place a token is shown; it is no-store like every
// authenticated answer, and nothing else in this route returns a token or a hash.
export const GET = defineRoute({
  action: 'delivery.manage',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema, emptySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    listDeliveryTokens({ db, actor, requestId, clientIp: getClientIp(request) }, input.params.key),
}).GET;

export const POST = defineRoute({
  action: 'delivery.manage',
  methods: ['POST'],
  successStatus: 201,
  input: studioRouteInputSchema(deliveryTokenCreateBodySchema, emptySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    createDeliveryToken(
      { db, actor, requestId, clientIp: getClientIp(request) },
      input.params.key,
      input.body,
    ),
}).POST;
