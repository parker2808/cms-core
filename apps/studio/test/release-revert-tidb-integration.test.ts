import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import type { TokenSetDoc } from '@parker2808/cms-core/release';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import { createDb } from '../src/server/db/index.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { hashCanonical } from '../src/server/releases/release-doc.ts';
import { revertTokens } from '../src/server/releases/revert.ts';
import type { IntegrationPrismaClient } from './studio-integration-db-access.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

// S5 P11, design row R11 (revert vs save, TiDB). A project's token save holds the draft row FOR UPDATE and
// bumps its revision, then waits. A revert that was started with the old revision must wait on the draft
// lock (it cannot settle while the save holds the row), and when the save commits it must answer 409 stale
// and must not overwrite the save. The release is a fixture: a Release with one ItemBlob and ReleaseItem,
// and the single ReleaseHead row pointed at it. The head row is restored (or removed) in `finally`.
// Real TiDB only: runs in CI through test:integration; skipped without STUDIO_TIDB_TEST_URL outside CI.

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 180_000;
const TX_OPTIONS = { maxWait: 5000, timeout: 30_000 };
const SETTLE_MS = 800;
const OWNER: AuthenticatedActor = { memberId: 'm-owner-rv', role: 'owner', projects: {} };

function unique(prefix: string): string {
  return `${prefix}-${randomBytes(6).toString('hex')}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function errorOf(promise: Promise<unknown>): Promise<StudioHandlerError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof StudioHandlerError, `expected a StudioHandlerError, got ${String(error)}`);
    return error;
  }
  assert.fail('expected the revert to be refused');
}

test(
  'revert waits on a save that holds the draft row, then answers 409 stale and does not overwrite it (S5 P11 R11)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    const db: StudioDb = createDb({ url: tidbUrl });
    const prisma: IntegrationPrismaClient = integrationPrisma(db);
    const key = unique('rv-r11');
    const stamp = randomBytes(6).toString('hex');
    const releaseDoc: TokenSetDoc = { schemaVersion: 1, values: { 'builder-accent': { light: `#${stamp.slice(0, 6)}` } } };
    const draftDoc: TokenSetDoc = { schemaVersion: 1, values: { 'builder-accent': { light: '#0000ff' } } };
    const releaseId = unique('rel-r11');
    const releaseSeq = 1_900_000_000 + Math.floor(Math.random() * 1_000_000);
    const blobChecksum = hashCanonical(releaseDoc);
    const previousHead = await prisma.releaseHead.findUnique({ where: { id: 'head' } });

    let projectId: string | undefined;
    let draftId: string | undefined;
    let holderRelease: (() => void) | undefined;
    let holder: Promise<void> | undefined;
    try {
      const project = await prisma.project.create({ data: { key, name: 'Revert R11', imageHosts: [] } });
      projectId = project.id;
      const draft = await prisma.draft.create({
        data: { kind: 'tokens', scope: key, key: 'default', doc: draftDoc, checksum: hashCanonical(draftDoc), revision: 1, updatedById: OWNER.memberId },
      });
      draftId = draft.id;
      await prisma.itemBlob.create({ data: { checksum: blobChecksum, doc: releaseDoc, sizeBytes: 64 } });
      await prisma.release.create({
        data: {
          id: releaseId,
          seq: releaseSeq,
          checksum: blobChecksum,
          minPackage: '0.2.0',
          itemCount: 1,
          sizeBytes: 64,
          idempotencyKey: unique('idem-r11'),
          bodyHash: blobChecksum,
          createdById: OWNER.memberId,
        },
      });
      await prisma.releaseItem.create({ data: { releaseId, kind: 'tokens', scope: key, key: 'default', blobChecksum } });
      await prisma.releaseHead.upsert({
        where: { id: 'head' },
        create: { id: 'head', releaseId, seq: releaseSeq },
        update: { releaseId, seq: releaseSeq },
      });

      // The save: locks the draft row, bumps the revision (as a save's compare-and-swap does), and waits.
      let markLocked!: () => void;
      const locked = new Promise<void>((resolve) => {
        markLocked = resolve;
      });
      let letCommit!: () => void;
      const mayCommit = new Promise<void>((resolve) => {
        letCommit = resolve;
      });
      holderRelease = () => letCommit();
      holder = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT \`id\` FROM \`Draft\` WHERE \`id\` = ${draftId} FOR UPDATE`;
        markLocked();
        await mayCommit;
        await tx.$executeRaw`UPDATE \`Draft\` SET \`revision\` = \`revision\` + 1 WHERE \`id\` = ${draftId}`;
      }, TX_OPTIONS);
      await locked;

      // The revert starts with the revision the client read (1). It must wait on the draft row.
      const revert = revertTokens(
        { db, actor: OWNER, requestId: 'req-r11', clientIp: null, releases: releasePort },
        { scope: 'project', key },
        { expectedRevision: 1 },
      );
      const probe = revert.then(
        () => 'settled',
        () => 'settled',
      );
      const early = await Promise.race([probe, sleep(SETTLE_MS).then(() => 'pending')]);
      assert.equal(early, 'pending', 'revert settled while the save still holds the draft row: it did not wait');

      letCommit();
      await holder;
      const error = await errorOf(revert);
      assert.equal(error.code, 'CONFLICT');
      assert.equal(error.reason, 'stale');

      // The save's revision (2) is kept and the release document was not written over it.
      const row = await prisma.draft.findUnique({ where: { id: draftId } });
      assert.equal(row?.revision, 2);
      assert.deepEqual(row?.doc, draftDoc);
    } finally {
      holderRelease?.();
      await holder?.catch(() => undefined);
      if (draftId) await prisma.draft.deleteMany({ where: { id: draftId } }).catch(() => undefined);
      await prisma.releaseItem.deleteMany({ where: { releaseId } }).catch(() => undefined);
      await prisma.release.deleteMany({ where: { id: releaseId } }).catch(() => undefined);
      await prisma.itemBlob.deleteMany({ where: { checksum: blobChecksum } }).catch(() => undefined);
      if (previousHead) {
        await prisma.releaseHead
          .update({ where: { id: 'head' }, data: { releaseId: previousHead.releaseId, seq: previousHead.seq } })
          .catch(() => undefined);
      } else {
        await prisma.releaseHead.deleteMany({ where: { id: 'head' } }).catch(() => undefined);
      }
      if (projectId) await prisma.project.deleteMany({ where: { id: projectId } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);
