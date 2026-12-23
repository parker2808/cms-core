import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { AUDIT_META_MAX_BYTES, validateAuditMeta } from '../src/server/audit/audit-action-meta.ts';
import {
  type AuditIpPepperConfig,
  hmacIpNormalized,
  loadAuditIpPepperConfig,
} from '../src/server/audit/audit-pepper.ts';
import { appendAuditLog, listAuditLogs } from '../src/server/audit/audit-repository.ts';
import {
  getClientIp,
  isVercelRuntime,
  VERCEL_TRUSTED_CLIENT_IP_HEADER,
} from '../src/server/audit/client-ip.ts';
import { normalizeIpForAudit } from '../src/server/audit/ip-normalize.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { createOutputCapture, type OutputCapture } from './auth-output-capture.ts';

const VALID_PEPPER_HEX = randomBytes(32).toString('hex');
const FIXED_NOW = '2026-06-01T12:00:00.000Z';
const NO_PEPPER_ENV: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
/** Invalid hex (ends in "zz"). Must never appear in logs or rows. */
const INVALID_PEPPER_TEXT = `${'a1'.repeat(16)}zz`;
const INVALID_PEPPER_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  AUDIT_IP_PEPPER_CURRENT: '1',
  AUDIT_IP_PEPPER_1: INVALID_PEPPER_TEXT,
};
/** Documentation-range IP (RFC 5737). */
const DOC_IP = '203.0.113.7';

function syntheticPepperConfig(): AuditIpPepperConfig {
  const pepper = randomBytes(32);
  return { currentKeyVer: 1, peppers: new Map([[1, pepper]]) };
}

/** Parsed `audit.ip.skipped` lines captured from stdout. */
function skipWarnings(capture: OutputCapture): Array<Record<string, unknown>> {
  const streams = (JSON.parse(capture.blob()) as { streams: string[] }).streams;
  return streams
    .join('')
    .split('\n')
    .filter((line) => line.includes('audit.ip.skipped'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

test('audit meta size and strict fields (P2-R47)', () => {
  validateAuditMeta('auth.login.denied', { reason: 'sign_in_denied' });
  assert.throws(() => validateAuditMeta('auth.login.denied', { reason: 'x', extra: true }));
  const big = { reason: 'x'.repeat(AUDIT_META_MAX_BYTES) };
  assert.throws(() => validateAuditMeta('auth.login.denied', big));
});

test('validateAuditMeta rejects unknown action before null meta (P2-R48 meta)', () => {
  assert.throws(() => validateAuditMeta('bogus.action', undefined), /unknown audit action/);
});

test('member.owner.reset requires disabledOwners meta', () => {
  assert.throws(() => validateAuditMeta('member.owner.reset', undefined), /required/);
  validateAuditMeta('member.owner.reset', { disabledOwners: 0 });
});

test('validateAuditMeta rejects non-plain meta values', () => {
  assert.throws(() => validateAuditMeta('auth.login.denied', new Date()), /plain object/);
  assert.throws(() => validateAuditMeta('settings.change', ['key']), /plain object/);
  assert.throws(() => validateAuditMeta('auth.login.denied', new Map()), /plain object/);
  class Box {
    reason = 'x';
  }
  assert.throws(() => validateAuditMeta('auth.login.denied', new Box()), /plain object/);
});

test('validateAuditMeta byte limit boundary (P2-R47)', () => {
  let reason = 'x';
  while (Buffer.byteLength(JSON.stringify({ reason }), 'utf8') < AUDIT_META_MAX_BYTES) {
    reason += 'x';
  }
  while (Buffer.byteLength(JSON.stringify({ reason }), 'utf8') > AUDIT_META_MAX_BYTES) {
    reason = reason.slice(0, -1);
  }
  assert.equal(Buffer.byteLength(JSON.stringify({ reason }), 'utf8'), AUDIT_META_MAX_BYTES);
  validateAuditMeta('auth.login.denied', { reason });
  assert.throws(
    () => validateAuditMeta('auth.login.denied', { reason: `${reason}x` }),
    /exceeds/,
  );
});

test('IPv4 canonicalization and rejection (P2-R53)', () => {
  assert.equal(normalizeIpForAudit('203.0.113.5'), '203.0.113.5');
  assert.equal(normalizeIpForAudit('x.1.1.1'), null);
  assert.equal(normalizeIpForAudit('1.2.3.'), null);
  assert.equal(normalizeIpForAudit('1.02.3.4'), null);
  assert.equal(normalizeIpForAudit('203.0.113.5:443'), null);
});

test('IPv6 rejects triple-colon and embedded junk before mapped IPv4', () => {
  assert.equal(normalizeIpForAudit(':::'), null);
  assert.equal(normalizeIpForAudit('1:::2'), null);
  assert.equal(normalizeIpForAudit('junk::ffff:1.2.3.4'), null);
});

test('IPv6 truncation and rejection (P2-R53)', () => {
  assert.match(
    normalizeIpForAudit('2001:db8:1234:5678::abcd') ?? '',
    /^2001:0db8:1234:5678::$/,
  );
  assert.equal(normalizeIpForAudit('zzzz::1'), null);
  assert.equal(normalizeIpForAudit('a::b::c'), null);
});

test('IPv4-mapped IPv6 hashes embedded IPv4', () => {
  assert.equal(normalizeIpForAudit('::ffff:203.0.113.9'), '203.0.113.9');
});

test('pepper hex decode and validation (P2-R55)', () => {
  const envBase = { ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv;
  assert.throws(() =>
    loadAuditIpPepperConfig({
      ...envBase,
      AUDIT_IP_PEPPER_CURRENT: '1',
      AUDIT_IP_PEPPER_1: 'short',
    }),
  );
  const thirtyOneBytes = 'aa'.repeat(31);
  assert.throws(() =>
    loadAuditIpPepperConfig({
      ...envBase,
      AUDIT_IP_PEPPER_CURRENT: '1',
      AUDIT_IP_PEPPER_1: thirtyOneBytes,
    }),
  );
  const cfg = loadAuditIpPepperConfig({
    ...envBase,
    AUDIT_IP_PEPPER_CURRENT: '1',
    AUDIT_IP_PEPPER_1: `  ${VALID_PEPPER_HEX}  `,
  });
  assert.equal(cfg.currentKeyVer, 1);
  assert.throws(() =>
    loadAuditIpPepperConfig({
      ...envBase,
      AUDIT_IP_PEPPER_CURRENT: '2',
      AUDIT_IP_PEPPER_1: VALID_PEPPER_HEX,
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
  assert.equal(db.__auditIpRows[0]!.ipHmac, ipHmac);
});

test('wrong keyVer in config fails append path unit check', () => {
  const config = syntheticPepperConfig();
  assert.throws(
    () => hmacIpNormalized('203.0.113.1', config, 99),
    /not configured/,
  );
});

test('getClientIp on Vercel uses trusted header only (P2-R54)', () => {
  assert.equal(isVercelRuntime({}), false);
  assert.equal(isVercelRuntime({ vercel: '0' }), false);
  assert.equal(isVercelRuntime({ vercel: 'false' }), false);
  assert.equal(isVercelRuntime({ vercel: '1' }), true);
  const headerMap = new Map<string, string>([
    [VERCEL_TRUSTED_CLIENT_IP_HEADER, '203.0.113.5'],
    ['x-forwarded-for', '198.51.100.99'],
  ]);
  const req = {
    headers: { get: (name: string) => headerMap.get(name) ?? null },
  } as Parameters<typeof getClientIp>[0];
  assert.equal(getClientIp(req, { vercel: '1' }), '203.0.113.5');
  const listReq = {
    headers: {
      get: (name: string) =>
        name === VERCEL_TRUSTED_CLIENT_IP_HEADER ? '203.0.113.5, 198.51.100.1' : null,
    },
  } as Parameters<typeof getClientIp>[0];
  assert.equal(getClientIp(listReq, { vercel: '1' }), null, 'comma-separated lists are rejected');
  assert.equal(getClientIp(req, {}), null);
  assert.equal(getClientIp(undefined, { vercel: '1' }), null);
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

test('B1-1 IP with no pepper env: AuditLog kept, no AuditIp, one warning (P2-R55 fail-soft)', async () => {
  const db = createAuthTestDb(() => new Date(FIXED_NOW));
  const capture = createOutputCapture();
  capture.install();
  try {
    const row = await appendAuditLog(
      db,
      { action: 'auth.login.ok', outcome: 'ok', clientIp: DOC_IP },
      undefined,
      NO_PEPPER_ENV,
    );
    assert.ok(row.id);
  } finally {
    capture.restore();
  }
  assert.equal(db.__audits.length, 1);
  assert.equal(db.__auditIpRows.length, 0);
  const warnings = skipWarnings(capture);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]!.lvl, 'warn');
  assert.equal(warnings[0]!.code, 'pepper_unavailable');
  assert.ok(!capture.blob().includes(DOC_IP));
});

test('B1-2 IP with invalid hex pepper: same outcome, pepper text never logged', async () => {
  const db = createAuthTestDb(() => new Date(FIXED_NOW));
  const capture = createOutputCapture();
  capture.install();
  try {
    await appendAuditLog(
      db,
      { action: 'auth.login.ok', outcome: 'ok', clientIp: DOC_IP },
      undefined,
      INVALID_PEPPER_ENV,
    );
  } finally {
    capture.restore();
  }
  assert.equal(db.__audits.length, 1);
  assert.equal(db.__auditIpRows.length, 0);
  const warnings = skipWarnings(capture);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]!.code, 'pepper_unavailable');
  assert.ok(!capture.blob().includes(INVALID_PEPPER_TEXT));
});

test('B1-3 injected config lacking the current version: same outcome', async () => {
  const db = createAuthTestDb(() => new Date(FIXED_NOW));
  const pepper = randomBytes(32);
  const config: AuditIpPepperConfig = { currentKeyVer: 2, peppers: new Map([[1, pepper]]) };
  const capture = createOutputCapture();
  capture.install();
  try {
    await appendAuditLog(db, {
      action: 'auth.login.ok',
      outcome: 'ok',
      clientIp: DOC_IP,
      pepperConfig: config,
    });
  } finally {
    capture.restore();
  }
  assert.equal(db.__audits.length, 1);
  assert.equal(db.__auditIpRows.length, 0);
  assert.equal(skipWarnings(capture).length, 1);
  assert.ok(!capture.blob().includes(pepper.toString('hex')));
});

test('B1-4 auditIp.create rejects with valid config: append still rejects (P2-R48)', async (t) => {
  const db = createAuthTestDb(() => new Date(FIXED_NOW));
  t.mock.method(db.auditIp, 'create', async () => {
    throw new Error('auditIp write failed');
  });
  await assert.rejects(
    () =>
      appendAuditLog(db, {
        action: 'auth.login.ok',
        outcome: 'ok',
        clientIp: DOC_IP,
        pepperConfig: syntheticPepperConfig(),
      }),
    /auditIp write failed/,
  );
});

test('B1-5 warning and rows contain neither the IP nor pepper text', async () => {
  const db = createAuthTestDb(() => new Date(FIXED_NOW));
  const capture = createOutputCapture();
  capture.install();
  try {
    await appendAuditLog(
      db,
      { action: 'auth.login.ok', outcome: 'ok', clientIp: DOC_IP },
      undefined,
      INVALID_PEPPER_ENV,
    );
  } finally {
    capture.restore();
  }
  const warnings = skipWarnings(capture);
  assert.equal(warnings.length, 1);
  assert.deepEqual(Object.keys(warnings[0]!).sort(), ['code', 'event', 'lvl', 't']);
  assert.equal(warnings[0]!.code, 'pepper_unavailable');
  const rows = JSON.stringify(db.__audits);
  for (const secret of [DOC_IP, INVALID_PEPPER_TEXT]) {
    assert.ok(!capture.blob().includes(secret));
    assert.ok(!rows.includes(secret));
  }
});

test('B1-6 no IP: no warning and no AuditIp, even without pepper env', async () => {
  const db = createAuthTestDb(() => new Date(FIXED_NOW));
  const capture = createOutputCapture();
  capture.install();
  try {
    await appendAuditLog(db, { action: 'auth.logout', outcome: 'ok' }, undefined, NO_PEPPER_ENV);
  } finally {
    capture.restore();
  }
  assert.equal(db.__audits.length, 1);
  assert.equal(db.__auditIpRows.length, 0);
  assert.equal(skipWarnings(capture).length, 0);
});

test('B1 warning is once per skipped write', async () => {
  const db = createAuthTestDb(() => new Date(FIXED_NOW));
  const capture = createOutputCapture();
  capture.install();
  try {
    for (let i = 0; i < 3; i += 1) {
      await appendAuditLog(
        db,
        { action: 'auth.login.ok', outcome: 'ok', clientIp: DOC_IP },
        undefined,
        NO_PEPPER_ENV,
      );
    }
  } finally {
    capture.restore();
  }
  assert.equal(db.__audits.length, 3);
  assert.equal(skipWarnings(capture).length, 3);
});