import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import { test } from 'node:test';

import { buildRevalidateBody } from '../src/revalidate/body.js';
import { readRevalidateSenderConfig } from '../src/revalidate/config.js';
import {
  claimNextDelivery,
  deliverRevalidateRow,
  LOG_REVALIDATE_DEAD,
  reconcileDeliveryPayload,
  REVALIDATE_MAX_ATTEMPTS,
  REVALIDATE_TIMESTAMP_WINDOW_SEC,
  runRevalidateSenderTick,
} from '../src/revalidate/sender.js';
import { SIGNATURE_HEADER, signRevalidateBody, verifyRevalidateSignature } from '../src/revalidate/sign.js';

function hmacIndependent(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

test('signature matches independent HMAC over exact body bytes', () => {
  const secret = Buffer.from('test-secret-for-hmac', 'utf8');
  const body = buildRevalidateBody({
    key: 'home',
    version: 3,
    timestamp: 1_735_000_000,
    deliveryId: '11111111-1111-4111-8111-111111111111',
  });
  const signature = signRevalidateBody(secret, body);
  assert.equal(signature, hmacIndependent('test-secret-for-hmac', body));
  assert.equal(verifyRevalidateSignature(secret, body, signature), true);
  assert.equal(verifyRevalidateSignature(secret, body, `${signature}x`), false);
});

test('revalidate sender config stays off unless both env names are set', () => {
  assert.equal(readRevalidateSenderConfig({ REVALIDATE_WEBHOOK_SECRET: 'x' } as NodeJS.ProcessEnv), null);
  assert.equal(readRevalidateSenderConfig({ CMS_REVALIDATE_URL: 'https://example.test/hook' } as NodeJS.ProcessEnv), null);
  assert.equal(readRevalidateSenderConfig({} as NodeJS.ProcessEnv), null);
});

test('revalidate sender rejects non-loopback http URLs', () => {
  assert.throws(() => readRevalidateSenderConfig({
    REVALIDATE_WEBHOOK_SECRET: 'secret',
    CMS_REVALIDATE_URL: 'http://example.test/revalidate',
    NODE_ENV: 'test',
  }), /HTTPS outside loopback/);
  assert.throws(() => readRevalidateSenderConfig({
    REVALIDATE_WEBHOOK_SECRET: 'secret',
    CMS_REVALIDATE_URL: 'http://127.0.0.1:9/revalidate',
    NODE_ENV: 'production',
  }), /HTTPS outside loopback/);
  const config = readRevalidateSenderConfig({
    REVALIDATE_WEBHOOK_SECRET: 'secret',
    CMS_REVALIDATE_URL: 'http://127.0.0.1:9/revalidate',
    NODE_ENV: 'test',
  });
  assert.ok(config);
});

test('sender tick with no pending deliveries does not call fetch', async () => {
  let fetches = 0;
  const database = memoryDatabase([], new Map());
  await runRevalidateSenderTick(database as never, {
    secret: Buffer.from('s'),
    targetUrl: new URL('http://127.0.0.1:9/x'),
  }, {
    now: () => 1,
    fetchImpl: async () => {
      fetches += 1;
      throw new Error('network');
    },
  });
  assert.equal(fetches, 0);
  assert.equal(readRevalidateSenderConfig({} as NodeJS.ProcessEnv), null);
});

type MemoryRow = {
  id: string;
  deliveryId: string;
  pageKey: string;
  version: number;
  signedAt: number;
  state: 'pending' | 'in_progress' | 'completed' | 'failed' | 'dead';
  attempts: number;
  nextAttemptAt: Date;
  leaseUntil: Date | null;
  lastStatus: number | null;
  createdAt: Date;
};

function claimable(row: MemoryRow, now: Date): boolean {
  if (row.nextAttemptAt > now) return false;
  if (row.state === 'pending' || row.state === 'failed') {
    return !row.leaseUntil || row.leaseUntil < now;
  }
  return row.state === 'in_progress' && row.leaseUntil !== null && row.leaseUntil < now;
}

function memoryDatabase(rows: MemoryRow[], pages: Map<string, { version: number | null }>) {
  return {
    revalidateDelivery: {
      findFirst: async (query: { where: { nextAttemptAt: { lte: Date } }; orderBy: unknown }) => {
        void query.orderBy;
        const now = query.where.nextAttemptAt.lte;
        return rows.find((row) => claimable(row, now)) ?? null;
      },
      updateMany: async ({ where, data }: {
        where: { id: string; nextAttemptAt: { lte: Date } };
        data: Record<string, unknown>;
      }) => {
        const now = where.nextAttemptAt.lte;
        const row = rows.find((item) => item.id === where.id);
        if (!row || !claimable(row, now)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      findUnique: async ({ where }: { where: { id: string } }) => rows.find((row) => row.id === where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<MemoryRow> }) => {
        const row = rows.find((item) => item.id === where.id);
        assert.ok(row);
        Object.assign(row, data);
        return row;
      },
    },
    page: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        const entry = pages.get(where.key);
        if (!entry || entry.version === null) return null;
        return { publishedVersion: { version: entry.version } };
      },
    },
  };
}

test('only one worker claims a delivery lease', async () => {
  const row: MemoryRow = {
    id: 'row-1',
    deliveryId: randomUUID(),
    pageKey: 'home',
    version: 1,
    signedAt: 100,
    state: 'pending',
    attempts: 0,
    nextAttemptAt: new Date(0),
    leaseUntil: null,
    lastStatus: null,
    createdAt: new Date(0),
  };
  const database = memoryDatabase([row], new Map([['HOME', { version: 1 }]]));
  const [first, second] = await Promise.all([
    claimNextDelivery(database as never, new Date()),
    claimNextDelivery(database as never, new Date()),
  ]);
  const claimed = [first, second].filter(Boolean);
  assert.equal(claimed.length, 1);
});

test('expired in-progress lease is reclaimed and counts as an attempt', async () => {
  const now = new Date('2026-12-05T12:00:00.000Z');
  const row: MemoryRow = {
    id: 'row-expired',
    deliveryId: randomUUID(),
    pageKey: 'home',
    version: 1,
    signedAt: 100,
    state: 'in_progress',
    attempts: 2,
    nextAttemptAt: new Date(0),
    leaseUntil: new Date(now.getTime() - 1_000),
    lastStatus: null,
    createdAt: new Date(0),
  };
  const database = memoryDatabase([row], new Map([['HOME', { version: 1 }]]));
  const claimed = await claimNextDelivery(database as never, now);
  assert.ok(claimed);
  assert.equal(row.state, 'in_progress');
  assert.equal(row.attempts, 3);
});

test('reclaim at the attempt cap dead-letters without sending', async () => {
  const now = new Date('2026-12-05T12:00:00.000Z');
  const row: MemoryRow = {
    id: 'row-cap',
    deliveryId: randomUUID(),
    pageKey: 'home',
    version: 1,
    signedAt: 100,
    state: 'in_progress',
    attempts: REVALIDATE_MAX_ATTEMPTS - 1,
    nextAttemptAt: new Date(0),
    leaseUntil: new Date(now.getTime() - 1_000),
    lastStatus: null,
    createdAt: new Date(0),
  };
  const database = memoryDatabase([row], new Map([['HOME', { version: 1 }]]));
  const claimed = await claimNextDelivery(database as never, now);
  assert.equal(claimed, null);
  assert.equal(row.state, 'dead');
  assert.equal(row.attempts, REVALIDATE_MAX_ATTEMPTS);
});

test('a future nextAttemptAt is not claimed', async () => {
  const now = new Date('2026-12-05T12:00:00.000Z');
  const row: MemoryRow = {
    id: 'row-later',
    deliveryId: randomUUID(),
    pageKey: 'home',
    version: 1,
    signedAt: 100,
    state: 'failed',
    attempts: 1,
    nextAttemptAt: new Date(now.getTime() + 60_000),
    leaseUntil: null,
    lastStatus: 500,
    createdAt: new Date(0),
  };
  const database = memoryDatabase([row], new Map());
  assert.equal(await claimNextDelivery(database as never, now), null);
  assert.equal(row.state, 'failed');
});

test('timestamp window expiry issues a new delivery id', async () => {
  const pages = new Map([['HOME', { version: 2 }]]);
  const row = {
    pageKey: 'home',
    version: 1,
    signedAt: 1_000,
    deliveryId: 'old-delivery',
  };
  const reconciled = await reconcileDeliveryPayload(memoryDatabase([], pages) as never, row, 1_000 + REVALIDATE_TIMESTAMP_WINDOW_SEC + 1);
  assert.equal(reconciled.action, 'send');
  if (reconciled.action === 'send') {
    assert.notEqual(reconciled.deliveryId, 'old-delivery');
    assert.equal(reconciled.version, 2);
  }
});

test('reordered publishes never send an older version than the published pointer', async () => {
  const pages = new Map([['HOME', { version: 5 }]]);
  const reconciled = await reconcileDeliveryPayload(
    memoryDatabase([], pages) as never,
    { pageKey: 'home', version: 3, signedAt: 50, deliveryId: 'd1' },
    60,
  );
  assert.equal(reconciled.action, 'send');
  if (reconciled.action === 'send') {
    assert.equal(reconciled.version, 5);
    assert.notEqual(reconciled.deliveryId, 'd1');
  }
});

test('loopback server receives canonical signed POST body', async () => {
  const secret = Buffer.from('loopback-secret', 'utf8');
  const received: { body: string; header: string | null } = { body: '', header: null };
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk as Buffer));
    request.on('end', () => {
      received.body = Buffer.concat(chunks).toString('utf8');
      received.header = request.headers[SIGNATURE_HEADER] as string | null;
      response.statusCode = 204;
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const targetUrl = new URL(`http://127.0.0.1:${address.port}/api/cms/revalidate`);
  const row: MemoryRow = {
    id: 'send-1',
    deliveryId: randomUUID(),
    pageKey: 'about',
    version: 2,
    signedAt: 2_000,
    state: 'in_progress',
    attempts: 0,
    nextAttemptAt: new Date(0),
    leaseUntil: new Date(Date.now() + 30_000),
    lastStatus: null,
    createdAt: new Date(0),
  };
  const database = memoryDatabase([row], new Map([['ABOUT', { version: 2 }]]));
  const now = () => 2_000;
  await deliverRevalidateRow(database as never, { secret, targetUrl }, row as never, {
    now,
    fetchImpl: fetch,
  });
  assert.equal(received.body, buildRevalidateBody({
    key: 'about', version: 2, timestamp: 2_000, deliveryId: row.deliveryId,
  }));
  assert.equal(received.header, signRevalidateBody(secret, received.body));
  assert.equal(row.state, 'completed');
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('retryable responses schedule another attempt with backoff', async () => {
  const server = http.createServer((_request, response) => {
    response.statusCode = 503;
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const targetUrl = new URL(`http://127.0.0.1:${address.port}/hook`);
  const row: MemoryRow = {
    id: 'retry-1',
    deliveryId: randomUUID(),
    pageKey: 'home',
    version: 1,
    signedAt: 10,
    state: 'in_progress',
    attempts: 0,
    nextAttemptAt: new Date(0),
    leaseUntil: new Date(Date.now() + 30_000),
    lastStatus: null,
    createdAt: new Date(0),
  };
  const database = memoryDatabase([row], new Map([['HOME', { version: 1 }]]));
  const fixedNow = 1_700_000_000;
  row.signedAt = fixedNow;
  await deliverRevalidateRow(database as never, {
    secret: Buffer.from('secret'),
    targetUrl,
  }, row as never, { now: () => fixedNow, fetchImpl: fetch });
  assert.equal(row.state, 'failed');
  assert.equal(row.attempts, 1);
  assert.ok(row.nextAttemptAt.getTime() > fixedNow * 1000);
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('dead-letter path uses fixed redacted logs only', async () => {
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map((arg) => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' '));
  };
  try {
    const server = http.createServer((_request, response) => {
      response.statusCode = 400;
      response.end('sensitive');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const targetUrl = new URL(`http://127.0.0.1:${address.port}/hook`);
    const row: MemoryRow = {
      id: 'dead-1',
      deliveryId: randomUUID(),
      pageKey: 'home',
      version: 1,
      signedAt: 10,
      state: 'in_progress',
      attempts: REVALIDATE_MAX_ATTEMPTS - 1,
      nextAttemptAt: new Date(0),
      leaseUntil: new Date(Date.now() + 30_000),
      lastStatus: null,
      createdAt: new Date(0),
    };
    const database = memoryDatabase([row], new Map([['HOME', { version: 1 }]]));
    await deliverRevalidateRow(database as never, {
      secret: Buffer.from('never-log-me'),
      targetUrl,
    }, row as never, { now: () => 10, fetchImpl: fetch });
    assert.equal(row.state, 'dead');
    assert.ok(logs.some((line) => line.includes(LOG_REVALIDATE_DEAD)));
    assert.ok(!logs.some((line) => line.includes('never-log-me')));
    assert.ok(!logs.some((line) => line.includes('sensitive')));
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  } finally {
    console.error = original;
  }
});