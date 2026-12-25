import { z } from 'zod';

import { getClientIp } from '../../../../../../../../src/server/audit/client-ip.ts';
import { deliveryTokenIdSchema } from '../../../../../../../../src/server/delivery/token-body.ts';
import { defineRoute } from '../../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../../src/server/http/route-structured-input.ts';
import { revokeDeliveryToken } from '../../../../../../../../src/server/projects/delivery-tokens.ts';
import { resolveProjectResource } from '../../../../../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../../../../../src/server/projects/project-validation.ts';

const emptySchema = z.object({}).strict();
const tokenParamsSchema = z.object({ key: projectKeySchema, id: deliveryTokenIdSchema }).strict();

// S6 P5: owner only (`delivery.manage`). A token id of another project is 404, the same as an unknown id.
export const POST = defineRoute({
  action: 'delivery.manage',
  methods: ['POST'],
  input: studioRouteInputSchema(emptySchema, emptySchema, tokenParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    revokeDeliveryToken(
      { db, actor, requestId, clientIp: getClientIp(request) },
      input.params.key,
      input.params.id,
    ),
}).POST;
