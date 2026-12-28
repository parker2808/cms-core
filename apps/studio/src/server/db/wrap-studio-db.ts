import type { PrismaClient } from '../../generated/prisma/client.ts';
import type { Prisma } from '../../generated/prisma/client.ts';
import { countChannelHistoryOnTransaction } from './channel-history-lock.ts';
import { countActiveDeliveryTokensOnTransaction, lockDeliveryTokenOnTransaction } from './delivery-token-lock.ts';
import { lockDraftOnTransaction } from './draft-lock.ts';
import { moveLatestRowsOnTransaction } from './move-latest-rows.ts';
import { enqueueOutboxOnTransaction } from './outbox-enqueue.ts';
import { lockOwnerRowsOnTransaction } from './owner-lock.ts';
import { lockProjectOnTransaction } from './project-lock.ts';
import { lockAllDraftsOnTransaction, lockAllProjectsOnTransaction, lockLatestChannelsOnTransaction } from './publish-lock.ts';
import {
  advanceReleaseHeadOnTransaction,
  lockReleaseByIdempotencyKeyOnTransaction,
  lockReleaseByIdOnTransaction,
  lockReleaseHeadOnTransaction,
  lockReleaseItemsOnTransaction,
  readReleaseByIdOnTransaction,
  readReleaseHeadOnTransaction,
  readReleaseItemsOnTransaction,
  readReleasePageOnTransaction,
  readReleaseRecordOnTransaction,
} from './release-lock.ts';
import { removeMemberRowsOnTransaction } from './remove-member-rows.ts';
import type { StudioDb, StudioTx } from './studio-db-types.ts';
import { lockProjectWebhookOnTransaction } from './webhook-lock.ts';
import { countRecentWebhookTestsOnTransaction } from './webhook-test-lock.ts';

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

/**
 * Rebuilds a value as plain data before Prisma sees it: fresh objects and arrays, own keys read once,
 * Date and scalars kept. A function, symbol, class instance or `toJSON` key is refused by path, never
 * dropped: any of them could make Prisma serialise something other than what was checked (S4 P4 review).
 */
function plainCopy(value: unknown, path: string): unknown {
  if (value === null || value === undefined) return value;
  const kind = typeof value;
  if (kind === 'string' || kind === 'number' || kind === 'boolean' || kind === 'bigint') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) {
    // Only a plain Array whose own keys are exactly '0'..'length-1' in order: no subclass, no extra own
    // key such as toJSON, no holes (a hole plus an extra key would still match a length-only check).
    if (Object.getPrototypeOf(value) !== Array.prototype) throw new Error(`unsupported value: ${path}`);
    const keys = Object.keys(value);
    if (keys.length !== value.length || keys.some((key, index) => key !== String(index))) {
      throw new Error(`unsupported value: ${path}`);
    }
    const list: unknown[] = [];
    for (let index = 0; index < value.length; index += 1) {
      list.push(plainCopy(value[index], `${path}[${index}]`));
    }
    return list;
  }
  if (kind !== 'object') throw new Error(`unsupported value: ${path}`);
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Error(`unsupported value: ${path}`);
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    const at = path === '' ? key : `${path}.${key}`;
    if (key === 'toJSON' || key === '__proto__') throw new Error(`unsupported value: ${at}`);
    out[key] = plainCopy(field, at);
  }
  return out;
}

/** Read and other unguarded ops: plain args only, so a hook on args or where never reaches Prisma. */
function plainArgs<F>(fn: F): F {
  const raw = fn as (args: unknown) => unknown;
  const wrapped = (args: unknown): unknown =>
    typeof args === 'object' && args !== null ? raw(plainCopy(args, '')) : raw(args);
  return wrapped as F;
}

/** Checks each named field (default `data`), then passes a plain rebuild of the whole args to the bound op. */
function guard<F>(fn: F, fields: readonly string[] = ['data'], exempt: readonly string[] = []): F {
  const raw = fn as (args: unknown) => unknown;
  const guarded = (args: unknown): unknown => {
    if (args === undefined || args === null) return raw(args);
    if (typeof args !== 'object' || Array.isArray(args)) throw new Error('write data must be a plain object');
    const next: Record<string, unknown> = { ...args };
    for (const field of fields) {
      if (next[field] !== undefined) {
        next[field] = scalarOnlyCopy(next[field], exempt);
      }
    }
    return raw(plainCopy(next, ''));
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
    // Read each own key once; anything other than where and data (a toJSON hook included) is refused by name.
    const { where, data, ...rest } = { ...args } as Record<string, unknown>;
    const extraArg = Object.keys(rest)[0];
    if (extraArg !== undefined) {
      throw new Error(`draft updateMany only accepts where and data: ${extraArg}`);
    }
    if (typeof where !== 'object' || where === null || Array.isArray(where)) {
      throw new Error('draft updateMany where must be a plain object');
    }
    const keys: Record<string, unknown> = { ...where };
    const extraWhere = Object.keys(keys).find((key) => key !== 'id' && key !== 'revision');
    if (extraWhere !== undefined) {
      throw new Error(`draft updateMany where takes only id and revision: ${extraWhere}`);
    }
    if (typeof keys.id !== 'string' || !Number.isInteger(keys.revision)) {
      throw new Error('draft updateMany where must pin id and revision');
    }
    // A new where from the two checked values: no caller object reaches Prisma.
    return guarded({ where: { id: keys.id, revision: keys.revision }, data });
  };
  return scoped as F;
}

/**
 * createMany takes `data` (an array of plain rows) and optionally a boolean `skipDuplicates`; any other
 * key throws (S5 P4). The array passes plainCopy's shape check (plain Array, own keys 0..length-1 only,
 * so no hole and no extra key reaches Prisma). Each row is then scalarOnlyCopy (no nested write, apart
 * from the Json fields in `exempt`) and plainCopy (fresh values). Arguments are copied once, so a getter
 * cannot change them after the check.
 */
function guardCreateMany<F>(fn: F, exempt: readonly string[] = []): F {
  const raw = fn as (args: unknown) => unknown;
  const guarded = (args: unknown): unknown => {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw new Error('createMany args must be a plain object');
    }
    const { data, skipDuplicates, ...rest } = { ...args } as Record<string, unknown>;
    const extraArg = Object.keys(rest)[0];
    if (extraArg !== undefined) {
      throw new Error(`createMany only accepts data and skipDuplicates: ${extraArg}`);
    }
    if (!Array.isArray(data)) throw new Error('createMany data must be an array');
    if (skipDuplicates !== undefined && typeof skipDuplicates !== 'boolean') {
      throw new Error('createMany skipDuplicates must be a boolean');
    }
    const shape = plainCopy(data, 'data') as unknown[];
    const rows = shape.map((row, index) => plainCopy(scalarOnlyCopy(row, exempt), `data[${index}]`));
    return raw(skipDuplicates === undefined ? { data: rows } : { data: rows, skipDuplicates });
  };
  return guarded as F;
}

/**
 * Plain literal of bound allowed ops. Literals (not a string list) so tsc rejects
 * both a missing and an extra op. Raw delegates are never returned. Write ops
 * accept scalar fields only (no nested relation writes); auditLog.meta is Json.
 */
function narrowDelegates(c: PrismaTx) {
  return {
    member: {
      findUnique: plainArgs(c.member.findUnique.bind(c.member)),
      create: guard(c.member.create.bind(c.member)),
      update: guard(c.member.update.bind(c.member)),
      updateMany: guard(c.member.updateMany.bind(c.member)),
    },
    user: {
      create: guard(c.user.create.bind(c.user)),
      findUnique: plainArgs(c.user.findUnique.bind(c.user)),
      update: guard(c.user.update.bind(c.user)),
    },
    account: {
      create: guard(c.account.create.bind(c.account)),
      findFirst: plainArgs(c.account.findFirst.bind(c.account)),
    },
    session: {
      create: guard(c.session.create.bind(c.session)),
      findUnique: plainArgs(c.session.findUnique.bind(c.session)),
      findMany: plainArgs(c.session.findMany.bind(c.session)),
      update: guard(c.session.update.bind(c.session)),
      delete: plainArgs(c.session.delete.bind(c.session)),
      deleteMany: plainArgs(c.session.deleteMany.bind(c.session)),
    },
    auditLog: {
      create: guard(c.auditLog.create.bind(c.auditLog), ['data'], ['meta']),
      findMany: plainArgs(c.auditLog.findMany.bind(c.auditLog)),
    },
    auditIp: {
      create: guard(c.auditIp.create.bind(c.auditIp)),
    },
    rateLimitBucket: {
      findUnique: plainArgs(c.rateLimitBucket.findUnique.bind(c.rateLimitBucket)),
      upsert: guard(c.rateLimitBucket.upsert.bind(c.rateLimitBucket), ['create', 'update']),
    },
    project: {
      findUnique: plainArgs(c.project.findUnique.bind(c.project)),
      findMany: plainArgs(c.project.findMany.bind(c.project)),
    },
    channel: {
      findMany: plainArgs(c.channel.findMany.bind(c.channel)),
    },
    channelMove: {
      findMany: plainArgs(c.channelMove.findMany.bind(c.channelMove)),
    },
    draft: {
      findUnique: plainArgs(c.draft.findUnique.bind(c.draft)),
      findMany: plainArgs(c.draft.findMany.bind(c.draft)),
    },
    projectWebhook: {
      findUnique: plainArgs(c.projectWebhook.findUnique.bind(c.projectWebhook)),
    },
    deliveryToken: {
      findMany: plainArgs(c.deliveryToken.findMany.bind(c.deliveryToken)),
    },
    // S6 P9: the owner's Outbox list (plain read). Writes are raw and live in db/outbox-claim.ts.
    outbox: {
      findMany: plainArgs(c.outbox.findMany.bind(c.outbox)),
    },
  } satisfies Omit<StudioDb, '$transaction' | '$disconnect'>;
}

/**
 * DeliveryToken.updateMany (S6 P5, revoke) must pin one row of one project and set only revokedAt: `where` carries
 * `id` and `projectId` (strings) and `revokedAt: null` as scalars, and `data` carries only a Date `revokedAt`. No
 * operator object can widen it, so a revoke cannot touch another project's token.
 */
function guardDeliveryTokenUpdateMany<F>(fn: F): F {
  const raw = fn as (args: unknown) => unknown;
  const scoped = (args: unknown): unknown => {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw new Error('write data must be a plain object');
    }
    const { where, data, ...rest } = { ...args } as Record<string, unknown>;
    const extraArg = Object.keys(rest)[0];
    if (extraArg !== undefined) {
      throw new Error(`deliveryToken updateMany only accepts where and data: ${extraArg}`);
    }
    if (typeof where !== 'object' || where === null || Array.isArray(where)) {
      throw new Error('deliveryToken updateMany where must be a plain object');
    }
    const keys: Record<string, unknown> = { ...where };
    const extraWhere = Object.keys(keys).find((key) => key !== 'id' && key !== 'projectId' && key !== 'revokedAt');
    if (extraWhere !== undefined) {
      throw new Error(`deliveryToken updateMany where takes only id, projectId and revokedAt: ${extraWhere}`);
    }
    if (typeof keys.id !== 'string' || typeof keys.projectId !== 'string' || keys.revokedAt !== null) {
      throw new Error('deliveryToken updateMany where must pin id, projectId and an unrevoked row');
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new Error('deliveryToken updateMany data must be a plain object');
    }
    const fields: Record<string, unknown> = { ...(data as Record<string, unknown>) };
    const extraData = Object.keys(fields).find((key) => key !== 'revokedAt');
    if (extraData !== undefined || !(fields.revokedAt instanceof Date)) {
      throw new Error('deliveryToken updateMany data only sets revokedAt');
    }
    // A new where and data from the checked values: no caller object reaches Prisma.
    return raw(
      plainCopy({ where: { id: keys.id, projectId: keys.projectId, revokedAt: null }, data: { revokedAt: fields.revokedAt } }, ''),
    );
  };
  return scoped as F;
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
    member: { ...d.member, findMany: plainArgs(tx.member.findMany.bind(tx.member)) },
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
      createMany: guardCreateMany(tx.channelMove.createMany.bind(tx.channelMove)),
    },
    draft: {
      ...d.draft,
      create: guard(tx.draft.create.bind(tx.draft), ['data'], DRAFT_JSON_EXEMPT),
      updateMany: guardDraftUpdateMany(tx.draft.updateMany.bind(tx.draft)),
    },
    // S6 P8: the transaction has no plain read of ProjectWebhook; create and the CAS updateMany only.
    projectWebhook: {
      create: guard(tx.projectWebhook.create.bind(tx.projectWebhook)),
      updateMany: guard(tx.projectWebhook.updateMany.bind(tx.projectWebhook)),
    },
    deliveryToken: {
      ...d.deliveryToken,
      create: guard(tx.deliveryToken.create.bind(tx.deliveryToken)),
      updateMany: guardDeliveryTokenUpdateMany(tx.deliveryToken.updateMany.bind(tx.deliveryToken)),
    },
    lockOwnerRows: (options) => lockOwnerRowsOnTransaction(tx, options),
    lockProject: (key) => lockProjectOnTransaction(tx, key),
    lockProjectWebhook: (projectId) => lockProjectWebhookOnTransaction(tx, projectId),
    lockDraft: (key) => lockDraftOnTransaction(tx, key),
    moveLatestChannels: (releaseId, actorId) => moveLatestRowsOnTransaction(tx, releaseId, actorId),
    removeMemberRows: (memberId) => removeMemberRowsOnTransaction(tx, memberId),
    release: {
      create: guard(tx.release.create.bind(tx.release)),
    },
    // ItemBlob.doc is Json, the only non-scalar field a createMany row may carry (S5 P5, R1.4).
    itemBlob: {
      createMany: guardCreateMany(tx.itemBlob.createMany.bind(tx.itemBlob), ['doc']),
    },
    releaseItem: {
      createMany: guardCreateMany(tx.releaseItem.createMany.bind(tx.releaseItem)),
    },
    releaseProjectChecksum: {
      createMany: guardCreateMany(tx.releaseProjectChecksum.createMany.bind(tx.releaseProjectChecksum)),
    },
    lockReleaseHead: () => lockReleaseHeadOnTransaction(tx),
    readReleaseHead: () => readReleaseHeadOnTransaction(tx),
    readReleaseById: (id) => readReleaseByIdOnTransaction(tx, id),
    readReleaseItems: (releaseId, itemCount) => readReleaseItemsOnTransaction(tx, releaseId, itemCount),
    readReleaseRecord: (id) => readReleaseRecordOnTransaction(tx, id),
    readReleasePage: (beforeSeq) => readReleasePageOnTransaction(tx, beforeSeq),
    advanceReleaseHead: (releaseId, seq) => advanceReleaseHeadOnTransaction(tx, releaseId, seq),
    lockReleaseById: (id) => lockReleaseByIdOnTransaction(tx, id),
    lockReleaseByIdempotencyKey: (idempotencyKey) => lockReleaseByIdempotencyKeyOnTransaction(tx, idempotencyKey),
    lockReleaseItems: (releaseId, itemCount) => lockReleaseItemsOnTransaction(tx, releaseId, itemCount),
    lockAllProjects: () => lockAllProjectsOnTransaction(tx),
    lockLatestChannels: () => lockLatestChannelsOnTransaction(tx),
    lockAllDrafts: () => lockAllDraftsOnTransaction(tx),
    enqueueOutbox: (scope) => enqueueOutboxOnTransaction(tx, scope),
    countChannelHistoryForUpdate: (projectKey, channelName) =>
      countChannelHistoryOnTransaction(tx, projectKey, channelName),
    countActiveDeliveryTokensForUpdate: (projectId) => countActiveDeliveryTokensOnTransaction(tx, projectId),
    countRecentWebhookTestsForUpdate: (projectId, since) => countRecentWebhookTestsOnTransaction(tx, projectId, since),
    lockDeliveryToken: (projectId, tokenId) => lockDeliveryTokenOnTransaction(tx, projectId, tokenId),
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
