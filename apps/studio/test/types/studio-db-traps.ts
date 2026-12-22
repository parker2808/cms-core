/**
 * Compile-only traps: widening StudioDb/StudioTx must break `pnpm studio:typecheck:traps`.
 */
import type { StudioDb } from '../../src/server/db/index.ts';

declare const db: StudioDb;

const auditUpdateArgs = { where: { id: 'x' }, data: { outcome: 'ok' } } as const;
const auditCreateArgs = {
  data: {
    action: 'auth.login',
    targetType: 'member',
    targetId: 'm1',
    outcome: 'ok',
    at: new Date(),
  },
} as const;

async function forbiddenOnStudioDb() {
  // @ts-expect-error StudioDb must not expose $executeRaw
  await db.$executeRaw``;
  // @ts-expect-error StudioDb must not expose $queryRaw
  await db.$queryRaw``;
  // @ts-expect-error StudioDb must not expose $executeRawUnsafe
  await db.$executeRawUnsafe('SELECT 1');
  // @ts-expect-error StudioDb must not expose $queryRawUnsafe
  await db.$queryRawUnsafe('SELECT 1');
  // @ts-expect-error StudioDb must not expose bracket raw access
  await db['$executeRaw']``;
  // @ts-expect-error destructured raw access must not type-check
  const { $queryRaw } = db;
  void $queryRaw;
  // @ts-expect-error StudioDb must not expose $extends
  db.$extends({});

  // @ts-expect-error auditLog.update is not on StudioDb
  await db.auditLog.update(auditUpdateArgs);
  // @ts-expect-error auditLog.updateMany is not on StudioDb
  await db.auditLog.updateMany({ where: { id: 'x' }, data: { outcome: 'ok' } });
  // @ts-expect-error auditLog.updateManyAndReturn is not on StudioDb
  await db.auditLog.updateManyAndReturn({ where: { id: 'x' }, data: { outcome: 'ok' } });
  // @ts-expect-error auditLog.upsert is not on StudioDb
  await db.auditLog.upsert({
    where: { id: 'x' },
    create: auditCreateArgs.data,
    update: { outcome: 'ok' },
  });
  // @ts-expect-error auditLog.delete is not on StudioDb
  await db.auditLog.delete({ where: { id: 'x' } });
  // @ts-expect-error auditLog.deleteMany is not on StudioDb
  await db.auditLog.deleteMany({ where: { id: 'x' } });
  // @ts-expect-error auditLog.createMany is not on StudioDb
  await db.auditLog.createMany({ data: [auditCreateArgs.data] });
  // @ts-expect-error auditLog.createManyAndReturn is not on StudioDb
  await db.auditLog.createManyAndReturn({ data: [auditCreateArgs.data] });

  // @ts-expect-error auditIp.update is not on StudioDb
  await db.auditIp.update({ where: { auditId: 'a' }, data: { ipHmac: 'h' } });
  // @ts-expect-error auditIp.findMany is not on StudioDb (retention handle only)
  await db.auditIp.findMany();
  // @ts-expect-error auditIp.deleteMany is not on StudioDb (use retention handle)
  await db.auditIp.deleteMany({ where: { auditId: 'a' } });

  // @ts-expect-error member.delete is not on StudioDb
  await db.member.delete({ where: { id: 'm' } });
  // @ts-expect-error member.count is not on StudioDb
  await db.member.count();
  // @ts-expect-error member.findMany is not on StudioDb (tx-only via lockOwnerRows path)
  await db.member.findMany();
  // @ts-expect-error db.member.$parent is not on StudioDb (no raw delegate parent)
  void db.member.$parent;
  // @ts-expect-error db.session.$parent is not on StudioDb (no raw delegate parent)
  void db.session.$parent;

  // @ts-expect-error rateLimitBucket.deleteMany is not on StudioDb (use maintenance handle)
  await db.rateLimitBucket.deleteMany({ where: { key: 'k' } });

  await db.$transaction(async (tx) => {
    // @ts-expect-error tx must not expose $queryRaw
    await tx.$queryRaw``;
    // @ts-expect-error auditLog.update is not on StudioTx
    await tx.auditLog.update(auditUpdateArgs);
    // @ts-expect-error auditIp.update is not on StudioTx
    await tx.auditIp.update({ where: { auditId: 'a' }, data: { ipHmac: 'h' } });
    // @ts-expect-error auditIp.findMany is not on StudioTx
    await tx.auditIp.findMany();
    // @ts-expect-error auditIp.deleteMany is not on StudioTx
    await tx.auditIp.deleteMany({ where: { auditId: 'a' } });
    // @ts-expect-error rateLimitBucket.deleteMany is not on StudioTx
    await tx.rateLimitBucket.deleteMany({ where: { key: 'k' } });
    // @ts-expect-error member.delete is not on StudioTx
    await tx.member.delete({ where: { id: 'm' } });
    // @ts-expect-error tx.session.$parent is not on StudioTx (no raw delegate parent)
    void tx.session.$parent;
    // @ts-expect-error tx.auditLog.$parent is not on StudioTx (no raw delegate parent)
    void tx.auditLog.$parent;
    // @ts-expect-error tx.session.count is not on StudioTx (count not allow-listed)
    await tx.session.count();
    void tx.lockOwnerRows;
    void tx.removeMemberRows;
  });
}

void forbiddenOnStudioDb;