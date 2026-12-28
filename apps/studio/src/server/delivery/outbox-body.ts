import { z } from 'zod';

import { channelNameSchema } from '../projects/project-validation.ts';

// S6 P9 (design section 6): the owner's Outbox list and resync inputs. Both schemas are strict: an unknown key is a
// 422 before any read. The cursor is an opaque token from a previous page (see outbox-service.ts).

export const outboxListQuerySchema = z
  .object({
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,200}$/)
      .optional(),
  })
  .strict();

export const outboxResyncBodySchema = z.object({ channelName: channelNameSchema }).strict();

export type OutboxResyncBody = z.infer<typeof outboxResyncBodySchema>;
