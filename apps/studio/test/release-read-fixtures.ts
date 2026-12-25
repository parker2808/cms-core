import { canonicalStringify } from '@parker2808/cms-core/release';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb } from '../src/server/db/index.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';
import type { ReleaseReadCtx } from '../src/server/releases/read-releases.ts';
import { hashCanonical, releaseChecksum } from '../src/server/releases/release-doc.ts';

// S5 P10 test fixtures: a fake database for the history reads (service tests and route tests). Each transaction
// runs its reads on the world itself; it records the rollbacks and the OpsError rows, so a test can check that an
// integrity record follows the rollback. A test tampers with a stored blob, a manifest or a count to reach the
// integrity path.

export const T0 = Date.UTC(2026, 11, 25, 10, 0, 0);
export const DOC_A1 = { schemaVersion: 1, values: { 'builder-accent': { light: '#aa0000' } } };
export const DOC_A2 = { schemaVersion: 1, values: { 'builder-accent': { light: '#bb0000', dark: '#ff8888' } } };
export const DOC_B1 = { schemaVersion: 1, values: { 'builder-accent': { light: '#101010' } } };
export const DOC_B2 = { schemaVersion: 1, values: { 'builder-accent': { light: '#202020' } } };
export const DOC_S1 = { schemaVersion: 1, values: { 'builder-accent': { light: '#303030' } } };
export const SECRET_NOTE = 'Secret launch note for the beta kit';

export const OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
export const ALPHA_VIEWER: AuthenticatedActor = { memberId: 'm-alpha', role: 'member', projects: { 'p-alpha': 'viewer' } };
export const UNASSIGNED: AuthenticatedActor = { memberId: 'm-none', role: 'member', projects: {} };

export type ReleaseRow = {
  id: string;
  seq: number;
  checksum: string;
  notes: string | null;
  minPackage: string;
  itemCount: number;
  sizeBytes: number;
  createdById: string;
  createdAt: Date;
};
export type ItemRow = { releaseId: string; kind: string; scope: string; key: string; blobChecksum: string };
export type ChannelRow = { projectId: string; projectKey: string; name: string; policy: string; releaseId: string | null };
export type World = {
  projects: Array<{ id: string; key: string }>;
  channels: ChannelRow[];
  releases: ReleaseRow[];
  items: ItemRow[];
  blobs: Record<string, unknown>;
  log: string[];
  audits: Array<Record<string, unknown>>;
  opsErrors: Array<Record<string, unknown>>;
  txOptions: unknown[];
  /** Every `beforeSeq` the page read received, in order (null for the first page). */
  pageCursors: Array<number | null>;
};

export function emptyWorld(): World {
  return {
    projects: [
      { id: 'p-alpha', key: 'alpha' },
      { id: 'p-beta', key: 'beta-kit' },
    ],
    channels: [],
    releases: [],
    items: [],
    blobs: {},
    log: [],
    audits: [],
    opsErrors: [],
    txOptions: [],
    pageCursors: [],
  };
}

export function bytesOf(doc: unknown): number {
  return Buffer.byteLength(canonicalStringify(doc), 'utf8');
}

/** Stores one release with its items (scope and doc) and the checksum and size the publish would write. */
export function addRelease(world: World, seq: number, items: Array<{ scope: string; doc: unknown }>, notes: string | null = null) {
  const id = `rel-${seq}`;
  const rows: ItemRow[] = items.map(({ scope, doc }) => {
    const blobChecksum = hashCanonical(doc);
    world.blobs[blobChecksum] = doc;
    return { releaseId: id, kind: 'tokens', scope, key: 'default', blobChecksum };
  });
  world.items.push(...rows);
  const release: ReleaseRow = {
    id,
    seq,
    checksum: releaseChecksum(rows.map((row) => ({ kind: row.kind, scope: row.scope, key: row.key, checksum: row.blobChecksum }))),
    notes,
    minPackage: '0.2.0',
    itemCount: rows.length,
    sizeBytes: items.reduce((sum, item) => sum + bytesOf(item.doc), 0),
    createdById: 'm-owner',
    createdAt: new Date(T0 + seq * 60_000),
  };
  world.releases.push(release);
  return release;
}

function readTx(world: World) {
  return {
    project: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        world.projects.filter((p) => where.id.in.includes(p.id)).map((p) => ({ id: p.id, key: p.key })),
    },
    channel: {
      findMany: async ({ where }: { where: { releaseId: { in: string[] }; projectId?: { in: string[] } } }) =>
        world.channels
          .filter(
            (c) =>
              c.releaseId !== null &&
              where.releaseId.in.includes(c.releaseId) &&
              (where.projectId === undefined || where.projectId.in.includes(c.projectId)),
          )
          .map((c) => ({ name: c.name, policy: c.policy, releaseId: c.releaseId, project: { key: c.projectKey } })),
    },
    readReleasePage: async (beforeSeq: number | null) => {
      world.pageCursors.push(beforeSeq);
      return world.releases
        .filter((r) => beforeSeq === null || r.seq < beforeSeq)
        .sort((a, b) => b.seq - a.seq)
        .slice(0, 21)
        .map((r) => ({ ...r }));
    },
    // The id column is case-insensitive, so the fake matches case-insensitively too; the service must compare exactly.
    readReleaseRecord: async (id: string) =>
      world.releases.find((r) => r.id.toLowerCase() === id.toLowerCase()) ?? null,
    readReleaseItems: async (releaseId: string, itemCount: number) => {
      const rows = world.items.filter((i) => i.releaseId === releaseId);
      if (rows.length !== itemCount) {
        throw Object.assign(new Error('release items: row count differs from itemCount'), {
          code: 'RELEASE_ITEMS_MISMATCH',
        });
      }
      return rows.map((r) => ({ kind: r.kind, scope: r.scope, key: r.key, blobChecksum: r.blobChecksum, doc: world.blobs[r.blobChecksum] }));
    },
  };
}

/** A StudioDb over the world: a wrapped stub client for the OpsError recorder, and reads-only transactions. */
export function fakeDb(world: World): StudioDb {
  const noop = () => Promise.resolve(undefined);
  const anyDelegate = new Proxy({}, { get: () => noop });
  const opsError = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      world.log.push('opsError.create');
      world.opsErrors.push(data);
      return data;
    },
  };
  const client = new Proxy(
    {},
    { get: (_target, prop) => (prop === 'opsError' ? opsError : prop === '$disconnect' ? noop : anyDelegate) },
  );
  const studio = wrapPrismaClientAsStudioDb(client as never);
  return Object.assign(studio, {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => {
      world.txOptions.push(options);
      try {
        return await fn(readTx(world));
      } catch (error) {
        world.log.push('rollback');
        throw error;
      }
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        world.log.push('audit.create');
        world.audits.push(data);
        return { id: `audit-${String(world.audits.length)}` };
      },
    },
  }) as unknown as StudioDb;
}

export function ctxFor(db: StudioDb, actor: AuthenticatedActor): ReleaseReadCtx {
  return { db, actor, requestId: 'req-read', clientIp: null, route: '/test/releases' };
}

/** The standard world: release 1 and release 2, with alpha, beta-kit and shared items, and a channel on each. */
export function standardWorld(): World {
  const world = emptyWorld();
  addRelease(
    world,
    1,
    [
      { scope: 'alpha', doc: DOC_A1 },
      { scope: 'beta-kit', doc: DOC_B1 },
      { scope: 'shared', doc: DOC_S1 },
    ],
    SECRET_NOTE,
  );
  addRelease(
    world,
    2,
    [
      { scope: 'alpha', doc: DOC_A2 },
      { scope: 'beta-kit', doc: DOC_B2 },
      { scope: 'shared', doc: DOC_S1 },
    ],
    'Second release',
  );
  world.channels.push(
    { projectId: 'p-alpha', projectKey: 'alpha', name: 'production', policy: 'latest', releaseId: 'rel-2' },
    { projectId: 'p-beta', projectKey: 'beta-kit', name: 'production', policy: 'latest', releaseId: 'rel-2' },
    { projectId: 'p-beta', projectKey: 'beta-kit', name: 'preview', policy: 'pinned', releaseId: 'rel-1' },
  );
  return world;
}
