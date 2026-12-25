import { z } from 'zod';

import { getClientIp } from '../../../../../../../../src/server/audit/client-ip.ts';
import { afterResponse } from '../../../../../../../../src/server/delivery/after-response.ts';
import { scheduleOutboxDrain } from '../../../../../../../../src/server/delivery/drain.ts';
import { defineRoute } from '../../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../../src/server/http/route-structured-input.ts';
import { moveChannel } from '../../../../../../../../src/server/projects/channel-pointer.ts';
import { releasePort, resolveProjectResource } from '../../../../../../../../src/server/projects/project-resource.ts';
import {
  channelMoveBodySchema,
  channelNameSchema,
  projectKeySchema,
} from '../../../../../../../../src/server/projects/project-validation.ts';

// S3 P15. The route declares `channel.move`; moveChannel enforces the reason's own action
// (`release.rollback` for a rollback, `channel.move` for a manual move). Both are owner-only.
// The production release port (S5 P6) reads the release rows. A move to an id no release row carries
// answers 422 release_not_found; an existing release is accepted. The move takes no release head lock.
const emptySchema = z.object({}).strict();
const channelParamsSchema = z.object({ key: projectKeySchema, name: channelNameSchema }).strict();

export const POST = defineRoute({
  action: 'channel.move',
  methods: ['POST'],
  input: studioRouteInputSchema(channelMoveBodySchema, emptySchema, channelParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) => {
    const result = await moveChannel(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.params.key,
      input.params.name,
      input.body,
    );
    // S6 P9: a real move queued a row; a no-op queued nothing and needs no drain.
    if (result.changed) await scheduleOutboxDrain(db, afterResponse);
    return result;
  },
}).POST;
