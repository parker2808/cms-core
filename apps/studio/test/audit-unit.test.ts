import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { z } from 'zod';

import {
  AUDIT_META_MAX_BYTES,
  isAuditAction,
  validateAuditMeta,
} from '../src/server/audit/audit-action-meta.ts';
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
import { buildStudioAuthConfig } from '../src/server/auth/studio-auth-config.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';
import { buildCsrfIssueResponse } from '../src/server/http/csrf-issue-response.ts';
import { defineAction } from '../src/server/http/define-action.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { resetRateLimitMemoryForTests } from '../src/server/ratelimit/rate-limit-bucket.ts';
import { type AuthTestDb, createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';
import { createOutputCapture, type OutputCapture } from './auth-output-capture.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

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

const S3_P3_ACTIONS = [
  'project.create',
  'project.update',
  'project.archive',
  'project.restore',
  'channel.create',
  'channel.policy',
  'channel.delete',
] as const;

test('S3 P3 A1: each project and channel action is known and accepted with its meta shape', () => {
  for (const action of S3_P3_ACTIONS) {
    assert.equal(isAuditAction(action), true, action);
  }
  validateAuditMeta('project.create', { channel: 'production', policy: 'latest' });
  validateAuditMeta('project.update', { fields: 'name,note,imageHosts' });
  validateAuditMeta('project.archive', undefined);
  validateAuditMeta('project.restore', {});
  validateAuditMeta('channel.create', { channel: 'staging', policy: 'pinned', releaseId: 'r12' });
  validateAuditMeta('channel.policy', { channel: 'staging', policy: 'latest' });
  validateAuditMeta('channel.delete', { channel: 'staging' });
});

test('S3 P3 A2: unknown meta keys and values outside the allowlists are rejected', () => {
  assert.throws(
    () => validateAuditMeta('project.update', { fields: 'name', note: 'hello' }),
    /unknown field: note/,
  );
  assert.throws(
    () => validateAuditMeta('project.update', { fields: 'name,Free text note' }),
    /comma list of project field names/,
  );
  assert.throws(
    () => validateAuditMeta('project.archive', { note: 'why' }),
    /unknown field: note/,
  );
  assert.throws(
    () => validateAuditMeta('channel.create', { channel: 'staging', name: 'Staging' }),
    /unknown field: name/,
  );
  assert.throws(
    () => validateAuditMeta('channel.policy', { channel: 'staging', policy: 'pinned', host: 'x' }),
    /unknown field: host/,
  );
  assert.throws(
    () => validateAuditMeta('channel.delete', { channel: 'staging', reason: 'cleanup' }),
    /unknown field: reason/,
  );
  assert.throws(
    () => validateAuditMeta('channel.policy', { channel: 'staging', policy: 'draft' }),
    /latest or pinned/,
  );
});

test('S3 P3 A3: project.update requires fields, and channel actions require channel', () => {
  assert.throws(() => validateAuditMeta('project.update', undefined), /required/);
  assert.throws(() => validateAuditMeta('project.update', {}), /fields/);
  assert.throws(() => validateAuditMeta('project.update', { fields: '' }), /fields/);
  assert.throws(() => validateAuditMeta('channel.create', undefined), /required/);
  assert.throws(() => validateAuditMeta('channel.policy', {}), /channel/);
  assert.throws(() => validateAuditMeta('channel.delete', undefined), /required/);
  assert.throws(() => validateAuditMeta('project.create', undefined), /required/);
});

test('S3 P3 A4: a free-text channel or releaseId is rejected by the channel and release rules', () => {
  assert.throws(
    () => validateAuditMeta('channel.create', { channel: 'Free text channel' }),
    /channel name/,
  );
  assert.throws(
    () => validateAuditMeta('project.create', { channel: 'my note here' }),
    /channel name/,
  );
  assert.throws(
    () => validateAuditMeta('channel.delete', { channel: 'a'.repeat(31) }),
    /channel name/,
  );
  assert.throws(() => validateAuditMeta('channel.delete', { channel: '' }), /non-empty/);
  assert.throws(
    () => validateAuditMeta('channel.create', { channel: 'staging', releaseId: 'release notes' }),
    /release id/,
  );
  assert.throws(
    () => validateAuditMeta('channel.policy', { channel: 'staging', releaseId: 'r/12' }),
    /release id/,
  );
});

test('S3 P3 A5: packageVersion is an accepted project.update field', () => {
  validateAuditMeta('project.update', { fields: 'packageVersion' });
  validateAuditMeta('project.update', { fields: 'name,packageVersion,imageHosts' });
});

test('S3 P3 A6: channel.policy without meta is rejected, and releaseId must be a string', () => {
  assert.throws(() => validateAuditMeta('channel.policy', undefined), /required/);
  assert.throws(() => validateAuditMeta('channel.policy', null), /required/);
  assert.throws(
    () => validateAuditMeta('channel.create', { channel: 'staging', releaseId: 42 }),
    /string/,
  );
  assert.throws(
    () => validateAuditMeta('channel.policy', { channel: 'staging', releaseId: ['r12'] }),
    /string/,
  );
});

test('S3 P11 A7: channel.move and release.rollback accept only a channel name, release id and route reason', () => {
  validateAuditMeta('channel.move', { channel: 'staging', releaseId: 'r12', reason: 'manual' });
  validateAuditMeta('release.rollback', { channel: 'production', releaseId: 'r-11', reason: 'rollback' });
  assert.throws(() => validateAuditMeta('channel.move', undefined), /required/);
  assert.throws(() => validateAuditMeta('release.rollback', null), /required/);
  assert.throws(
    () => validateAuditMeta('channel.move', { channel: 'my note here', releaseId: 'r12', reason: 'manual' }),
    /channel name/,
  );
  assert.throws(
    () => validateAuditMeta('release.rollback', { channel: 'production', releaseId: 'release notes', reason: 'rollback' }),
    /release id/,
  );
  assert.throws(
    () => validateAuditMeta('channel.move', { channel: 'staging', releaseId: 'r12', reason: 'cleanup' }),
    /manual or rollback/,
  );
  assert.throws(
    () => validateAuditMeta('release.rollback', { channel: 'production', releaseId: 'r11', reason: 'policy' }),
    /manual or rollback/,
  );
  assert.throws(
    () => validateAuditMeta('channel.move', { channel: 'staging', releaseId: 'r12', reason: 'manual', note: 'x' }),
    /unknown field: note/,
  );
  assert.throws(() => validateAuditMeta('channel.move', { channel: 'staging', reason: 'manual' }), /releaseId/);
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

// B2: sign-in writers pass the trusted client IP to AuditIp (P2-R51, R54, R57).

type SignInCallbacks = {
  signIn: (args: { account: unknown; profile: unknown }) => Promise<unknown>;
};

type SignInEvents = {
  signIn: (args: { user: { id: string }; account: { providerAccountId: string } }) => Promise<void>;
  signOut: (message: unknown) => Promise<void>;
};

const B2_ENV_KEYS = ['VERCEL', 'AUDIT_IP_PEPPER_CURRENT', 'AUDIT_IP_PEPPER_1'] as const;
type B2EnvKey = (typeof B2_ENV_KEYS)[number];

/** Vercel runtime plus a synthetic pepper unless overridden (undefined deletes). process.env is restored. */
async function withB2Env<T>(
  overrides: Partial<Record<B2EnvKey, string | undefined>>,
  fn: () => Promise<T>,
): Promise<T> {
  const defaults: Record<B2EnvKey, string> = {
    VERCEL: '1',
    AUDIT_IP_PEPPER_CURRENT: '1',
    AUDIT_IP_PEPPER_1: VALID_PEPPER_HEX,
  };
  const saved = B2_ENV_KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of B2_ENV_KEYS) {
    const value = key in overrides ? overrides[key] : defaults[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function b2Request(headers: Record<string, string>): Parameters<typeof buildStudioAuthConfig>[2] {
  return new Request('https://studio.test/api/auth/callback/github', {
    headers,
  }) as unknown as Parameters<typeof buildStudioAuthConfig>[2];
}

function b2ExpectedRow(): { ipHmac: string; keyVer: number } {
  const config = loadAuditIpPepperConfig({
    NODE_ENV: 'test',
    AUDIT_IP_PEPPER_CURRENT: '1',
    AUDIT_IP_PEPPER_1: VALID_PEPPER_HEX,
  });
  const { ipHmac, keyVer } = hmacIpNormalized(normalizeIpForAudit(DOC_IP)!, config);
  return { ipHmac, keyVer };
}

function b2AuditIpRows(db: AuthTestDb): Array<{ ipHmac: string; keyVer: number }> {
  return db.__auditIpRows.map(({ ipHmac, keyVer }) => ({ ipHmac, keyVer }));
}

const B2_NOW = () => new Date(FIXED_NOW);
const B2_DOC_HEADERS = { 'x-vercel-forwarded-for': DOC_IP };

test('B2-1 login.ok writes one AuditIp with the expected HMAC (P2-R51)', async () => {
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B2_NOW);
    const config = buildStudioAuthConfig(studioTestEnv(), db, b2Request(B2_DOC_HEADERS), B2_NOW);
    await (config.events as unknown as SignInEvents).signIn({
      user: { id: 'u-b2-1' },
      account: { providerAccountId: '4001' },
    });
    assert.equal(db.__audits.filter((row) => row.action === 'auth.login.ok').length, 1);
    assert.deepEqual(b2AuditIpRows(db), [b2ExpectedRow()]);
  });
});

test('B2-2 logout writes one AuditIp with the expected HMAC (P2-R51)', async () => {
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B2_NOW);
    const config = buildStudioAuthConfig(studioTestEnv(), db, b2Request(B2_DOC_HEADERS), B2_NOW);
    await (config.events as unknown as SignInEvents).signOut({ session: { userId: 'u-b2-2' } });
    assert.equal(db.__audits.filter((row) => row.action === 'auth.logout').length, 1);
    assert.deepEqual(b2AuditIpRows(db), [b2ExpectedRow()]);
  });
});

test('B2-3a denied login with a non-numeric id writes one AuditIp (P2-R51)', async () => {
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B2_NOW);
    const config = buildStudioAuthConfig(studioTestEnv(), db, b2Request(B2_DOC_HEADERS), B2_NOW);
    const result = await (config.callbacks as unknown as SignInCallbacks).signIn({
      account: { providerAccountId: 'not-numeric' },
      profile: { id: 'not-numeric' },
    });
    assert.equal(result, false);
    assert.equal(db.__audits.filter((row) => row.action === 'auth.login.denied').length, 1);
    assert.deepEqual(b2AuditIpRows(db), [b2ExpectedRow()]);
  });
});

test('B2-3b denied login for a non-allowlisted id writes one AuditIp (P2-R51)', async () => {
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B2_NOW);
    const config = buildStudioAuthConfig(studioTestEnv(), db, b2Request(B2_DOC_HEADERS), B2_NOW);
    const result = await (config.callbacks as unknown as SignInCallbacks).signIn({
      account: { providerAccountId: '4002' },
      profile: { id: 4002, login: 'not-allowed' },
    });
    assert.equal(result, false);
    assert.equal(db.__audits.filter((row) => row.action === 'auth.login.denied').length, 1);
    assert.deepEqual(b2AuditIpRows(db), [b2ExpectedRow()]);
  });
});

test('B2-4 owner reset writes member.owner.reset with one AuditIp (P2-R51)', async () => {
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B2_NOW);
    const env = studioTestEnv({ ownerGithubId: '4004', ownerReset: true });
    const config = buildStudioAuthConfig(env, db, b2Request(B2_DOC_HEADERS), B2_NOW);
    const result = await (config.callbacks as unknown as SignInCallbacks).signIn({
      account: { providerAccountId: '4004' },
      profile: { id: 4004, login: 'owner' },
    });
    assert.equal(result, true);
    assert.equal(db.__audits.filter((row) => row.action === 'member.owner.reset').length, 1);
    assert.deepEqual(b2AuditIpRows(db), [b2ExpectedRow()]);
  });
});

test('B2-5 x-forwarded-for alone writes no AuditIp (P2-R54)', async () => {
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B2_NOW);
    const request = b2Request({ 'x-forwarded-for': DOC_IP });
    const config = buildStudioAuthConfig(studioTestEnv(), db, request, B2_NOW);
    await (config.events as unknown as SignInEvents).signIn({
      user: { id: 'u-b2-5' },
      account: { providerAccountId: '4005' },
    });
    assert.equal(db.__audits.length, 1);
    assert.deepEqual(b2AuditIpRows(db), []);
  });
});

test('B2-6 VERCEL unset writes no AuditIp even with the trusted header (P2-R54)', async () => {
  await withB2Env({ VERCEL: undefined }, async () => {
    const db = createAuthTestDb(B2_NOW);
    const config = buildStudioAuthConfig(studioTestEnv(), db, b2Request(B2_DOC_HEADERS), B2_NOW);
    await (config.events as unknown as SignInEvents).signIn({
      user: { id: 'u-b2-6' },
      account: { providerAccountId: '4006' },
    });
    assert.equal(db.__audits.length, 1);
    assert.deepEqual(b2AuditIpRows(db), []);
  });
});

test('B2-7 no pepper on Vercel: sign-in events complete with AuditLog only', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    await withB2Env({ AUDIT_IP_PEPPER_CURRENT: undefined, AUDIT_IP_PEPPER_1: undefined }, async () => {
      const db = createAuthTestDb(B2_NOW);
      const config = buildStudioAuthConfig(studioTestEnv(), db, b2Request(B2_DOC_HEADERS), B2_NOW);
      const events = config.events as unknown as SignInEvents;
      await events.signIn({ user: { id: 'u-b2-7' }, account: { providerAccountId: '4007' } });
      await events.signOut({ session: { userId: 'u-b2-7' } });
      assert.deepEqual(
        db.__audits.map((row) => row.action),
        ['auth.login.ok', 'auth.logout'],
      );
      assert.deepEqual(b2AuditIpRows(db), []);
    });
  } finally {
    capture.restore();
  }
  assert.equal(skipWarnings(capture).length, 2);
  assert.ok(!capture.blob().includes(DOC_IP));
});

test('B2-8 R57: expired AuditIp batch is deleted at sign-in; a rejecting delete does not reject the event', async () => {
  const base = createAuthTestDb(B2_NOW);
  const calls: string[] = [];
  let deleteRejects = false;
  // Every delegate is the auth fixture's, except auditIp.findMany/deleteMany, which the retention handle uses.
  const client = {
    member: base.member,
    user: base.user,
    account: base.account,
    session: base.session,
    auditLog: base.auditLog,
    rateLimitBucket: base.rateLimitBucket,
    project: { create: async () => null, findMany: async () => [], findUnique: async () => null, update: async () => null },
    channel: { create: async () => null, deleteMany: async () => null, findMany: async () => [], updateMany: async () => null },
    channelMove: { create: async () => null, findMany: async () => [] },
    draft: { create: async () => null, findMany: async () => [], findUnique: async () => null, updateMany: async () => null },
    projectWebhook: { create: async () => null, findUnique: async () => null, updateMany: async () => null },
    outbox: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    deliveryToken: { create: async () => null, findFirst: async () => null, findMany: async () => [], updateMany: async () => null },
    auditIp: {
      create: base.auditIp.create,
      async findMany() {
        calls.push('findMany');
        return [{ auditId: 'expired-audit-1' }];
      },
      async deleteMany() {
        calls.push('deleteMany');
        if (deleteRejects) throw new Error('delete failed');
        return { count: 1 };
      },
    },
    $disconnect: async () => {},
    $transaction: async () => {
      throw new Error('unused');
    },
  };
  const db = wrapPrismaClientAsStudioDb(client as never);
  const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, B2_NOW);
  const events = config.events as unknown as SignInEvents;
  await events.signIn({ user: { id: 'u-b2-8a' }, account: { providerAccountId: '4008' } });
  assert.deepEqual(calls, ['findMany', 'deleteMany']);
  deleteRejects = true;
  const capture = createOutputCapture();
  capture.install();
  try {
    await assert.doesNotReject(
      events.signIn({ user: { id: 'u-b2-8b' }, account: { providerAccountId: '4009' } }),
    );
  } finally {
    capture.restore();
  }
  assert.equal(base.__audits.filter((row) => row.action === 'auth.login.ok').length, 2);
  // One fixed warning per failed batch: no error text ("delete failed") and no IP.
  const warnings = retentionWarnings(capture);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]!.lvl, 'warn');
  assert.equal(warnings[0]!.code, 'retention_failed');
  assert.ok(!capture.blob().includes('delete failed'));
});

test('B2-9 auditIp.create failure does not block login.ok or logout (P2-R48: events catch it)', async (t) => {
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B2_NOW);
    t.mock.method(db.auditIp, 'create', async () => {
      throw new Error('auditIp write failed');
    });
    const config = buildStudioAuthConfig(studioTestEnv(), db, b2Request(B2_DOC_HEADERS), B2_NOW);
    const events = config.events as unknown as SignInEvents;
    const capture = createOutputCapture();
    capture.install();
    try {
      await assert.doesNotReject(
        events.signIn({ user: { id: 'u-b2-9' }, account: { providerAccountId: '4011' } }),
      );
      await assert.doesNotReject(events.signOut({ session: { userId: 'u-b2-9' } }));
    } finally {
      capture.restore();
    }
    // Current behaviour: no transaction wraps these writes, so the AuditLog rows stay; no AuditIp row.
    assert.deepEqual(
      db.__audits.map((row) => row.action),
      ['auth.login.ok', 'auth.logout'],
    );
    assert.deepEqual(db.__auditIpRows, []);
    assert.equal(capture.blob().split('audit-append-failed').length - 1, 2);
  });
});

test('B2-10 owner reset: auditIp.create failure rolls back the reset and denies sign-in (P2-R48)', async () => {
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B2_NOW);
    await db.member.create({
      data: {
        githubId: '4020',
        login: 'other-owner',
        role: 'owner',
        status: 'active',
        lastLoginAt: B2_NOW(),
      },
    });
    // The fixture's tx.auditIp is a separate handle from db.auditIp, so fail it inside the transaction.
    const realTransaction = db.$transaction.bind(db) as unknown as (
      fn: (tx: Record<string, unknown>) => Promise<unknown>,
      options?: unknown,
    ) => Promise<unknown>;
    (db as unknown as Record<string, unknown>).$transaction = (
      fn: (tx: Record<string, unknown>) => Promise<unknown>,
      options?: unknown,
    ) =>
      realTransaction(
        (tx) =>
          fn({
            ...tx,
            auditIp: {
              create: async () => {
                throw new Error('auditIp write failed');
              },
            },
          }),
        options,
      );
    const signInAs = (ownerReset: boolean) =>
      (
        buildStudioAuthConfig(
          studioTestEnv({ ownerGithubId: '4021', ownerReset }),
          db,
          b2Request(B2_DOC_HEADERS),
          B2_NOW,
        ).callbacks as unknown as SignInCallbacks
      ).signIn({ account: { providerAccountId: '4021' }, profile: { id: 4021, login: 'owner' } });

    assert.equal(await signInAs(true), false);
    // Rolled back: no reset row, the other owner stays active, and the owner row was not created.
    assert.equal(db.__audits.filter((row) => row.action === 'member.owner.reset').length, 0);
    assert.equal((await db.member.findUnique({ where: { githubId: '4020' } }))?.status, 'active');
    assert.equal(await db.member.findUnique({ where: { githubId: '4021' } }), null);

    // Unsetting STUDIO_OWNER_RESET: the reset path is skipped, so the failing write is never reached.
    assert.equal(await signInAs(false), true);
    assert.equal((await db.member.findUnique({ where: { githubId: '4021' } }))?.role, 'owner');
    assert.equal((await db.member.findUnique({ where: { githubId: '4020' } }))?.status, 'active');
  });
});

function retentionWarnings(capture: OutputCapture): Array<Record<string, unknown>> {
  const streams = (JSON.parse(capture.blob()) as { streams: string[] }).streams;
  return streams
    .join('')
    .split('\n')
    .filter((line) => line.includes('audit.ip.retention_failed'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

// B3: HTTP writers pass the trusted client IP to AuditIp on csrf.reject (route and action) and csrf.refresh (P2-R48, R51, R54).

const B3_NOW = () => new Date(FIXED_NOW);
const B3_ROUTE_URL = `${HTTP_TEST_ORIGIN}/api/studio/b3-probe`;
const B3_CSRF_URL = `${HTTP_TEST_ORIGIN}/api/studio/session/csrf`;
const B3_COMMA_HEADERS = { 'x-vercel-forwarded-for': `${DOC_IP}, 198.51.100.1` };
const b3RouteInput = studioRouteInputSchema(z.object({ ping: z.string() }).strict());
const b3ActionInput = z.object({ ping: z.string() }).strict();

function b3RouteReject(
  db: AuthTestDb,
  plain: string,
  extra: Record<string, string>,
): Promise<Response> {
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: b3RouteInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: B3_NOW },
  );
  return route.POST!(
    asStudioRequest(B3_ROUTE_URL, {
      method: 'POST',
      headers: actionHeaders(plain, 'bad-csrf', extra),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
}

/** Server action called with a wrong CSRF token; the synthetic request is built from headersForTest. */
function b3ActionReject(
  db: AuthTestDb,
  plain: string,
  extra: Record<string, string>,
): Promise<{ ok: boolean; error?: { code: string } }> {
  const action = defineAction(
    {
      action: 'settings.manage',
      input: b3ActionInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: B3_NOW,
      headersForTest: actionHeaders(plain, 'bad-csrf', extra),
    },
  );
  return action('bad-csrf', { ping: 'x' }) as Promise<{ ok: boolean; error?: { code: string } }>;
}

function b3Refresh(
  db: AuthTestDb,
  plain: string,
  csrf: string,
  extra: Record<string, string>,
): Promise<Response> {
  return buildCsrfIssueResponse(
    asStudioRequest(B3_CSRF_URL, { method: 'POST', headers: actionHeaders(plain, csrf, extra) }),
    { db, now: new Date(FIXED_NOW), studioOrigin: HTTP_TEST_ORIGIN, mode: 'refresh' },
  );
}

const b3Audits = (db: AuthTestDb, action: string) =>
  db.__audits.filter((row) => row.action === action);

/** Makes the transaction handle's auditIp.create throw. The fixture's tx.auditIp is separate from db.auditIp (as in B2-10). */
function b3FailTxAuditIp(db: AuthTestDb): void {
  const realTransaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: Record<string, unknown>) => Promise<unknown>,
    options?: unknown,
  ) => Promise<unknown>;
  (db as unknown as Record<string, unknown>).$transaction = (
    fn: (tx: Record<string, unknown>) => Promise<unknown>,
    options?: unknown,
  ) =>
    realTransaction(
      (tx) =>
        fn({
          ...tx,
          auditIp: {
            create: async () => {
              throw new Error('auditIp write failed');
            },
          },
        }),
      options,
    );
}

test('B3-1 route csrf.reject writes one AuditIp with the expected HMAC (P2-R51)', async () => {
  resetRateLimitMemoryForTests();
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B3_NOW);
    const { plain } = await seedSession(db, new Date(FIXED_NOW), 'owner');
    const response = await b3RouteReject(db, plain, B2_DOC_HEADERS);
    assert.equal(response.status, 403);
    assert.equal(b3Audits(db, 'csrf.reject').length, 1);
    assert.deepEqual(b2AuditIpRows(db), [b2ExpectedRow()]);
  });
});

test('B3-2 action csrf.reject writes one AuditIp with the expected HMAC (P2-R51)', async () => {
  resetRateLimitMemoryForTests();
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B3_NOW);
    const { plain } = await seedSession(db, new Date(FIXED_NOW), 'owner');
    const result = await b3ActionReject(db, plain, B2_DOC_HEADERS);
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, 'CSRF_INVALID');
    assert.equal(b3Audits(db, 'csrf.reject').length, 1);
    assert.deepEqual(b2AuditIpRows(db), [b2ExpectedRow()]);
  });
});

test('B3-3 csrf.refresh writes one AuditIp with the expected HMAC (P2-R51)', async () => {
  resetRateLimitMemoryForTests();
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B3_NOW);
    const { plain, csrf } = await seedSession(db, new Date(FIXED_NOW), 'owner');
    const response = await b3Refresh(db, plain, csrf, B2_DOC_HEADERS);
    assert.equal(response.status, 200);
    assert.equal(b3Audits(db, 'csrf.refresh').length, 1);
    assert.deepEqual(b2AuditIpRows(db), [b2ExpectedRow()]);
  });
});

test('B3-4 comma-separated trusted header: AuditLog rows and no AuditIp on all three writers (P2-R54)', async () => {
  resetRateLimitMemoryForTests();
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B3_NOW);
    const { plain, csrf } = await seedSession(db, new Date(FIXED_NOW), 'owner');
    assert.equal((await b3RouteReject(db, plain, B3_COMMA_HEADERS)).status, 403);
    assert.equal((await b3ActionReject(db, plain, B3_COMMA_HEADERS)).ok, false);
    assert.equal((await b3Refresh(db, plain, csrf, B3_COMMA_HEADERS)).status, 200);
    assert.equal(b3Audits(db, 'csrf.reject').length, 2);
    assert.equal(b3Audits(db, 'csrf.refresh').length, 1);
    assert.deepEqual(db.__auditIpRows, []);
  });
});

test('B3-5 no pepper on Vercel: csrf.refresh still 200 with cookie, AuditLog only, one warning (guards B1)', async () => {
  resetRateLimitMemoryForTests();
  const db = createAuthTestDb(B3_NOW);
  const capture = createOutputCapture();
  let response: Response;
  capture.install();
  try {
    response = await withB2Env({ AUDIT_IP_PEPPER_CURRENT: undefined, AUDIT_IP_PEPPER_1: undefined }, async () => {
      const { plain, csrf } = await seedSession(db, new Date(FIXED_NOW), 'owner');
      return b3Refresh(db, plain, csrf, B2_DOC_HEADERS);
    });
  } finally {
    capture.restore();
  }
  assert.equal(response.status, 200);
  assert.notEqual(response.headers.get('set-cookie'), null);
  assert.equal(b3Audits(db, 'csrf.refresh').length, 1);
  assert.deepEqual(db.__auditIpRows, []);
  assert.equal(skipWarnings(capture).length, 1);
  assert.ok(!capture.blob().includes(DOC_IP));
});

test('B3-6 csrf.refresh: auditIp.create failure gives 503 and rolls back the rotation (P2-R48)', async () => {
  resetRateLimitMemoryForTests();
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B3_NOW);
    const { plain, csrf } = await seedSession(db, new Date(FIXED_NOW), 'owner');
    const before = [...db.__sessions.values()][0]!.csrfHash;
    b3FailTxAuditIp(db);
    const response = await b3Refresh(db, plain, csrf, B2_DOC_HEADERS);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: { code: 'UNAVAILABLE' } });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal([...db.__sessions.values()][0]!.csrfHash, before);
    assert.equal(b3Audits(db, 'csrf.refresh').length, 0);
    assert.deepEqual(db.__auditIpRows, []);
  });
});

test('B3-7 csrf.reject: auditIp.create failure is swallowed, the AuditLog row stays, reply unchanged (P2-R48)', async (t) => {
  resetRateLimitMemoryForTests();
  await withB2Env({}, async () => {
    const db = createAuthTestDb(B3_NOW);
    const { plain } = await seedSession(db, new Date(FIXED_NOW), 'owner');
    t.mock.method(db.auditIp, 'create', async () => {
      throw new Error('auditIp write failed');
    });
    const response = await b3RouteReject(db, plain, B2_DOC_HEADERS);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: { code: 'CSRF_INVALID' } });
    const result = await b3ActionReject(db, plain, B2_DOC_HEADERS);
    assert.equal(result.error?.code, 'CSRF_INVALID');
    // Current behaviour: the reject append has no transaction, so both AuditLog rows stay and no AuditIp row exists.
    assert.equal(b3Audits(db, 'csrf.reject').length, 2);
    assert.deepEqual(db.__auditIpRows, []);
  });
});