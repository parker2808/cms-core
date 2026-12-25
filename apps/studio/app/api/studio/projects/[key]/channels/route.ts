import { z } from 'zod';

import { getClientIp } from '../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../src/server/http/route-structured-input.ts';
import { addChannel } from '../../../../../../src/server/projects/channel-crud.ts';
import { releasePort, resolveProjectResource } from '../../../../../../src/server/projects/project-resource.ts';
import {
  channelCreateBodySchema,
  projectKeySchema,
} from '../../../../../../src/server/projects/project-validation.ts';
import { listChannels } from '../../../../../../src/server/projects/read-projects.ts';

const emptySchema = z.object({}).strict();
const keyParamsSchema = z.object({ key: projectKeySchema }).strict();

export const GET = defineRoute({
  action: 'project.read',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema, emptySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    listChannels(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.params.key,
    ),
}).GET;

export const POST = defineRoute({
  action: 'channel.manage',
  methods: ['POST'],
  input: studioRouteInputSchema(channelCreateBodySchema, emptySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    addChannel(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.params.key,
      input.body,
    ),
}).POST;
