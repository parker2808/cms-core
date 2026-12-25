import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { deliveryTokenPrefix, formatDeliveryToken } from '../src/server/delivery/token-format.ts';
import {
  createDeliveryToken,
  DELIVERY_TOKEN_ACTIVE_LIMIT,
  type DeliveryTokenCtx,
  listDeliveryTokens,
  revokeDeliveryToken,
} from '../src/server/projects/delivery-tokens.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';

// S6 P5 service rows (design section 3, Revision 1 R1.2 item 4). A fake studio whose transactions stage writes and
// commit them only when the callback resolves, so a throw discards them, as the database does. The fake is serial, so
// these rows prove the decisions (cap threshold, revoke outcomes), not the locks. The two races (cap, revoke) need
// real TiDB locks: their rows are the S6 P5 section of delivery-tidb-integration.test.ts (CI, disposable database).
// The SQL of the locking reads is pinned in delivery-token-lock.test.ts.

const NOW = new Date('2026-12-25T02:00:00.000Z');
const OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const EDITOR: AuthenticatedActor = { memberId: 'm-editor', role: 'member', projects: { 'p-alpha': 'editor' } };

type TokenRow = {
  id: string;
  projectId: string;
  prefix: string;
  hash: string;
  label: string;
  channelName: string | null;
  createdById: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  lastPackage: string | null;
  revokedAt: Date | null;
};

type Seed = {
  tokens?: TokenRow[];
  archived?: boolean;
  /** Prefix collisions: the first create with one of these prefixes throws P2002, as a unique index does. */
  collide?: string[];
};

function row(id: string, projectId: string, overrides: Partial<TokenRow> = {}): TokenRow {
  return {
    id,
    projectId,
    prefix: `cmsd_${id}`.slice(0, 12).padEnd(12, '0'),
    hash: createHash('sha256').update(id).digest('hex'),
    label: `label ${id}`,
    channelName: null,
    createdById: 'm-owner',
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    lastUsedAt: null,
    lastPackage: null,
    revokedAt: null,
    ...overrides,
  };
}

function fakeStudio(seed: Seed = {}) {
  let tokens: TokenRow[] = (seed.tokens ?? []).map((item) => ({ ...item }));
  let audits: Array<Record<string, unknown>> = [];
  const collide = new Set(seed.collide ?? []);
  const projects = [
    { id: 'p-alpha', key: 'alpha', name: 'Alpha', status: seed.archived ? 'archived' : 'active', archivedAt: seed.archived ? NOW : null },
  ];
  const channels = [
    { id: 'c-prod', projectId: 'p-alpha', name: 'production', policy: 'latest', releaseId: null, revision: 1 },
    { id: 'c-stg', projectId: 'p-alpha', name: 'staging', policy: 'pinned', releaseId: null, revision: 1 },
  ];
  const reads: string[] = [];
  const writes: string[] = [];
  let transactions = 0;
  let seq = 0;

  const db = {
    project: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        reads.push('project.findUnique');
        const found = projects.find((project) => project.key === where.key);
        return found ? { id: found.id } : null;
      },
    },
    deliveryToken: {
      findMany: async ({ where }: { where: { projectId: string } }) => {
        reads.push('deliveryToken.findMany');
        return tokens
          .filter((item) => item.projectId === where.projectId)
          .map((item) => ({ ...item }))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (b.id > a.id ? 1 : -1));
      },
    },
    auditLog: {
      create: async () => {
        throw new Error('audit outside a transaction');
      },
    },
    $transaction: async (fn: (tx: StudioTx) => Promise<unknown>) => {
      transactions += 1;
      const staged = tokens.map((item) => ({ ...item }));
      const stagedAudits: Array<Record<string, unknown>> = [];
      const tx = {
        lockProject: async (key: string) => {
          reads.push('lockProject');
          const project = projects.find((item) => item.key === key);
          if (project === undefined) return null;
          return { project: { ...project }, channels: channels.map((item) => ({ ...item })) };
        },
        countActiveDeliveryTokensForUpdate: async (projectId: string) =>
          staged.filter((item) => item.projectId === projectId && item.revokedAt === null).length,
        deliveryToken: {
          create: async ({ data }: { data: Partial<TokenRow> & { projectId: string; prefix: string } }) => {
            writes.push('deliveryToken.create');
            if (collide.has(data.prefix)) {
              collide.delete(data.prefix);
              throw Object.assign(new Error('unique'), { code: 'P2002' });
            }
            seq += 1;
            const created: TokenRow = {
              id: `dt-${seq}`,
              channelName: null,
              createdAt: NOW,
              lastUsedAt: null,
              lastPackage: null,
              revokedAt: null,
              label: '',
              hash: '',
              createdById: '',
              ...data,
            } as TokenRow;
            staged.push(created);
            return { ...created };
          },
          updateMany: async ({ where, data }: { where: { id: string; projectId: string; revokedAt: null }; data: { revokedAt: Date } }) => {
            writes.push('deliveryToken.updateMany');
            const hit = staged.filter((item) => item.id === where.id && item.projectId === where.projectId && item.revokedAt === null);
            for (const item of hit) item.revokedAt = data.revokedAt;
            return { count: hit.length };
          },
        },
        lockDeliveryToken: async (projectId: string, tokenId: string) => {
          reads.push('lockDeliveryToken');
          const found = staged.find((item) => item.id === tokenId && item.projectId === projectId);
          return found ? { id: found.id, revokedAt: found.revokedAt } : null;
        },
        auditLog: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            writes.push('auditLog.create');
            const id = `a-${stagedAudits.length + audits.length + 1}`;
            stagedAudits.push({ ...data, id });
            return { id };
          },
        },
      };
      const result = await fn(tx as unknown as StudioTx);
      tokens = staged;
      audits = [...audits, ...stagedAudits];
      return result;
    },
  };

  return {
    db: db as unknown as StudioDb,
    tokens: () => tokens,
    audits: () => audits,
    reads,
    writes,
    transactions: () => transactions,
  };
}

// Deterministic bytes that differ per call, so each generated token is distinct; the token text is built at run time.
function counterRandom(): (size: number) => Buffer {
  let calls = 0;
  return (size) => {
    calls += 1;
    return Buffer.alloc(size, calls);
  };
}

function ctxFor(studio: ReturnType<typeof fakeStudio>, actor: AuthenticatedActor = OWNER): DeliveryTokenCtx {
  return { db: studio.db, actor, requestId: 'req-test', clientIp: null, now: () => NOW, random: counterRandom() };
}

function fullOf(count: number, projectId = 'p-alpha'): TokenRow[] {
  return Array.from({ length: count }, (_, index) => row(`seed${index}`, projectId));
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail('expected a rejection');
}

test('create returns the whole token once; the stored row keeps only the prefix and the sha256 of the token', async () => {
  const studio = fakeStudio();
  const created = await createDeliveryToken(ctxFor(studio), 'alpha', { label: 'Builder', channelName: 'staging' });

  assert.match(created.token, /^cmsd_[0-9A-Za-z]{43}$/);
  assert.equal(created.prefix, created.token.slice(0, 12));
  assert.equal(created.channelName, 'staging');
  assert.equal(created.revokedAt, null);
  assert.equal(Object.hasOwn(created, 'hash'), false, 'the response has no hash field');

  const stored = studio.tokens();
  assert.equal(stored.length, 1);
  assert.equal(stored[0]!.prefix, created.prefix);
  assert.equal(stored[0]!.hash, createHash('sha256').update(created.token, 'utf8').digest('hex'));
  assert.equal(JSON.stringify(stored).includes(created.token), false, 'the token itself is never stored');
});

test('create writes one audit row with operation and project id only: no token, no hash, no label', async () => {
  const studio = fakeStudio();
  const created = await createDeliveryToken(ctxFor(studio), 'alpha', { label: 'Builder' });

  assert.equal(studio.audits().length, 1);
  const audit = studio.audits()[0]!;
  assert.equal(audit.action, 'delivery.token.create');
  assert.equal(audit.targetType, 'deliveryToken');
  assert.deepEqual(audit.meta, { operation: 'create', projectId: 'p-alpha' });
  const text = JSON.stringify(studio.audits());
  assert.equal(text.includes(created.token), false);
  assert.equal(text.includes(studio.tokens()[0]!.hash), false);
});

test('the cap: an eleventh active token is 409 limit_reached with no write; a revoked token does not count', async () => {
  const full = fakeStudio({ tokens: fullOf(DELIVERY_TOKEN_ACTIVE_LIMIT) });
  const error = await rejection(createDeliveryToken(ctxFor(full), 'alpha', { label: 'Eleventh' }));
  assert.ok(error instanceof StudioHandlerError);
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'limit_reached');
  assert.equal(full.tokens().length, DELIVERY_TOKEN_ACTIVE_LIMIT, 'nothing was written');
  assert.equal(full.audits().length, 0);

  const withRevoked = fakeStudio({
    tokens: [...fullOf(DELIVERY_TOKEN_ACTIVE_LIMIT - 1), row('old', 'p-alpha', { revokedAt: NOW })],
  });
  const created = await createDeliveryToken(ctxFor(withRevoked), 'alpha', { label: 'Tenth' });
  assert.match(created.token, /^cmsd_/);
  assert.equal(withRevoked.tokens().filter((item) => item.revokedAt === null).length, DELIVERY_TOKEN_ACTIVE_LIMIT);
});

test('the cap counts only the project: other projects tokens do not fill it', async () => {
  const studio = fakeStudio({ tokens: fullOf(DELIVERY_TOKEN_ACTIVE_LIMIT, 'p-beta') });
  const created = await createDeliveryToken(ctxFor(studio), 'alpha', { label: 'Alpha first' });
  assert.match(created.token, /^cmsd_/);
});

test('an unknown channel is 422 channel_not_found with no write', async () => {
  const studio = fakeStudio();
  const error = await rejection(createDeliveryToken(ctxFor(studio), 'alpha', { label: 'x', channelName: 'nowhere' }));
  assert.ok(error instanceof StudioHandlerError);
  assert.equal(error.code, 'VALIDATION_ERROR');
  assert.equal(error.reason, 'channel_not_found');
  assert.equal(studio.tokens().length, 0);
  assert.equal(studio.audits().length, 0);
});

test('an archived project may create a token (design section 3)', async () => {
  const studio = fakeStudio({ archived: true });
  const created = await createDeliveryToken(ctxFor(studio), 'alpha', { label: 'Archived' });
  assert.match(created.token, /^cmsd_/);
});

test('a non-owner is refused before any read, lock or write', async () => {
  const studio = fakeStudio({ tokens: fullOf(2) });
  const error = await rejection(createDeliveryToken(ctxFor(studio, EDITOR), 'alpha', { label: 'x' }));
  assert.ok(error instanceof StudioHandlerError);
  assert.equal(error.code, 'FORBIDDEN');
  assert.deepEqual(studio.reads, []);
  assert.equal(studio.transactions(), 0);
  await assert.rejects(listDeliveryTokens(ctxFor(studio, EDITOR), 'alpha'), (caught: unknown) => caught instanceof StudioHandlerError && caught.code === 'FORBIDDEN');
  assert.deepEqual(studio.reads, []);
});

test('an unknown project key is 404 for the owner, with no token written', async () => {
  const studio = fakeStudio();
  const error = await rejection(createDeliveryToken(ctxFor(studio), 'ghost', { label: 'x' }));
  assert.ok(error instanceof StudioHandlerError);
  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(studio.tokens().length, 0);
});

test('a prefix collision retries with a new token in a new transaction, and the failed attempt leaves nothing', async () => {
  // The first token of counterRandom is built from Buffer.alloc(32, 1): its prefix is the collision target.
  const colliding = deliveryTokenPrefix(formatDeliveryToken(Buffer.alloc(32, 1)));
  const studio = fakeStudio({ collide: [colliding] });
  const created = await createDeliveryToken(ctxFor(studio), 'alpha', { label: 'Retry' });
  assert.notEqual(created.prefix, colliding, 'the retry used a new token');
  assert.equal(studio.tokens().length, 1, 'only the successful attempt stored a row');
  assert.equal(studio.transactions(), 2, 'one failed and one successful transaction');
  assert.equal(studio.audits().length, 1, 'only the successful attempt audited');
});

test('a prefix collision on every attempt surfaces the database error, not a 409', async () => {
  // counterRandom hands out Buffer.alloc(32, 1), (32, 2), (32, 3) to the three attempts.
  const prefixes = [1, 2, 3].map((byte) => deliveryTokenPrefix(formatDeliveryToken(Buffer.alloc(32, byte))));
  const studio = fakeStudio({ collide: prefixes });
  const error = await rejection(createDeliveryToken(ctxFor(studio), 'alpha', { label: 'Never' }));
  assert.equal((error as { code?: unknown }).code, 'P2002');
  assert.equal(studio.tokens().length, 0);
  assert.equal(studio.transactions(), 3);
});

test('list: newest first, this project only, and never a hash or a whole token', async () => {
  const studio = fakeStudio({
    tokens: [
      row('older', 'p-alpha', { createdAt: new Date('2026-12-01T00:00:00.000Z') }),
      row('newer', 'p-alpha', { createdAt: new Date('2026-12-10T00:00:00.000Z'), revokedAt: NOW }),
      row('foreign', 'p-beta'),
    ],
  });
  const { tokens } = await listDeliveryTokens(ctxFor(studio), 'alpha');
  assert.deepEqual(tokens.map((item) => item.id), ['newer', 'older']);
  const text = JSON.stringify(tokens);
  assert.equal(text.includes('"hash"'), false);
  assert.equal(text.includes(studio.tokens()[0]!.hash), false);
  assert.notEqual(tokens[0]!.revokedAt, null, 'revoked rows stay visible with their revokedAt');
});

test('revoke sets revokedAt once and audits it; a second revoke answers the same with no write', async () => {
  const studio = fakeStudio({ tokens: [row('live', 'p-alpha')] });
  const first = await revokeDeliveryToken(ctxFor(studio), 'alpha', 'live');
  assert.equal(first.id, 'live');
  assert.equal(studio.tokens()[0]!.revokedAt?.getTime(), NOW.getTime());
  assert.equal(studio.audits().length, 1);
  assert.deepEqual(studio.audits()[0]!.meta, { operation: 'revoke', projectId: 'p-alpha' });
  assert.equal(studio.audits()[0]!.action, 'delivery.token.revoke');

  // The second call's pinned update matches no row (revokedAt is no longer null); its lookup finds the row. No audit row, and the
  // first timestamp stands.
  const stamped = studio.tokens()[0]!.revokedAt;
  const second = await revokeDeliveryToken(ctxFor(studio), 'alpha', 'live');
  assert.equal(second.id, 'live');
  assert.equal(studio.audits().length, 1, 'no second audit row');
  assert.equal(studio.tokens()[0]!.revokedAt, stamped, 'the first revocation time stands');
});

test('revoke of a token id from another project is 404, with no write and no audit', async () => {
  const studio = fakeStudio({ tokens: [row('foreign', 'p-beta')] });
  const error = await rejection(revokeDeliveryToken(ctxFor(studio), 'alpha', 'foreign'));
  assert.ok(error instanceof StudioHandlerError);
  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(studio.tokens()[0]!.revokedAt, null);
  assert.equal(studio.audits().length, 0);
});

test('a non-owner cannot revoke, and nothing is read or written', async () => {
  const studio = fakeStudio({ tokens: [row('live', 'p-alpha')] });
  const error = await rejection(revokeDeliveryToken(ctxFor(studio, EDITOR), 'alpha', 'live'));
  assert.ok(error instanceof StudioHandlerError);
  assert.equal(error.code, 'FORBIDDEN');
  assert.deepEqual(studio.reads, []);
  assert.deepEqual(studio.writes, []);
});
