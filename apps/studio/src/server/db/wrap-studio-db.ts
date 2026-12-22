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

/**
 * Plain literal of bound allowed ops. Literals (not a string list) so tsc rejects
 * both a missing and an extra op. Raw delegates are never returned.
 */
function narrowDelegates(c: PrismaTx) {
  return {
    member: {
      findUnique: c.member.findUnique.bind(c.member),
      create: c.member.create.bind(c.member),
      update: c.member.update.bind(c.member),
      updateMany: c.member.updateMany.bind(c.member),
    },
    user: {
      create: c.user.create.bind(c.user),
      findUnique: c.user.findUnique.bind(c.user),
      update: c.user.update.bind(c.user),
    },
    account: {
      create: c.account.create.bind(c.account),
      findFirst: c.account.findFirst.bind(c.account),
    },
    session: {
      create: c.session.create.bind(c.session),
      findUnique: c.session.findUnique.bind(c.session),
      findMany: c.session.findMany.bind(c.session),
      update: c.session.update.bind(c.session),
      delete: c.session.delete.bind(c.session),
      deleteMany: c.session.deleteMany.bind(c.session),
    },
    auditLog: {
      create: c.auditLog.create.bind(c.auditLog),
      findMany: c.auditLog.findMany.bind(c.auditLog),
    },
    auditIp: {
      create: c.auditIp.create.bind(c.auditIp),
    },
    rateLimitBucket: {
      findUnique: c.rateLimitBucket.findUnique.bind(c.rateLimitBucket),
      upsert: c.rateLimitBucket.upsert.bind(c.rateLimitBucket),
    },
  } satisfies Omit<StudioDb, '$transaction' | '$disconnect'>;
}

function asStudioTx(tx: PrismaTx): StudioTx {
  const d = narrowDelegates(tx);
  return {
    ...d,
    member: { ...d.member, findMany: tx.member.findMany.bind(tx.member) },
    lockOwnerRows: (options) => lockOwnerRowsOnTransaction(tx, options),
    removeMemberRows: (memberId) => removeMemberRowsOnTransaction(tx, memberId),
  };
}

export function wrapPrismaClientAsStudioDb(client: PrismaClient): StudioDb {
  const studio: StudioDb = {
    ...narrowDelegates(client),
    $disconnect: () => client.$disconnect(),
    $transaction(fn, options) {
      return client.$transaction(async (tx) => fn(asStudioTx(tx)), options);
    },
  };
  studioPrismaClients.set(studio, client);
  return studio;
}
