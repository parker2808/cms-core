import { z } from 'zod';

import { getClientIp } from '../../../../../../src/server/audit/client-ip.ts';
import { afterResponse } from '../../../../../../src/server/delivery/after-response.ts';
import { scheduleReadTriggeredDrain } from '../../../../../../src/server/delivery/drain.ts';
import { outboxListQuerySchema } from '../../../../../../src/server/delivery/outbox-body.ts';
import { listOutbox } from '../../../../../../src/server/delivery/outbox-service.ts';
import { defineRoute } from '../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../src/server/http/route-structured-input.ts';
import { resolveProjectResource } from '../../../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../../../src/server/projects/project-validation.ts';

const emptySchema = z.object({}).strict();
const keyParamsSchema = z.object({ key: projectKeySchema }).strict();

// S6 P9 (design section 6): GET /api/studio/projects/[key]/outbox?cursor= lists the project's Outbox rows, newest first,
// 20 per page. Owner only (`delivery.manage`): anyone else is 403 (assigned) or 404 (unassigned), anonymous 401. The
// answer carries status, attempts, the fixed lastError code and times; never a URL, secret, signature or body. The
// list is also a drain trigger, at most once per 60 s per instance.
export const GET = defineRoute({
  action: 'delivery.manage',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema, outboxListQuerySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) => {
    const page = await listOutbox(
      { db, actor, requestId, clientIp: getClientIp(request) },
      input.params.key,
      input.query.cursor ?? null,
    );
    await scheduleReadTriggeredDrain(db, afterResponse, Date.now());
    return page;
  },
}).GET;
