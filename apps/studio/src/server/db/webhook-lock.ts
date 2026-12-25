import type { Prisma } from '../../generated/prisma/client.ts';

// S6 P8 (design section 5, Revision 1 R1.2 item 4): the ProjectWebhook row, locked FOR UPDATE on the caller's
// transaction. A plain read sees the transaction-start snapshot on TiDB, so every rotation decision reads this row
// with a locking read after the project lock. Read only; the writes are on the transaction's ProjectWebhook delegate.

export type LockedProjectWebhook = {
  projectId: string;
  url: string;
  secretCipher: string;
  keyVer: number;
  previousSecretCipher: string | null;
  previousKeyVer: number | null;
  previousExpiresAt: Date | null;
  enabled: boolean;
};

type WebhookLockTx = Pick<Prisma.TransactionClient, '$queryRaw'>;

type RawWebhookRow = Omit<LockedProjectWebhook, 'enabled' | 'keyVer' | 'previousKeyVer' | 'previousExpiresAt'> & {
  keyVer: number | bigint;
  previousKeyVer: number | bigint | null;
  previousExpiresAt: Date | null;
  enabled: boolean | number | bigint;
};

/** Returns the row for the project, or null when it has no webhook. Locks it for update. */
export async function lockProjectWebhookOnTransaction(
  tx: WebhookLockTx,
  projectId: string,
): Promise<LockedProjectWebhook | null> {
  const rows = await tx.$queryRaw<RawWebhookRow[]>`
    SELECT \`projectId\`, \`url\`, \`secretCipher\`, \`keyVer\`, \`previousSecretCipher\`, \`previousKeyVer\`,
      \`previousExpiresAt\`, \`enabled\`
    FROM \`ProjectWebhook\`
    WHERE \`projectId\` = ${projectId}
    FOR UPDATE`;
  const row = rows[0];
  if (!row) return null;
  return {
    projectId: row.projectId,
    url: row.url,
    secretCipher: row.secretCipher,
    keyVer: Number(row.keyVer),
    previousSecretCipher: row.previousSecretCipher,
    previousKeyVer: row.previousKeyVer === null ? null : Number(row.previousKeyVer),
    previousExpiresAt: row.previousExpiresAt === null ? null : new Date(row.previousExpiresAt),
    enabled: row.enabled === true || Number(row.enabled) === 1,
  };
}
