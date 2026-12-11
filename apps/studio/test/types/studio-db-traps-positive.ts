import type { StudioDb, StudioTx } from '../../src/server/db/index.ts';

declare const db: StudioDb;
declare const tx: StudioTx;

async function allowedOnStudioDb() {
  await db.auditLog.create({
    data: {
      action: 'auth.login',
      targetType: 'member',
      targetId: 'm1',
      outcome: 'ok',
      at: new Date(),
    },
  });
  await db.auditLog.findMany({ where: { action: 'auth.login' }, take: 1 });
  await db.auditIp.create({ data: { auditId: 'a', ipHmac: 'h', keyVer: 1 } });
  await db.member.findUnique({ where: { id: 'm1' } });
  await db.rateLimitBucket.upsert({
    where: { key: 'k' },
    create: { key: 'k', count: 0, windowStart: new Date() },
    update: { count: 1 },
  });
  await db.$transaction(async (innerTx) => {
    await innerTx.auditLog.create({
      data: {
        action: 'auth.login',
        targetType: 'member',
        targetId: 'm1',
        outcome: 'ok',
        at: new Date(),
      },
    });
    await innerTx.lockOwnerRows();
    await innerTx.removeMemberRows('m-remove');
  });
  void tx.auditLog.findMany;
  void tx.removeMemberRows;
}

void allowedOnStudioDb;