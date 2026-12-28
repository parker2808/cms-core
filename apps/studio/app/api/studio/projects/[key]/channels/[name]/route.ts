import { z } from 'zod';

import { getClientIp } from '../../../../../../../src/server/audit/client-ip.ts';
import { afterResponse } from '../../../../../../../src/server/delivery/after-response.ts';
import { scheduleOutboxDrain } from '../../../../../../../src/server/delivery/drain.ts';
import { defineRoute } from '../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../src/server/http/route-structured-input.ts';
import { deleteChannel } from '../../../../../../../src/server/projects/channel-crud.ts';
import { changePolicy } from '../../../../../../../src/server/projects/channel-pointer.ts';
import { releasePort, resolveProjectResource } from '../../../../../../../src/server/projects/project-resource.ts';
import {
  channelDeleteBodySchema,
  channelNameSchema,
  channelPolicyBodySchema,
  projectKeySchema,
} from '../../../../../../../src/server/projects/project-validation.ts';

const emptySchema = z.object({}).strict();
const channelParamsSchema = z.object({ key: projectKeySchema, name: channelNameSchema }).strict();

export const PATCH = defineRoute({
  action: 'channel.manage',
  methods: ['PATCH'],
  input: studioRouteInputSchema(channelPolicyBodySchema, emptySchema, channelParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) => {
    const result = await changePolicy(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.params.key,
      input.params.name,
      input.body,
    );
    // S6 P9: only a policy change that moved the pointer queued a row (a re-pin included).
    if (result.changed) await scheduleOutboxDrain(db, afterResponse);
    return result;
  },
}).PATCH;

export const DELETE = defineRoute({
  action: 'channel.manage',
  methods: ['DELETE'],
  input: studioRouteInputSchema(channelDeleteBodySchema, emptySchema, channelParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    deleteChannel(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.params.key,
      input.params.name,
      input.body.confirmName,
    ),
}).DELETE;
