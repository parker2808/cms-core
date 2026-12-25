import { z } from 'zod';

import { WEBHOOK_URL_MAX_LENGTH } from './webhook-target.ts';

// S6 P8 (design section 5): the PUT body of the project webhook. Every field is optional; the service decides
// what a combination means (a first save needs a url, dropPrevious needs rotateSecret, and so on). The URL is
// checked by parseWebhookUrl in the service, before any lock is taken.
export const webhookPutBodySchema = z
  .object({
    url: z.string().max(WEBHOOK_URL_MAX_LENGTH).optional(),
    enabled: z.boolean().optional(),
    rotateSecret: z.boolean().optional(),
    dropPrevious: z.boolean().optional(),
  })
  .strict();

export type WebhookPutBody = z.infer<typeof webhookPutBodySchema>;
