import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { createDb } from '../src/server/db/index.ts';
import { mapThrownHandlerError } from '../src/server/http/api-response.ts';
import type { IntegrationPrismaClient } from './studio-integration-db-access.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 180_000;
const TX_OPTIONS = { maxWait: 5000, timeout: 30_000 };
const HOLD_MS = 500;

function uniqueKey(): string {
  return `p2b-lock-${randomBytes(6).toString('hex')}`;
}

test(
  'two transactions lock one project: the second waits, then sees the first new channel (P2b T1)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    const db = createDb({ url: tidbUrl });
    const prisma = integrationPrisma(db);
    const key = uniqueKey();
    let projectId: string | undefined;
    try {
      const project = await prisma.project.create({ data: { key, name: 'Lock wire', imageHosts: [] } });
      projectId = project.id;
      await prisma.channel.create({ data: { projectId, name: 'production', policy: 'pinned' } });

      let markFirstLocked!: () => void;
      const firstLocked = new Promise<void>((resolve) => {
        markFirstLocked = resolve;
      });
      let letFirstCommit!: () => void;
      const mayCommit = new Promise<void>((resolve) => {
        letFirstCommit = resolve;
      });

      const first = db.$transaction(async (tx) => {
        const locked = await tx.lockProject(key);
        markFirstLocked();
        assert.ok(locked, 'first transaction must lock the seeded project');
        await mayCommit;
        await tx.channel.create({ data: { projectId: locked.project.id, name: 'staging', policy: 'latest' } });
      }, TX_OPTIONS);

      await firstLocked;
      const second = db.$transaction(async (tx) => {
        const locked = await tx.lockProject(key);
        return {
          returnedAt: Date.now(),
          channels: locked ? locked.channels.map((channel) => channel.name).sort() : null,
        };
      }, TX_OPTIONS);

      await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
      const releasedAt = Date.now();
      letFirstCommit();
      await first;
      const seen = await second;

      assert.ok(
        seen.returnedAt >= releasedAt,
        'second lock returned before the first transaction was released: it did not wait',
      );
      assert.deepEqual(seen.channels, ['production', 'staging']);
    } finally {
      if (projectId) {
        await prisma.channel.deleteMany({ where: { projectId } }).catch(() => undefined);
        await prisma.project.deleteMany({ where: { id: projectId } }).catch(() => undefined);
      }
      await db.$disconnect();
    }
  },
);

type HeldRowLock = { locked: Promise<void>; release: () => void; done: Promise<void> };

// Holds a FOR UPDATE lock on one project row, in its own transaction, until release() is called.
function holdProjectRowLock(prisma: IntegrationPrismaClient, projectId: string): HeldRowLock {
  let markLocked!: () => void;
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  let release!: () => void;
  const mayFinish = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT \`id\` FROM \`Project\` WHERE \`id\` = ${projectId} FOR UPDATE`;
    markLocked();
    await mayFinish;
  }, TX_OPTIONS);
  return { locked, release, done };
}

// Real shape of a TiDB lock wait timeout (driver 1205) through Prisma 7.10.1 and the mariadb
// adapter: the code is P2010 for a raw query and P2039 for an ORM query. The driver code is in
// meta.driverAdapterError.cause.originalCode. The mapping must give 409 busy with no message.
async function assertLockWaitIsBusy(error: unknown, prismaCode: string): Promise<void> {
  assert.notEqual(error, undefined, 'the waiting transaction must fail while the row lock is held');
  const shape = error as {
    code?: unknown;
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  assert.equal(shape.code, prismaCode);
  assert.equal(shape.meta?.driverAdapterError?.cause?.originalCode, '1205');
  const response = mapThrownHandlerError(error);
  assert.equal(response.status, 409);
  assert.equal(await response.text(), '{"error":{"code":"CONFLICT","reason":"busy"}}');
}

test(
  'TiDB lock wait on a raw FOR UPDATE and on an ORM write maps to 409 busy (S3 P4)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    const db = createDb({ url: tidbUrl });
    const prisma = integrationPrisma(db);
    const key = uniqueKey();
    let projectId: string | undefined;
    try {
      const project = await prisma.project.create({ data: { key, name: 'Busy map', imageHosts: [] } });
      projectId = project.id;

      const rawHolder = holdProjectRowLock(prisma, project.id);
      await Promise.race([rawHolder.locked, rawHolder.done]);
      const rawError = await prisma
        .$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SET SESSION innodb_lock_wait_timeout = 1');
          await tx.$queryRaw`SELECT \`id\` FROM \`Project\` WHERE \`id\` = ${project.id} FOR UPDATE`;
        }, TX_OPTIONS)
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      rawHolder.release();
      await rawHolder.done;
      await assertLockWaitIsBusy(rawError, 'P2010');

      const ormHolder = holdProjectRowLock(prisma, project.id);
      await Promise.race([ormHolder.locked, ormHolder.done]);
      const ormError = await prisma
        .$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SET SESSION innodb_lock_wait_timeout = 1');
          await tx.project.update({ where: { id: project.id }, data: { note: 'busy map' } });
        }, TX_OPTIONS)
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      ormHolder.release();
      await ormHolder.done;
      await assertLockWaitIsBusy(ormError, 'P2039');
    } finally {
      if (projectId) {
        await prisma.project.deleteMany({ where: { id: projectId } }).catch(() => undefined);
      }
      await db.$disconnect();
    }
  },
);
