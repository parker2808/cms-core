import { z } from 'zod';

import { channelNameSchema } from '../projects/project-validation.ts';

// S6 P5 (design section 3): request bodies and path ids of the delivery token routes. Strict: an unknown field is
// a 422 before any lookup. The label is free text for the owner's own reference; it is never a secret.

export const DELIVERY_TOKEN_LABEL_MAX_LENGTH = 60;

export const deliveryTokenCreateBodySchema = z
  .object({
    label: z.string().trim().min(1).max(DELIVERY_TOKEN_LABEL_MAX_LENGTH),
    channelName: channelNameSchema.nullable().optional(),
  })
  .strict();

/** A token id is a row id from the database (a cuid in practice); anything longer or odd is refused before a read. */
export const deliveryTokenIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export type DeliveryTokenCreateBody = z.infer<typeof deliveryTokenCreateBodySchema>;
