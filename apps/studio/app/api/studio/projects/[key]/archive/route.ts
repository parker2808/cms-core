import { z } from 'zod';

import { getClientIp } from '../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../src/server/http/route-structured-input.ts';
import { releasePort, resolveProjectResource } from '../../../../../../src/server/projects/project-resource.ts';
import {
  projectArchiveBodySchema,
  projectKeySchema,
} from '../../../../../../src/server/projects/project-validation.ts';
import { archiveProject } from '../../../../../../src/server/projects/update-project.ts';

const emptySchema = z.object({}).strict();
const keyParamsSchema = z.object({ key: projectKeySchema }).strict();

export const POST = defineRoute({
  action: 'project.manage',
  methods: ['POST'],
  input: studioRouteInputSchema(projectArchiveBodySchema, emptySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    archiveProject(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.params.key,
      input.body.confirmKey,
    ),
}).POST;
