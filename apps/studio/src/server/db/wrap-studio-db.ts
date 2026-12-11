import type { PrismaClient } from '../../generated/prisma/client.ts';
import type { Prisma } from '../../generated/prisma/client.ts';
import { lockOwnerRowsOnTransaction } from './owner-lock.ts';
import { removeMemberRowsOnTransaction } from './remove-member-rows.ts';
import type { StudioDb, StudioTx } from './studio-db-types.ts';

type PrismaTx = Prisma.TransactionClient;

const studioPrismaClients = new WeakMap<StudioDb, PrismaClient>();

/**
 * Db-module private accessor. Must not be re-exported from db/index.ts.
 * Only src/server/db/** and apps/studio/test/** may import this module.
 */
export function readPrismaClientInStudioDbModule(studio: StudioDb): PrismaClient {
  const client = studioPrismaClients.get(studio);
  if (!client) {
    throw new Error('StudioDb internal client missing');
  }
  return client;
}

function asStudioTx(tx: PrismaTx): StudioTx {
  return {
    member: tx.member,
    user: tx.user,
    account: tx.account,
    session: tx.session,
    auditLog: tx.auditLog,
    auditIp: tx.auditIp,
    rateLimitBucket: tx.rateLimitBucket,
    lockOwnerRows: (options) => lockOwnerRowsOnTransaction(tx, options),
    removeMemberRows: (memberId) => removeMemberRowsOnTransaction(tx, memberId),
  };
}

export function wrapPrismaClientAsStudioDb(client: PrismaClient): StudioDb {
  const studio: StudioDb = {
    member: client.member,
    user: client.user,
    account: client.account,
    session: client.session,
    auditLog: client.auditLog,
    auditIp: client.auditIp,
    rateLimitBucket: client.rateLimitBucket,
    $disconnect: () => client.$disconnect(),
    $transaction(fn, options) {
      return client.$transaction(async (tx) => fn(asStudioTx(tx)), options);
    },
  };
  studioPrismaClients.set(studio, client);
  return studio;
}