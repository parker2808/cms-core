import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { listOutbox, OUTBOX_PAGE_SIZE } from '../src/server/delivery/outbox-service.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';

// S6 P9 (design section 6): the owner's Outbox list pages. A fake delegate evaluates exactly the where shapes the
// service sends (projectId, and the two-clause cursor), so the paging rules are tested without a database.

const PROJECT_ID = 'p-list';
const BASE_MS = Date.UTC(2026, 11, 25, 0, 0, 0);

type Row = {
  id: string;
  projectId: string;
  channelName: string;
  releaseId: string;
  channelRevision: number;
  event: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
  nextAttemptAt: Date;
  sentAt: Date | null;
};

function rowAt(index: number, projectId = PROJECT_ID): Row {
  const createdAt = new Date(BASE_MS + index * 60_000);
  return {
    id: `ob-${String(index).padStart(3, '0')}`,
    projectId,
    channelName: 'production',
    releaseId: `rel-${index}`,
    channelRevision: index + 1,
    event: 'channel.moved',
    status: 'pending',
    attempts: 0,
    lastError: null,
    createdAt,
    nextAttemptAt: createdAt,
    sentAt: null,
  };
}

function matches(row: Row, clause: Record<string, unknown>): boolean {
  return Object.entries(clause).every(([field, condition]) => {
    const value = row[field as keyof Row];
    if (condition !== null && typeof condition === 'object' && 'lt' in condition) {
      const bound = (condition as { lt: unknown }).lt;
      return value instanceof Date && bound instanceof Date ? value.getTime() < bound.getTime() : String(value) < String(bound);
    }
    return value instanceof Date ? value.getTime() === (condition as Date).getTime() : value === condition;
  });
}

type FindArgs = {
  where: { projectId: string; OR?: Array<Record<string, unknown>> };
  orderBy: Array<{ createdAt?: 'asc' | 'desc'; id?: 'asc' | 'desc' }>;
  take: number;
  select: Record<string, boolean>;
};

function fakeDb(rows: Row[], projectKey: string | null = 'list-project') {
  const findArgs: FindArgs[] = [];
  const db = {
    project: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        where.key === projectKey ? { id: PROJECT_ID } : null,
    },
    outbox: {
      findMany: async (args: FindArgs) => {
        findArgs.push(args);
        const filtered = rows
          .filter((row) => row.projectId === args.where.projectId)
          .filter((row) => args.where.OR === undefined || args.where.OR.some((clause) => matches(row, clause)))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));
        return filtered.slice(0, args.take).map((row) =>
          Object.fromEntries(Object.keys(args.select).map((field) => [field, row[field as keyof Row]])),
        );
      },
    },
  };
  return { db: db as unknown as StudioDb, findArgs };
}

const CTX = { actor: { memberId: 'm-owner' }, requestId: 'req-list', clientIp: null };

test('S6 P9 list: pages of 20, newest first, each row once, and the last page has no cursor', async () => {
  const rows = Array.from({ length: 45 }, (_, index) => rowAt(index));
  const { db } = fakeDb(rows);

  const first = await listOutbox({ ...CTX, db }, 'list-project', null);
  assert.equal(first.items.length, OUTBOX_PAGE_SIZE);
  assert.ok(first.nextCursor, 'a further page exists');

  const second = await listOutbox({ ...CTX, db }, 'list-project', first.nextCursor);
  assert.equal(second.items.length, OUTBOX_PAGE_SIZE);
  assert.ok(second.nextCursor);

  const third = await listOutbox({ ...CTX, db }, 'list-project', second.nextCursor);
  assert.equal(third.items.length, 5);
  assert.equal(third.nextCursor, null, 'the last page has no cursor');

  const ids = [...first.items, ...second.items, ...third.items].map((item) => item.id);
  assert.equal(new Set(ids).size, 45, 'no row appears twice across pages');
  const expected = rows.map((row) => row.id).reverse();
  assert.deepEqual(ids, expected, 'newest first across the page boundaries');
});

test('S6 P9 list: another project\'s rows never appear, and no field is a URL, secret or body', async () => {
  const rows = [...Array.from({ length: 3 }, (_, index) => rowAt(index)), rowAt(9, 'p-other')];
  const { db } = fakeDb(rows);

  const page = await listOutbox({ ...CTX, db }, 'list-project', null);

  assert.equal(page.items.length, 3);
  assert.equal(page.nextCursor, null);
  assert.deepEqual(Object.keys(page.items[0] ?? {}).sort(), [
    'attempts',
    'channelName',
    'channelRevision',
    'createdAt',
    'event',
    'id',
    'lastError',
    'nextAttemptAt',
    'releaseId',
    'sentAt',
    'status',
  ]);
});

test('S6 P9 list: the query selects only the listed fields and filters by the project id', async () => {
  const { db, findArgs } = fakeDb([rowAt(0)]);
  await listOutbox({ ...CTX, db }, 'list-project', null);
  const args = findArgs[0];
  assert.ok(args);
  assert.deepEqual(args.where, { projectId: PROJECT_ID });
  assert.equal(args.take, OUTBOX_PAGE_SIZE + 1, 'one probe row decides whether a next page exists');
  assert.equal(args.select.lastError, true);
  assert.equal(args.select.url, undefined, 'no URL column is selected');
});

test('S6 P9 list: a malformed cursor is a 422 invalid_body before any row is read', async () => {
  const { db, findArgs } = fakeDb([rowAt(0)]);
  const bad = [
    Buffer.from('not json', 'utf8').toString('base64url'),
    Buffer.from('{"t":"x","i":"ob"}', 'utf8').toString('base64url'),
    // A whole number outside the Date range: a 422, never a 500 from the database driver.
    Buffer.from(JSON.stringify({ t: 1e20, i: 'ob-1' }), 'utf8').toString('base64url'),
  ];
  for (const cursor of bad) {
    await assert.rejects(
      () => listOutbox({ ...CTX, db }, 'list-project', cursor),
      (error: unknown) =>
        error instanceof StudioHandlerError && error.code === 'VALIDATION_ERROR' && error.reason === 'invalid_body',
    );
  }
  assert.equal(findArgs.length, 0, 'no read happens for a malformed cursor');
});

test('S6 P9 list: an unknown project key is 404', async () => {
  const { db } = fakeDb([], null);
  await assert.rejects(
    () => listOutbox({ ...CTX, db }, 'missing-project', null),
    (error: unknown) => error instanceof StudioHandlerError && error.code === 'NOT_FOUND',
  );
});
