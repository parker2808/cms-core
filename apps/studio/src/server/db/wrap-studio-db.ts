import type { PrismaClient } from '../../generated/prisma/client.ts';
import type { Prisma } from '../../generated/prisma/client.ts';
import { moveLatestRowsOnTransaction } from './move-latest-rows.ts';
import { lockOwnerRowsOnTransaction } from './owner-lock.ts';
import { lockProjectOnTransaction } from './project-lock.ts';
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

function isScalarValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint' ||
    value instanceof Date
  );
}

/** Shallow copy read once; any non-scalar field not in `exempt` throws. */
function scalarOnlyCopy(value: unknown, exempt: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('write data must be a plain object');
  }
  const copy: Record<string, unknown> = { ...value };
  for (const [key, field] of Object.entries(copy)) {
    if (!isScalarValue(field) && !exempt.includes(key)) {
      throw new Error(`nested write not allowed: ${key}`);
    }
  }
  return copy;
}

/** Checks each named field (default `data`) and passes the checked copy to the bound op. */
function guard<F>(fn: F, fields: readonly string[] = ['data'], exempt: readonly string[] = []): F {
  const raw = fn as (args: unknown) => unknown;
  const guarded = (args: unknown): unknown => {
    if (args === undefined || args === null) return raw(args);
    if (typeof args !== 'object') throw new Error('write data must be a plain object');
    const next: Record<string, unknown> = { ...args };
    for (const field of fields) {
      if (next[field] !== undefined) {
        next[field] = scalarOnlyCopy(next[field], exempt);
      }
    }
    return raw(next);
  };
  return guarded as F;
}

/**
 * Draft.updateMany must pin one row: `where` carries `id` (string) and `revision` (integer) as scalars,
 * so no operator object (`in`, `not`, ...) can widen it and the revision compare-and-swap cannot be
 * dropped (S4 P7). `where` is copied once, so a getter cannot change it after the check.
 */
function guardDraftUpdateMany<F>(fn: F): F {
  const guarded = guard(fn, ['data'], DRAFT_JSON_EXEMPT) as (args: unknown) => unknown;
  const scoped = (args: unknown): unknown => {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw new Error('write data must be a plain object');
    }
    const copy: Record<string, unknown> = { ...args };
    const where = copy.where;
    if (typeof where !== 'object' || where === null || Array.isArray(where)) {
      throw new Error('draft updateMany where must be a plain object');
    }
    const pinned: Record<string, unknown> = { ...where };
    if (typeof pinned.id !== 'string' || !Number.isInteger(pinned.revision)) {
      throw new Error('draft updateMany where must pin id and revision');
    }
    return guarded({ ...copy, where: pinned });
  };
  return scoped as F;
}

/**
 * Plain literal of bound allowed ops. Literals (not a string list) so tsc rejects
 * both a missing and an extra op. Raw delegates are never returned. Write ops
 * accept scalar fields only (no nested relation writes); auditLog.meta is Json.
 */
function narrowDelegates(c: PrismaTx) {
  return {
    member: {
      findUnique: c.member.findUnique.bind(c.member),
      create: guard(c.member.create.bind(c.member)),
      update: guard(c.member.update.bind(c.member)),
      updateMany: guard(c.member.updateMany.bind(c.member)),
    },
    user: {
      create: guard(c.user.create.bind(c.user)),
      findUnique: c.user.findUnique.bind(c.user),
      update: guard(c.user.update.bind(c.user)),
    },
    account: {
      create: guard(c.account.create.bind(c.account)),
      findFirst: c.account.findFirst.bind(c.account),
    },
    session: {
      create: guard(c.session.create.bind(c.session)),
      findUnique: c.session.findUnique.bind(c.session),
      findMany: c.session.findMany.bind(c.session),
      update: guard(c.session.update.bind(c.session)),
      delete: c.session.delete.bind(c.session),
      deleteMany: c.session.deleteMany.bind(c.session),
    },
    auditLog: {
      create: guard(c.auditLog.create.bind(c.auditLog), ['data'], ['meta']),
      findMany: c.auditLog.findMany.bind(c.auditLog),
    },
    auditIp: {
      create: guard(c.auditIp.create.bind(c.auditIp)),
    },
    rateLimitBucket: {
      findUnique: c.rateLimitBucket.findUnique.bind(c.rateLimitBucket),
      upsert: guard(c.rateLimitBucket.upsert.bind(c.rateLimitBucket), ['create', 'update']),
    },
    project: {
      findUnique: c.project.findUnique.bind(c.project),
      findMany: c.project.findMany.bind(c.project),
    },
    channel: {
      findMany: c.channel.findMany.bind(c.channel),
    },
    channelMove: {
      findMany: c.channelMove.findMany.bind(c.channelMove),
    },
    draft: {
      findUnique: c.draft.findUnique.bind(c.draft),
      findMany: c.draft.findMany.bind(c.draft),
    },
  } satisfies Omit<StudioDb, '$transaction' | '$disconnect'>;
}

/** Project.imageHosts is a Json column: its array value is the only non-scalar write field allowed. */
const PROJECT_JSON_EXEMPT = ['imageHosts'] as const;

/** Draft.doc is a Json column: its object value is the only non-scalar write field allowed (S4 P4). */
const DRAFT_JSON_EXEMPT = ['doc'] as const;

/** Tx-only writes (P1-D1, P1-D2): each goes through guard, so a transaction is the only write path. */
function asStudioTx(tx: PrismaTx): StudioTx {
  const d = narrowDelegates(tx);
  return {
    ...d,
    member: { ...d.member, findMany: tx.member.findMany.bind(tx.member) },
    project: {
      ...d.project,
      create: guard(tx.project.create.bind(tx.project), ['data'], PROJECT_JSON_EXEMPT),
      update: guard(tx.project.update.bind(tx.project), ['data'], PROJECT_JSON_EXEMPT),
    },
    channel: {
      ...d.channel,
      create: guard(tx.channel.create.bind(tx.channel)),
      updateMany: guard(tx.channel.updateMany.bind(tx.channel)),
      deleteMany: guard(tx.channel.deleteMany.bind(tx.channel)),
    },
    channelMove: {
      ...d.channelMove,
      create: guard(tx.channelMove.create.bind(tx.channelMove)),
    },
    draft: {
      ...d.draft,
      create: guard(tx.draft.create.bind(tx.draft), ['data'], DRAFT_JSON_EXEMPT),
      updateMany: guardDraftUpdateMany(tx.draft.updateMany.bind(tx.draft)),
    },
    lockOwnerRows: (options) => lockOwnerRowsOnTransaction(tx, options),
    lockProject: (key) => lockProjectOnTransaction(tx, key),
    moveLatestChannels: (releaseId) => moveLatestRowsOnTransaction(tx, releaseId),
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
