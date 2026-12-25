import type { Prisma } from '../../generated/prisma/client.ts';

// S6 P9 (design section 6, Revision 1 R1.2 item 5 and R1.5): the Outbox drain's SQL. Rules of this module:
// - Every statement runs on a transaction handle (`tx`). The capability handle opens the transaction; this file never
//   opens one, so its functions are the statements of that transaction and nothing else.
// - Every time is the database clock (UTC_TIMESTAMP(3)); no Node clock reaches a claim, a lease or a backoff.
// - A claim is a counted raw UPDATE with the full predicate (status, due time or expired lease, attempts). Prisma
//   updateMany is not used as a compare-and-swap here. Only a count of exactly 1 means the row was claimed.
// - Every finish is a counted UPDATE guarded by the claim token and status `sending`. A finish that changes 0 rows
//   belongs to a claim that was lost (its lease expired and another drainer took the row); its result is discarded.
// - The stale decision reads Project, Channel and ProjectWebhook with locking reads, in the publish order (project,
//   channel, webhook), so it cannot decide on a state that a pointer change is still writing. No network call runs
//   inside that transaction.
// - Only fixed codes reach lastError. No URL, secret, signature, cipher or response body is read into this module.
// The limits come from the caller (delivery/outbox-policy.ts through the capability handle), so this file imports
// types only.

export type OutboxRow = {
  id: string;
  projectId: string;
  channelName: string;
  releaseId: string;
  channelRevision: number;
  event: string;
  attempts: number;
};

/** The policy values a statement needs, passed by the caller. */
export type OutboxLimits = { maxAttempts: number; leaseSeconds: number };

/** The decision a drainer takes under the locks. `send` carries what the signer needs; `stale` carries nothing. */
export type OutboxSendTarget = {
  kind: 'send';
  projectId: string;
  projectKey: string;
  channelName: string;
  event: string;
  releaseSeq: number;
  channelRevision: number;
  url: string;
  /** The secret that signs now: the previous one while its window is open, else the current one. */
  cipher: string;
  keyVer: number;
};

export type OutboxSendDecision = OutboxSendTarget | { kind: 'stale' };

/** How a claimed row leaves `sending`. Every value is a fixed code or a delay; nothing else is stored. */
export type OutboxFinish =
  | { kind: 'sent' }
  | { kind: 'stale' }
  | { kind: 'retry'; delaySeconds: number; code: string }
  | { kind: 'failed'; code: string }
  | { kind: 'release'; delaySeconds: number; code: string };

type OutboxTx = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

type RawRow = Omit<OutboxRow, 'channelRevision' | 'attempts'> & {
  channelRevision: number | bigint;
  attempts: number | bigint;
};

/** Up to `limit` due rows, oldest due first. A plain read: the claim, not this read, decides ownership. */
export async function findOutboxCandidatesOnTransaction(
  tx: OutboxTx,
  limit: number,
  maxAttempts: number,
): Promise<OutboxRow[]> {
  const rows = await tx.$queryRaw<RawRow[]>`
    SELECT \`id\`, \`projectId\`, \`channelName\`, \`releaseId\`, \`channelRevision\`, \`event\`, \`attempts\`
    FROM \`Outbox\`
    WHERE \`attempts\` < ${maxAttempts}
      AND ((\`status\` = 'pending' AND \`nextAttemptAt\` <= UTC_TIMESTAMP(3))
        OR (\`status\` = 'sending' AND \`lockedUntil\` < UTC_TIMESTAMP(3)))
    ORDER BY \`nextAttemptAt\` ASC, \`id\` ASC
    LIMIT ${limit}`;
  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    channelName: row.channelName,
    releaseId: row.releaseId,
    channelRevision: Number(row.channelRevision),
    event: row.event,
    attempts: Number(row.attempts),
  }));
}

/**
 * Claims one row: `pending` and due, or `sending` with an expired lease, and fewer than maxAttempts attempts.
 * Returns the attempts count after this claim (read back by this claim's token), or null when another drainer holds
 * the row or the row is no longer due.
 */
export async function claimOutboxRowOnTransaction(
  tx: OutboxTx,
  id: string,
  claimToken: string,
  limits: OutboxLimits,
): Promise<number | null> {
  const changed = await tx.$executeRaw`
    UPDATE \`Outbox\`
    SET \`status\` = 'sending',
      \`claimToken\` = ${claimToken},
      \`lockedUntil\` = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ${limits.leaseSeconds} SECOND),
      \`attempts\` = \`attempts\` + 1
    WHERE \`id\` = ${id}
      AND \`attempts\` < ${limits.maxAttempts}
      AND ((\`status\` = 'pending' AND \`nextAttemptAt\` <= UTC_TIMESTAMP(3))
        OR (\`status\` = 'sending' AND \`lockedUntil\` < UTC_TIMESTAMP(3)))`;
  if (changed !== 1) return null;
  const rows = await tx.$queryRaw<{ attempts: number | bigint }[]>`
    SELECT \`attempts\` FROM \`Outbox\` WHERE \`id\` = ${id} AND \`claimToken\` = ${claimToken}`;
  const attempts = rows[0]?.attempts;
  return attempts === undefined ? null : Number(attempts);
}

/**
 * A lease that expired after the last attempt will not be claimed again: the row becomes `failed` with the fixed code
 * `lease_expired`. Returns the number of rows changed.
 */
export async function failExhaustedLeasesOnTransaction(tx: OutboxTx, maxAttempts: number): Promise<number> {
  return tx.$executeRaw`
    UPDATE \`Outbox\`
    SET \`status\` = 'failed', \`claimToken\` = NULL, \`lockedUntil\` = NULL, \`lastError\` = 'lease_expired'
    WHERE \`status\` = 'sending'
      AND \`lockedUntil\` < UTC_TIMESTAMP(3)
      AND \`attempts\` >= ${maxAttempts}`;
}

/**
 * The decision for one claimed row, under locks (project, channel, then ProjectWebhook, FOR UPDATE). Stale when the
 * project, channel or release is gone, the webhook is missing or disabled, or the channel's revision or release is no
 * longer the row's. The previous secret is chosen only while its window is open, by the database clock.
 */
export async function readOutboxSendTargetOnTransaction(tx: OutboxTx, row: OutboxRow): Promise<OutboxSendDecision> {
  const projects = await tx.$queryRaw<{ id: string; key: string }[]>`
    SELECT \`id\`, \`key\` FROM \`Project\` WHERE \`id\` = ${row.projectId} FOR UPDATE`;
  const project = projects[0];
  if (!project) return { kind: 'stale' };

  const channels = await tx.$queryRaw<{ revision: number | bigint; releaseId: string | null }[]>`
    SELECT \`revision\`, \`releaseId\` FROM \`Channel\`
    WHERE \`projectId\` = ${row.projectId} AND \`name\` = ${row.channelName} FOR UPDATE`;
  const channel = channels[0];
  if (!channel) return { kind: 'stale' };

  const webhooks = await tx.$queryRaw<
    {
      url: string;
      enabled: boolean | number | bigint;
      secretCipher: string;
      keyVer: number | bigint;
      previousSecretCipher: string | null;
      previousKeyVer: number | bigint | null;
      previousExpiresAt: Date | null;
    }[]
  >`
    SELECT \`url\`, \`enabled\`, \`secretCipher\`, \`keyVer\`, \`previousSecretCipher\`, \`previousKeyVer\`,
      \`previousExpiresAt\`
    FROM \`ProjectWebhook\` WHERE \`projectId\` = ${row.projectId} FOR UPDATE`;
  const webhook = webhooks[0];
  if (!webhook || !(webhook.enabled === true || Number(webhook.enabled) === 1)) return { kind: 'stale' };

  if (channel.releaseId !== row.releaseId || Number(channel.revision) !== row.channelRevision) {
    return { kind: 'stale' };
  }

  const releases = await tx.$queryRaw<{ seq: number | bigint }[]>`
    SELECT \`seq\` FROM \`Release\` WHERE \`id\` = ${row.releaseId}`;
  const release = releases[0];
  if (!release) return { kind: 'stale' };

  // The window is compared with the database clock, the same clock the claim used.
  const clocks = await tx.$queryRaw<{ now: Date }[]>`SELECT UTC_TIMESTAMP(3) AS \`now\``;
  const now = clocks[0]?.now;
  if (!(now instanceof Date)) throw new Error('database clock unavailable');

  // Only while the window is open is the previous cipher used (and so only then decrypted by the drain).
  const previous =
    webhook.previousSecretCipher !== null &&
    webhook.previousKeyVer !== null &&
    webhook.previousExpiresAt !== null &&
    webhook.previousExpiresAt.getTime() > now.getTime()
      ? { cipher: webhook.previousSecretCipher, keyVer: Number(webhook.previousKeyVer) }
      : null;
  const secret = previous ?? { cipher: webhook.secretCipher, keyVer: Number(webhook.keyVer) };

  return {
    kind: 'send',
    projectId: project.id,
    projectKey: project.key,
    channelName: row.channelName,
    event: row.event,
    releaseSeq: Number(release.seq),
    channelRevision: row.channelRevision,
    url: webhook.url,
    cipher: secret.cipher,
    keyVer: secret.keyVer,
  };
}

/**
 * Moves one claimed row out of `sending`. Guarded by the claim token and `sending`: a row whose lease moved on is
 * untouched and the call returns false. A `release` finish gives the attempt back (attempts minus one), so a row that
 * could not be tried (a missing key) does not spend one, and holds the row for `delaySeconds` on the database clock so
 * it cannot starve the rows behind it.
 */
export async function finishOutboxRowOnTransaction(
  tx: OutboxTx,
  id: string,
  claimToken: string,
  finish: OutboxFinish,
): Promise<boolean> {
  let changed: number;
  switch (finish.kind) {
    case 'sent':
      changed = await tx.$executeRaw`
        UPDATE \`Outbox\`
        SET \`status\` = 'sent', \`sentAt\` = UTC_TIMESTAMP(3), \`claimToken\` = NULL, \`lockedUntil\` = NULL, \`lastError\` = NULL
        WHERE \`id\` = ${id} AND \`claimToken\` = ${claimToken} AND \`status\` = 'sending'`;
      break;
    case 'stale':
      changed = await tx.$executeRaw`
        UPDATE \`Outbox\`
        SET \`status\` = 'stale', \`claimToken\` = NULL, \`lockedUntil\` = NULL, \`lastError\` = NULL
        WHERE \`id\` = ${id} AND \`claimToken\` = ${claimToken} AND \`status\` = 'sending'`;
      break;
    case 'retry':
      changed = await tx.$executeRaw`
        UPDATE \`Outbox\`
        SET \`status\` = 'pending', \`claimToken\` = NULL, \`lockedUntil\` = NULL, \`lastError\` = ${finish.code},
          \`nextAttemptAt\` = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ${finish.delaySeconds} SECOND)
        WHERE \`id\` = ${id} AND \`claimToken\` = ${claimToken} AND \`status\` = 'sending'`;
      break;
    case 'failed':
      changed = await tx.$executeRaw`
        UPDATE \`Outbox\`
        SET \`status\` = 'failed', \`claimToken\` = NULL, \`lockedUntil\` = NULL, \`lastError\` = ${finish.code}
        WHERE \`id\` = ${id} AND \`claimToken\` = ${claimToken} AND \`status\` = 'sending'`;
      break;
    case 'release':
      changed = await tx.$executeRaw`
        UPDATE \`Outbox\`
        SET \`status\` = 'pending', \`claimToken\` = NULL, \`lockedUntil\` = NULL, \`lastError\` = ${finish.code},
          \`attempts\` = \`attempts\` - 1,
          \`nextAttemptAt\` = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ${finish.delaySeconds} SECOND)
        WHERE \`id\` = ${id} AND \`claimToken\` = ${claimToken} AND \`status\` = 'sending' AND \`attempts\` >= 1`;
      break;
  }
  return changed === 1;
}
