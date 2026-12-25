import { randomUUID } from 'node:crypto';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb } from '../src/server/db/index.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';
import {
  buildSnapshot,
  type DraftRow,
  draftSetChecksum,
  hashCanonical,
  type PreviousItem,
  releaseChecksum,
} from '../src/server/releases/release-doc.ts';

// S5 P7 test fixtures: a fake database that runs a transaction on a copy of the world and commits the copy
// only when the callback returns. A throw discards the copy, so rollback is observable: the log records
// `rollback`, and the committed world is unchanged. Reads and writes are logged in order. Plain reads done
// for the sizing count are not logged, so the log holds only the publish's own steps.

// Spacing only. A colour in the shared layer changes the dark resolution of the accent (resolveTokens uses the
// light value when no dark is given), and the default accent text then fails dark contrast. That block is
// correct behaviour; these fixtures are chosen to publish, so the checks pass for the defaults and the docs.
export const ALPHA_DOC = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.5 } } } };
export const SHARED_DOC = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.25 } } } };
export const ALPHA_BLOB = hashCanonical(ALPHA_DOC);
export const SHARED_BLOB = hashCanonical(SHARED_DOC);
export const MANIFEST_HASH = releaseChecksum([
  { kind: 'tokens', scope: 'alpha', key: 'default', checksum: ALPHA_BLOB },
  { kind: 'tokens', scope: 'shared', key: 'default', checksum: SHARED_BLOB },
]);
/** The publish idempotency key for the tests: a fresh lowercase UUID per run (no literal key in the source). */
export const KEY = randomUUID();
export const OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
export const MEMBER: AuthenticatedActor = { memberId: 'm-member', role: 'member', projects: { alpha: 'editor' } };
export const T0 = Date.UTC(2026, 11, 25, 10, 0, 0);

export type Item = { releaseId: string; kind: string; scope: string; key: string; blobChecksum: string };
export type Stored = {
  id: string;
  seq: number;
  checksum: string;
  itemCount: number;
  sizeBytes: number;
  idempotencyKey: string;
  bodyHash: string;
  notes: string | null;
};
export type Project = { id: string; key: string; status: string; packageVersion: string | null };
export type Channel = { projectKey: string; channelName: string; releaseId: string | null; projectStatus: string };

export type World = {
  head: { releaseId: string | null; seq: number };
  projects: Project[];
  channels: Channel[];
  drafts: DraftRow[];
  releases: Stored[];
  items: Item[];
  blobs: Record<string, unknown>;
  audits: Array<Record<string, unknown>>;
  opsErrors: Array<Record<string, unknown>>;
  channelMoves: Array<Record<string, unknown>>;
  /** Scopes handed to tx.enqueueOutbox (S6 P7), in call order. */
  outboxScopes: Array<Record<string, unknown>>;
  releaseChecksums: Array<Record<string, unknown>>;
  releaseCreated: Array<Record<string, unknown>>;
  log: string[];
};

export type Controls = {
  /** Thrown when a transaction begins, one per entry. The sizing count (the first transaction) is never affected. */
  beginErrors?: unknown[];
  /** Thrown once by a named op inside a transaction (for example `auditLog.create`). */
  failOn?: Record<string, unknown[]>;
  /** The read-back of a first release returns docs that do not hash to their checksums. */
  corruptReadBack?: boolean;
  /** Every `$transaction` options argument, in order (sizing first). */
  txOptions?: unknown[];
};

export function baseWorld(over: Partial<World> = {}): World {
  return {
    head: { releaseId: null, seq: 0 },
    projects: [
      { id: 'p-alpha', key: 'alpha', status: 'active', packageVersion: '0.2.0' },
      { id: 'p-beta', key: 'beta', status: 'active', packageVersion: '0.2.0' },
      { id: 'p-gamma', key: 'gamma', status: 'archived', packageVersion: '0.2.0' },
    ],
    channels: [
      { projectKey: 'alpha', channelName: 'production', releaseId: null, projectStatus: 'active' },
      { projectKey: 'beta', channelName: 'production', releaseId: null, projectStatus: 'active' },
    ],
    drafts: [
      { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_DOC, revision: 1 },
      { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_DOC, revision: 3 },
    ],
    releases: [],
    items: [],
    blobs: {},
    audits: [],
    opsErrors: [],
    channelMoves: [],
    outboxScopes: [],
    releaseChecksums: [],
    releaseCreated: [],
    log: [],
    ...over,
  };
}

/** The release that holds the worked example at seq 1 (its drafts are unchanged). */
export function releasedWorld(over: Partial<World> = {}): World {
  return baseWorld({
    head: { releaseId: 'rel-1', seq: 1 },
    releases: [
      {
        id: 'rel-1',
        seq: 1,
        checksum: MANIFEST_HASH,
        itemCount: 2,
        sizeBytes: 207,
        idempotencyKey: 'older-key-release-one',
        bodyHash: 'b'.repeat(64),
        notes: null,
      },
    ],
    items: [
      { releaseId: 'rel-1', kind: 'tokens', scope: 'alpha', key: 'default', blobChecksum: ALPHA_BLOB },
      { releaseId: 'rel-1', kind: 'tokens', scope: 'shared', key: 'default', blobChecksum: SHARED_BLOB },
    ],
    blobs: { [ALPHA_BLOB]: ALPHA_DOC, [SHARED_BLOB]: SHARED_DOC },
    ...over,
  });
}

/**
 * The draft-set checksum the publish must match for this world: the same functions the service calls, applied
 * to the committed state. A test uses it to reach the check it is about, not to re-test the checksum.
 */
export function expectedChecksum(world: World): string {
  const previousItems: PreviousItem[] =
    world.head.releaseId === null
      ? []
      : world.items
          .filter((item) => item.releaseId === world.head.releaseId)
          .map((item) => ({
            kind: item.kind,
            scope: item.scope,
            key: item.key,
            blobChecksum: item.blobChecksum,
            doc: world.blobs[item.blobChecksum],
          }));
  const snapshot = buildSnapshot({
    drafts: world.drafts,
    previousItems,
    projects: world.projects.map(({ key, status }) => ({ key, status })),
  });
  return draftSetChecksum({
    baseSeq: world.head.seq,
    checksumDrafts: snapshot.checksumDrafts,
    channels: world.channels
      .filter((channel) => channel.projectStatus === 'active')
      .map((channel) => ({ projectKey: channel.projectKey, channelName: channel.channelName, releaseId: channel.releaseId })),
  });
}

function copyWorld(world: World): World {
  const { log, ...rest } = world;
  return { ...structuredClone(rest), log };
}

/** Copies the committed fields back to `live`. The log is shared by reference and is never copied. */
function commit(live: World, work: World): void {
  const rest: Partial<World> = { ...work };
  delete rest.log;
  Object.assign(live, structuredClone(rest));
}

/** The sizing count and the checks read through plain reads; they are not logged. */
function plainReads(work: World) {
  return {
    readReleaseHead: async () => ({ ...work.head }),
    readReleaseById: async (id: string) => {
      const row = work.releases.find((release) => release.id === id);
      return row === undefined ? null : row;
    },
    draft: { findMany: async () => work.drafts.map((draft) => ({ id: draft.id })) },
    channel: { findMany: async () => work.channels.map((channel) => ({ id: channel.channelName })) },
  };
}

function transactionFor(work: World, controls: Controls) {
  const fail = (name: string) => {
    const queue = controls.failOn?.[name];
    if (queue !== undefined && queue.length > 0) throw queue.shift();
  };
  const lock = (name: string) => work.log.push(`lock:${name}`);
  return {
    ...plainReads(work),
    lockReleaseHead: async () => {
      lock('lockReleaseHead');
      return { ...work.head };
    },
    lockReleaseByIdempotencyKey: async (key: string) => {
      lock('lockReleaseByIdempotencyKey');
      return work.releases.find((release) => release.idempotencyKey === key) ?? null;
    },
    lockAllProjects: async () => {
      lock('lockAllProjects');
      return work.projects.map((project) => ({ ...project }));
    },
    lockLatestChannels: async () => {
      lock('lockLatestChannels');
      return work.channels
        .filter((channel) => channel.projectStatus === 'active')
        .map((channel) => ({ projectKey: channel.projectKey, channelName: channel.channelName, releaseId: channel.releaseId }));
    },
    lockAllDrafts: async () => {
      lock('lockAllDrafts');
      return work.drafts.map((draft) => ({ ...draft }));
    },
    lockReleaseById: async (id: string) => {
      lock('lockReleaseById');
      return work.releases.find((release) => release.id === id) ?? null;
    },
    lockReleaseItems: async (releaseId: string, itemCount: number) => {
      lock('lockReleaseItems');
      const rows = work.items.filter((item) => item.releaseId === releaseId);
      if (rows.length !== itemCount) {
        throw Object.assign(new Error('release items: row count differs from itemCount'), {
          code: 'RELEASE_ITEMS_MISMATCH',
        });
      }
      // With no prior release, every item read here is the new release, the one the read-back verifies.
      const corrupt = controls.corruptReadBack === true && work.head.releaseId === null;
      return rows.map((item) => ({
        kind: item.kind,
        scope: item.scope,
        key: item.key,
        blobChecksum: item.blobChecksum,
        doc: corrupt ? { tampered: true } : work.blobs[item.blobChecksum],
      }));
    },
    itemBlob: {
      createMany: async ({ data }: { data: Array<{ checksum: string; doc: unknown }> }) => {
        work.log.push('itemBlob.createMany');
        for (const row of data) {
          if (!(row.checksum in work.blobs)) work.blobs[row.checksum] = row.doc;
        }
      },
    },
    release: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        fail('release.create');
        work.log.push('release.create');
        const row = { id: `rel-${String(data.seq)}`, ...data } as unknown as Stored;
        work.releases.push(row);
        work.releaseCreated.push(data);
        return { id: row.id };
      },
    },
    releaseItem: {
      createMany: async ({ data }: { data: Item[] }) => {
        work.log.push('releaseItem.createMany');
        work.items.push(...data);
      },
    },
    releaseProjectChecksum: {
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
        work.log.push('releaseProjectChecksum.createMany');
        work.releaseChecksums.push(...data);
      },
    },
    advanceReleaseHead: async (releaseId: string, seq: number) => {
      work.log.push('advanceReleaseHead');
      work.head = { releaseId, seq };
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        fail('auditLog.create');
        work.log.push('auditLog.create');
        work.audits.push(data);
        return { id: `audit-${String(work.audits.length)}` };
      },
    },
    moveLatestChannels: async (releaseId: string) => {
      work.log.push('moveLatestChannels');
      const moved: Array<{ projectKey: string; channelName: string; fromRelease: string | null }> = [];
      for (const channel of work.channels) {
        if (channel.projectStatus === 'active' && channel.releaseId !== releaseId) {
          moved.push({ projectKey: channel.projectKey, channelName: channel.channelName, fromRelease: channel.releaseId });
          channel.releaseId = releaseId;
        }
      }
      return moved;
    },
    projectWebhook: {
      create: async () => null,
      findUnique: async () => null,
      updateMany: async () => ({ count: 0 }),
    },
    outbox: { findMany: async () => [] },
    channelMove: {
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
        work.log.push('channelMove.createMany');
        work.channelMoves.push(...data);
      },
    },
    // S6 P7: the enqueue runs last, after the moves, on the same transaction; the fixture only records its scope.
    enqueueOutbox: async (scope: Record<string, unknown>) => {
      fail('enqueueOutbox');
      work.log.push('enqueueOutbox');
      work.outboxScopes.push(scope);
      return 0;
    },
  };
}

const noop = () => Promise.resolve(undefined);
/** Any model delegate: every op resolves to undefined. The wrap only binds ops at construction. */
const anyDelegate = new Proxy({}, { get: () => noop });

/** A stub Prisma client. Its opsError.create writes to `live`; every other model is a no-op delegate. */
function stubClient(live: World) {
  const opsError = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      live.log.push('opsError.create');
      live.opsErrors.push(data);
      return data;
    },
  };
  return new Proxy(
    {},
    { get: (_target, prop) => (prop === 'opsError' ? opsError : prop === '$disconnect' ? noop : anyDelegate) },
  );
}

/**
 * A real StudioDb (wrapPrismaClientAsStudioDb over the stub client), so the OpsError recorder reads its client
 * as production does. `$transaction` runs on a copy; the db-level `auditLog` writes straight to `live`.
 */
export function fakeDb(live: World, controls: Controls = {}): StudioDb {
  let transactions = 0;
  const overrides = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => {
      controls.txOptions?.push(options);
      transactions += 1;
      if (transactions > 1 && controls.beginErrors !== undefined && controls.beginErrors.length > 0) {
        live.log.push('begin:failed');
        throw controls.beginErrors.shift();
      }
      const work = copyWorld(live);
      try {
        const result = await fn(transactionFor(work, controls));
        commit(live, work);
        return result;
      } catch (error) {
        live.log.push('rollback');
        throw error;
      }
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        live.log.push('db.auditLog.create');
        live.audits.push(data);
        return { id: `audit-int-${String(live.audits.length)}` };
      },
    },
  };
  const studio = wrapPrismaClientAsStudioDb(stubClient(live) as never);
  return Object.assign(studio, overrides) as unknown as StudioDb;
}

export function clockAt(calls: { count: number }, lateAfter: number, lateByMs: number): () => Date {
  return () => {
    calls.count += 1;
    return new Date(T0 + (calls.count > lateAfter ? lateByMs : 0));
  };
}
