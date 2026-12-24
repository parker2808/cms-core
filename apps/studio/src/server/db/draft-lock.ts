import type { Prisma } from '../../generated/prisma/client.ts';

export type DraftLockKey = { kind: string; scope: string; key: string };

export type LockedDraft = { id: string; doc: unknown; revision: number };

type DraftLockTx = Pick<Prisma.TransactionClient, '$queryRaw'>;

/**
 * Locks the draft row for (kind, scope, key) on the caller's transaction and returns it, or null when
 * no row exists (S4 P7, P11). This is a current read: TiDB plain reads use the transaction-start
 * snapshot, so a save that began before another commit would see the old revision and document.
 * Callers decide the revision check only from this row, and take the document from it too. The
 * document is read as text and parsed, so the result is the stored JSON whatever the driver does
 * with Json columns in raw queries.
 */
export async function lockDraftOnTransaction(tx: DraftLockTx, key: DraftLockKey): Promise<LockedDraft | null> {
  const rows = await tx.$queryRaw<Array<{ id: string; doc: string; revision: number }>>`
    SELECT \`id\`, CAST(\`doc\` AS CHAR) AS \`doc\`, \`revision\`
    FROM \`Draft\`
    WHERE \`kind\` = ${key.kind} AND \`scope\` = ${key.scope} AND \`key\` = ${key.key}
    FOR UPDATE`;
  const row = rows[0];
  if (row === undefined) return null;
  return { id: row.id, doc: JSON.parse(row.doc), revision: row.revision };
}
