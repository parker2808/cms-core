import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { Database } from '../src/database.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { enqueueRevalidateDelivery } from '../src/revalidate/outbox.js';

let database: Database;

before(async () => {
  database = new Database();
  await database.$connect();
});

after(async () => {
  await database?.$disconnect();
});

test('publish outbox row rolls back with the published-pointer transaction', async () => {
  const key = 'OUTBOX-ROLLBACK';
  await database.page.deleteMany({ where: { key } });
  const page = await database.page.create({ data: {
    key, locale: 'en', seoTitleEn: 'A', seoTitleVi: 'B', draftTree: { schemaVersion: 1, root: { id: 'p', type: 'page', responsive: { base: {} }, sections: [] } },
  } });
  await assert.rejects(database.$transaction(async (tx) => {
    await enqueueRevalidateDelivery(tx, { pageKey: 'outbox-rollback', version: 1, nowUnix: 99 });
    throw new Error('rollback');
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }));
  const deliveries = await database.revalidateDelivery.count({ where: { pageKey: 'outbox-rollback' } });
  assert.equal(deliveries, 0);
  await database.page.deleteMany({ where: { id: page.id } });
});

test('committed publish leaves a pending revalidate delivery row', async () => {
  const key = 'OUTBOX-COMMIT';
  await database.page.deleteMany({ where: { key } });
  await database.revalidateDelivery.deleteMany({ where: { pageKey: 'outbox-commit' } });
  await database.$transaction(async (tx) => {
    const page = await tx.page.create({ data: {
      key, locale: 'en', seoTitleEn: 'A', seoTitleVi: 'B',
    } });
    const version = await tx.pageVersion.create({ data: {
      pageId: page.id, version: 1, snapshot: { seo: {}, blocks: [] },
    } });
    await tx.page.update({ where: { id: page.id }, data: { publishedVersionId: version.id } });
    await enqueueRevalidateDelivery(tx, { pageKey: 'outbox-commit', version: 1, nowUnix: 100 });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  const row = await database.revalidateDelivery.findFirst({ where: { pageKey: 'outbox-commit' } });
  assert.ok(row);
  assert.equal(row?.state, 'pending');
  assert.equal(row?.version, 1);
  await database.revalidateDelivery.deleteMany({ where: { pageKey: 'outbox-commit' } });
  await database.page.deleteMany({ where: { key } });
});