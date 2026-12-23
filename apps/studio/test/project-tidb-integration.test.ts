import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { createDb } from '../src/server/db/index.ts';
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
