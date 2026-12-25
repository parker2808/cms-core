import { z } from 'zod';

import { getClientIp } from '../../../../../../src/server/audit/client-ip.ts';
import { putWebhookConfig, readWebhookConfig } from '../../../../../../src/server/delivery/webhook-config.ts';
import { webhookPutBodySchema } from '../../../../../../src/server/delivery/webhook-config-body.ts';
import { defineRoute } from '../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../src/server/http/route-structured-input.ts';
import { resolveProjectResource } from '../../../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../../../src/server/projects/project-validation.ts';

// S6 P8 (design section 5). Owner only (delivery.manage). GET never returns a secret. PUT returns the new secret
// once, and only when it creates the webhook or rotates the secret (`Cache-Control: no-store` on every answer).
const emptySchema = z.object({}).strict();
const keyParamsSchema = z.object({ key: projectKeySchema }).strict();
const configInput = studioRouteInputSchema(webhookPutBodySchema, emptySchema, keyParamsSchema);

export const GET = defineRoute({
  action: 'delivery.manage',
  methods: ['GET'],
  input: configInput,
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    readWebhookConfig({ db, actor, requestId, clientIp: getClientIp(request) }, input.params.key),
}).GET;

export const PUT = defineRoute({
  action: 'delivery.manage',
  methods: ['PUT'],
  input: configInput,
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    putWebhookConfig(
      { db, actor, requestId, clientIp: getClientIp(request) },
      input.params.key,
      input.body,
    ),
}).PUT;
