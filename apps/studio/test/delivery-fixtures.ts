import { createHash, randomBytes } from 'node:crypto';

import type {
  DeliveryBlobRow,
  DeliveryChannelRow,
  DeliveryItemRow,
  DeliveryProjectRow,
  DeliveryReadDb,
  DeliveryReleaseRow,
  DeliveryTokenRow,
  RateLimitServiceDb,
} from '../src/server/db/studio-db-types.ts';
import { createDeliveryService, type DeliveryServiceDeps } from '../src/server/delivery/handler.ts';
import {
  deliveryTokenPrefix,
  formatDeliveryToken,
  hashDeliveryToken,
} from '../src/server/delivery/token-format.ts';
import { resetRateLimitMemoryForTests } from '../src/server/ratelimit/rate-limit-bucket.ts';
import { hashCanonical, projectChecksums, releaseChecksum } from '../src/server/releases/release-doc.ts';

// S6 P6 test fixtures. Tokens are generated at run time (never a literal), so no secret-looking value is committed.
// The fake read handle records every method, so a test can prove which reads and writes a request made.

export const FIXED_NOW_MS = Date.UTC(2026, 11, 26, 12, 0, 0);
export const CLIENT_IP_HEADER = 'x-test-ip';

export type TokenSeed = {
  id: string;
  projectId: string;
  channelName: string | null;
  revokedAt?: Date | null;
  lastUsedAt?: Date | null;
};

export type World = {
  tokens: Map<string, DeliveryTokenRow>;
  plaintext: Map<string, string>;
  projects: Map<string, DeliveryProjectRow>;
  channels: Map<string, DeliveryChannelRow & { projectId: string }>;
  releases: Map<string, DeliveryReleaseRow>;
  checksums: Map<string, string>;
  items: Map<string, DeliveryItemRow[]>;
  blobs: Map<string, unknown>;
  calls: string[];
  touches: { id: string; lastPackage: string | null }[];
  failNext: Set<string>;
};

export function newWorld(): World {
  const world: World = {
    tokens: new Map(),
    plaintext: new Map(),
    projects: new Map(),
    channels: new Map(),
    releases: new Map(),
    checksums: new Map(),
    items: new Map(),
    blobs: new Map(),
    calls: [],
    touches: [],
    failNext: new Set(),
  };
  world.projects.set('p-alpha', { id: 'p-alpha', key: 'alpha', imageHosts: [] });
  world.projects.set('p-beta', { id: 'p-beta', key: 'beta', imageHosts: [] });
  return world;
}

/** Sets a project's stored image host list, the Json column the read serves. Any value, so invalid stored data can be tested. */
export function setImageHosts(world: World, projectId: string, hosts: unknown): void {
  const row = world.projects.get(projectId);
  if (row === undefined) throw new Error(`no project ${projectId}`);
  world.projects.set(projectId, { ...row, imageHosts: hosts });
}

/** A fresh token (run-time CSPRNG), stored as the server does: prefix plus sha256. */
export function issueToken(world: World, seed: TokenSeed): string {
  const plaintext = formatDeliveryToken(randomBytes(32));
  const prefix = deliveryTokenPrefix(plaintext);
  world.tokens.set(prefix, {
    id: seed.id,
    projectId: seed.projectId,
    hash: hashDeliveryToken(plaintext),
    channelName: seed.channelName,
    revokedAt: seed.revokedAt ?? null,
    lastUsedAt: seed.lastUsedAt === undefined ? null : seed.lastUsedAt,
  });
  world.plaintext.set(seed.id, plaintext);
  return plaintext;
}

/** The same prefix as `token` with a different secret: the cache-hit wrong-secret case. */
export function sameprefixWrong(token: string): string {
  const flipped = token[12] === 'A' ? 'B' : 'A';
  return `${token.slice(0, 12)}${flipped}${token.slice(13)}`;
}

export function setChannel(
  world: World,
  projectId: string,
  name: string,
  releaseId: string | null,
  revision?: number,
): void {
  const key = `${projectId}|${name}`;
  const current = world.channels.get(key);
  const nextRevision = revision ?? (current ? current.revision + 1 : 1);
  world.channels.set(key, { projectId, name, releaseId, revision: nextRevision });
}

export type PublishItem = { scope: string; doc: unknown; kind?: string; key?: string };

/** Mirrors publish: one blob per doc (checksum = hashCanonical), a release manifest, and one checksum row per project + shared. */
export function publishRelease(
  world: World,
  input: { id: string; seq: number; items: PublishItem[]; projectKeys?: string[]; withProjectRows?: boolean },
): void {
  const rows: DeliveryItemRow[] = [];
  const manifest: { kind: string; scope: string; key: string; checksum: string }[] = [];
  for (const item of input.items) {
    const kind = item.kind ?? 'tokens';
    const key = item.key ?? 'default';
    const checksum = hashCanonical(item.doc);
    world.blobs.set(checksum, item.doc);
    rows.push({ kind, scope: item.scope, key, blobChecksum: checksum });
    manifest.push({ kind, scope: item.scope, key, checksum });
  }
  world.items.set(input.id, rows);
  const release: DeliveryReleaseRow = {
    id: input.id,
    seq: input.seq,
    checksum: releaseChecksum(manifest),
    minPackage: '0.2.0',
    createdAt: new Date(FIXED_NOW_MS - 60_000 * (100 - input.seq)),
  };
  world.releases.set(input.id, release);
  const projectKeys = input.projectKeys ?? ['alpha', 'beta'];
  for (const row of projectChecksums(manifest, projectKeys)) {
    if (row.projectKey !== 'shared' && input.withProjectRows === false) continue;
    world.checksums.set(`${input.id}|${row.projectKey}`, row.checksum);
  }
}

export type FakeDb = DeliveryReadDb & { world: World };

export function fakeDb(world: World): FakeDb {
  const record = (name: string): void => {
    world.calls.push(name);
  };
  const failIfArmed = (name: string): void => {
    if (world.failNext.has(name)) throw new Error(`armed failure: ${name}`);
  };
  return {
    world,
    async findTokenByPrefix(prefix) {
      record('findTokenByPrefix');
      failIfArmed('findTokenByPrefix');
      const row = world.tokens.get(prefix);
      return row ? { ...row } : null;
    },
    async touchToken(id, staleBefore, now, lastPackage) {
      record('touchToken');
      for (const row of world.tokens.values()) {
        if (row.id !== id) continue;
        if (row.lastUsedAt === null || row.lastUsedAt < staleBefore) {
          row.lastUsedAt = now;
          world.touches.push({ id, lastPackage });
        }
      }
    },
    async findProjectById(id) {
      record('findProjectById');
      const row = world.projects.get(id);
      return row ? { ...row } : null;
    },
    async findChannel(projectId, name) {
      record('findChannel');
      const row = world.channels.get(`${projectId}|${name}`);
      return row ? { name: row.name, releaseId: row.releaseId, revision: row.revision } : null;
    },
    async findProjectChecksum(releaseId, projectKey) {
      record('findProjectChecksum');
      return world.checksums.get(`${releaseId}|${projectKey}`) ?? null;
    },
    async findRelease(id) {
      record('findRelease');
      const row = world.releases.get(id);
      return row ? { ...row } : null;
    },
    async findItems(releaseId, scopes) {
      record('findItems');
      return (world.items.get(releaseId) ?? []).filter((item) => scopes.includes(item.scope)).map((i) => ({ ...i }));
    },
    async findBlobs(checksums) {
      record('findBlobs');
      const out: DeliveryBlobRow[] = [];
      for (const checksum of checksums) {
        if (world.blobs.has(checksum)) out.push({ checksum, doc: world.blobs.get(checksum) });
      }
      return out;
    },
  };
}

/** In-memory RateLimitBucket for the IP failure limiter. */
export function fakeLimiterDb(): RateLimitServiceDb {
  const rows = new Map<string, { key: string; windowStart: Date; count: number }>();
  const limiter = {
    rateLimitBucket: {
      async findUnique(args: { where: { key: string } }) {
        return rows.get(args.where.key) ?? null;
      },
      async upsert(args: {
        where: { key: string };
        create: { key: string; windowStart: Date; count: number };
        update: { windowStart: Date; count: number };
      }) {
        const existing = rows.get(args.where.key);
        const next = existing
          ? { key: args.where.key, windowStart: args.update.windowStart, count: args.update.count }
          : args.create;
        rows.set(args.where.key, next);
        return next;
      },
    },
  };
  return limiter as unknown as RateLimitServiceDb;
}

export type ServiceHarness = {
  service: ReturnType<typeof createDeliveryService>;
  world: World;
  db: FakeDb;
  clock: { ms: number };
  audits: { revoked: unknown[]; integrity: unknown[] };
  logs: unknown[];
  flush: () => Promise<void>;
  nextRequest: (headers?: Record<string, string>) => Request;
};

/** A fresh service with its own caches, a fixed clock (move it with clock.ms), and background tasks run by flush(). */
export function makeHarness(world: World = newWorld(), options: { ip?: string | null } = {}): ServiceHarness {
  resetRateLimitMemoryForTests();
  const clock = { ms: FIXED_NOW_MS };
  const db = fakeDb(world);
  const pending: Promise<void>[] = [];
  const audits = { revoked: [] as unknown[], integrity: [] as unknown[] };
  const logs: unknown[] = [];
  let counter = 0;
  const limiter = fakeLimiterDb();
  const deps: DeliveryServiceDeps = {
    db: () => {
      if (world.failNext.has('db')) throw new Error('DATABASE_URL is unset');
      return db;
    },
    limiterDb: () => limiter,
    now: () => new Date(clock.ms),
    requestId: () => {
      counter += 1;
      return `req-${counter}`;
    },
    clientIp: (request) => {
      if (options.ip === null) return null;
      return request.headers.get(CLIENT_IP_HEADER) ?? options.ip ?? null;
    },
    failureKey: (ip) => createHash('sha256').update(`delivery.fail:${ip}`, 'utf8').digest('hex'),
    background: (task) => {
      pending.push(task());
    },
    recordRevokedUse: async (info) => {
      audits.revoked.push(info);
    },
    recordIntegrity: async (info) => {
      audits.integrity.push(info);
    },
    log: (input) => {
      logs.push(input);
    },
  };
  return {
    service: createDeliveryService(deps),
    world,
    db,
    clock,
    audits,
    logs,
    flush: async () => {
      await Promise.all(pending.splice(0));
    },
    nextRequest: (headers = {}) => new Request('https://studio.test/api/delivery/v1/x/y', { headers }),
  };
}

export function paramsFor(project: string, channel: string): { project: string; channel: string } {
  return { project, channel };
}

export function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

/** Marker text that must never appear in any response for project alpha (the beta project's own item). */
export const BETA_MARKER = 'beta-only-marker-7c1d';

export type StandardWorld = {
  world: World;
  tokenA: string;
  tokenStaging: string;
  tokenB: string;
};

/**
 * Two projects. Alpha: production (release 1, revision 1), staging (release 1). Beta: production (release 1).
 * Release 1 holds the shared layer, alpha's own doc, and beta's own doc, which carries BETA_MARKER.
 * Tokens: tokenA (alpha, all channels), tokenStaging (alpha, staging only), tokenB (beta, all channels).
 * lastUsedAt is recent, so a plain read is not due for a touch.
 */
export function standardWorld(): StandardWorld {
  const world = newWorld();
  const recent = new Date(FIXED_NOW_MS);
  const tokenA = issueToken(world, { id: 't-a', projectId: 'p-alpha', channelName: null, lastUsedAt: recent });
  const tokenStaging = issueToken(world, {
    id: 't-staging',
    projectId: 'p-alpha',
    channelName: 'staging',
    lastUsedAt: recent,
  });
  const tokenB = issueToken(world, { id: 't-b', projectId: 'p-beta', channelName: null, lastUsedAt: recent });
  publishRelease(world, {
    id: 'rel-1',
    seq: 1,
    items: [
      { scope: 'shared', doc: { values: { brand: 'shared-1' } } },
      { scope: 'alpha', doc: { values: { brand: 'alpha-1' } } },
      { scope: 'beta', doc: { values: { brand: BETA_MARKER } } },
    ],
  });
  setChannel(world, 'p-alpha', 'production', 'rel-1', 1);
  setChannel(world, 'p-alpha', 'staging', 'rel-1', 1);
  setChannel(world, 'p-beta', 'production', 'rel-1', 1);
  return { world, tokenA, tokenStaging, tokenB };
}

/** A doc whose canonical JSON is exactly `bytes` long (canonical `{"v":"..."}` has 8 bytes of framing). */
export function docOfCanonicalBytes(bytes: number): { v: string } {
  return { v: 'x'.repeat(bytes - 8) };
}
