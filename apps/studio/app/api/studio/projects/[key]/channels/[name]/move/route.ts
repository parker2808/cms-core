import { z } from 'zod';

import { getClientIp } from '../../../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../../src/server/http/route-structured-input.ts';
import { moveChannel } from '../../../../../../../../src/server/projects/channel-pointer.ts';
import { noReleases, resolveProjectResource } from '../../../../../../../../src/server/projects/project-resource.ts';
import {
  channelMoveBodySchema,
  channelNameSchema,
  projectKeySchema,
} from '../../../../../../../../src/server/projects/project-validation.ts';

// S3 P15. The route declares `channel.move`; moveChannel enforces the reason's own action
// (`release.rollback` for a rollback, `channel.move` for a manual move). Both are owner-only.
// noReleases is the only production port until S5, so every move answers 422 release_not_found.
const emptySchema = z.object({}).strict();
const channelParamsSchema = z.object({ key: projectKeySchema, name: channelNameSchema }).strict();

export const POST = defineRoute({
  action: 'channel.move',
  methods: ['POST'],
  input: studioRouteInputSchema(channelMoveBodySchema, emptySchema, channelParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    moveChannel(
      { db, actor, requestId, clientIp: getClientIp(request), releases: noReleases },
      input.params.key,
      input.params.name,
      input.body,
    ),
}).POST;
