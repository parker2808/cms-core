import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { AUDIT_META_MAX_BYTES,validateAuditMeta } from '../src/server/audit/audit-action-meta.ts';
import {
  type AuditIpPepperConfig,
  hmacIpNormalized,
  loadAuditIpPepperConfig,
} from '../src/server/audit/audit-pepper.ts';
import { appendAuditLog, listAuditLogs } from '../src/server/audit/audit-repository.ts';
import { getClientIp } from '../src/server/audit/client-ip.ts';
import { normalizeIpForAudit } from '../src/server/audit/ip-normalize.ts';
import { createAuthTestDb } from './auth-fixtures.ts';

function syntheticPepperConfig(): AuditIpPepperConfig {
  const pepper = randomBytes(32);
  return { currentKeyVer: 1, peppers: new Map([[1, pepper]]) };
}

test('audit meta size and strict fields (P2-R47)', () => {
  validateAuditMeta('auth.login.denied', { reason: 'sign_in_denied' });
  assert.throws(() => validateAuditMeta('auth.login.denied', { reason: 'x', extra: true }));
  const big = { reason: 'x'.repeat(AUDIT_META_MAX_BYTES) };
  assert.throws(() => validateAuditMeta('auth.login.denied', big));
});

test('IPv6 truncates to /64 (P2-R53)', () => {
  assert.equal(normalizeIpForAudit('203.0.113.5'), '203.0.113.5');
  assert.match(
    normalizeIpForAudit('2001:db8:1234:5678::abcd') ?? '',
    /^2001:0db8:1234:5678::$/,
  );
});

test('pepper shorter than 32 bytes rejected (P2-R55)', () => {
  assert.throws(() =>
    loadAuditIpPepperConfig({
      AUDIT_IP_PEPPER_CURRENT: '1',
      AUDIT_IP_PEPPER_1: 'short',
    }),
  );
});

test('append stores HMAC not raw IP (P2-R51)', async () => {
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const config = syntheticPepperConfig();
  const raw = '203.0.113.99';
  const normalized = normalizeIpForAudit(raw)!;
  const { ipHmac } = hmacIpNormalized(normalized, config);
  await appendAuditLog(db, {
    action: 'auth.login.ok',
    outcome: 'ok',
    clientIp: raw,
    pepperConfig: config,
  });
  const serialized = JSON.stringify(db.__audits);
  assert.ok(!serialized.includes(raw));
  assert.equal((await db.auditIp.findMany())[0]!.ipHmac, ipHmac);
});

test('getClientIp is null off Vercel (P2-R54)', () => {
  assert.equal(getClientIp(undefined, {}), null);
});

test('list uses cursor page size 50 (P2-R49)', async () => {
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const base = new Date('2026-06-01T12:00:00.000Z').getTime();
  for (let i = 0; i < 55; i += 1) {
    await appendAuditLog(db, {
      action: 'auth.logout',
      outcome: 'ok',
      targetId: `u-${i}`,
      at: new Date(base - i * 1000),
    });
  }
  const first = await listAuditLogs(db, {});
  assert.equal(first.rows.length, 50);
  assert.ok(first.nextCursor);
  const second = await listAuditLogs(db, {}, first.nextCursor);
  assert.ok(second.rows.length >= 4 && second.rows.length <= 5);
});