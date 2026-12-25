import { z } from 'zod';

import { getClientIp } from '../../../../../../../src/server/audit/client-ip.ts';
import { testWebhook } from '../../../../../../../src/server/delivery/webhook-config.ts';
import { defineRoute } from '../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../src/server/http/route-structured-input.ts';
import { resolveProjectResource } from '../../../../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../../../../src/server/projects/project-validation.ts';

// S6 P8 (design section 5): one signed ping to the stored URL, owner only, one per project per 10 s (429 otherwise).
// The answer is `{ ok: true }` or `{ ok: false, code }` with a fixed code (dns, blocked_address, tls, timeout,
// connect, invalid_url, or http_<status>). No URL, header, body or address is ever returned.
const emptySchema = z.object({}).strict();
const keyParamsSchema = z.object({ key: projectKeySchema }).strict();

export const POST = defineRoute({
  action: 'delivery.manage',
  methods: ['POST'],
  input: studioRouteInputSchema(emptySchema, emptySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    testWebhook({ db, actor, requestId, clientIp: getClientIp(request) }, input.params.key),
}).POST;
