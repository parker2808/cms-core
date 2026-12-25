import { z } from 'zod';

import { getClientIp } from '../../../../../../../src/server/audit/client-ip.ts';
import { afterResponse } from '../../../../../../../src/server/delivery/after-response.ts';
import { scheduleOutboxDrain } from '../../../../../../../src/server/delivery/drain.ts';
import { outboxResyncBodySchema } from '../../../../../../../src/server/delivery/outbox-body.ts';
import { resyncChannel } from '../../../../../../../src/server/delivery/outbox-service.ts';
import { defineRoute } from '../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../src/server/http/route-structured-input.ts';
import { resolveProjectResource } from '../../../../../../../src/server/projects/project-resource.ts';
import { projectKeySchema } from '../../../../../../../src/server/projects/project-validation.ts';

const emptySchema = z.object({}).strict();
const keyParamsSchema = z.object({ key: projectKeySchema }).strict();

// S6 P9 (design section 6): POST /api/studio/projects/[key]/outbox/resync { channelName } queues one new row for the
// channel's current pointer and answers 201 with { channelName, channelRevision, queued }. Owner only (`delivery.manage`).
// 422 for an unknown body key or a channel with no release, 409 when the project's webhook is not enabled. The drain
// runs after the answer.
export const POST = defineRoute({
  action: 'delivery.manage',
  methods: ['POST'],
  successStatus: 201,
  input: studioRouteInputSchema(outboxResyncBodySchema, emptySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) => {
    const result = await resyncChannel(
      { db, actor, requestId, clientIp: getClientIp(request) },
      input.params.key,
      input.body.channelName,
    );
    await scheduleOutboxDrain(db, afterResponse);
    return result;
  },
}).POST;
