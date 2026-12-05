import { randomUUID } from 'node:crypto';

import type { Prisma } from '../generated/prisma/client.js';
import { validateRevalidatePageKey, validateRevalidateVersion } from './config.js';

export async function enqueueRevalidateDelivery(
  tx: Prisma.TransactionClient,
  input: { pageKey: string; version: number; nowUnix?: number },
): Promise<void> {
  validateRevalidatePageKey(input.pageKey);
  validateRevalidateVersion(input.version);
  const signedAt = input.nowUnix ?? Math.floor(Date.now() / 1000);
  await tx.revalidateDelivery.create({
    data: {
      deliveryId: randomUUID(),
      pageKey: input.pageKey,
      version: input.version,
      signedAt,
      state: 'pending',
      nextAttemptAt: new Date(),
    },
  });
}