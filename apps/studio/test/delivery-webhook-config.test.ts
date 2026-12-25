import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { verifyWebhook } from '@parker2808/cms-core/release';

import { validateAuditMeta } from '../src/server/audit/audit-action-meta.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import {
  putWebhookConfig,
  readWebhookConfig,
  testWebhook,
  WEBHOOK_PREVIOUS_WINDOW_MS,
  WEBHOOK_TEST_INTERVAL_MS,
  type WebhookCtx,
} from '../src/server/delivery/webhook-config.ts';
import { decryptWebhookSecret, type WebhookKeyEnv } from '../src/server/delivery/webhook-secret.ts';
import type { WebhookRequest, WebhookSendResult } from '../src/server/delivery/webhook-send.ts';
import { mapThrownHandlerError } from '../src/server/http/api-response.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';

// S6 P8 (design section 5, Revision 1 R1.2, R1.3): the webhook service over an in-memory fake of the rows it reads
// and writes. The fake runs each transaction on a snapshot and restores it when the callback throws, so a failed
// write leaves no row behind. Keys are generated per run; no secret or URL literal is committed. No network: the
// sender is a fake that records what it was given.

// Owner-only is enforced by defineRoute before a handler runs (routes-permission-matrix covers the answers).
const OWNER = { memberId: 'm-owner' };
const T0 = Date.UTC(2026, 11, 25, 10, 0, 0);
const HOUR = 60 * 60 * 1000;
const URL_ONE = 'https://hooks.example.test/cms';
const URL_TWO = 'https://hooks.example.test/cms-two';
const KEY_ONE = randomBytes(32).toString('hex');
const KEY_TWO = randomBytes(32).toString('hex');
const ENV_ONE: WebhookKeyEnv = { WEBHOOK_KEY_CURRENT: '1', WEBHOOK_KEY_1: KEY_ONE };
const ENV_TWO_ONLY: WebhookKeyEnv = { WEBHOOK_KEY_CURRENT: '2', WEBHOOK_KEY_2: KEY_TWO };
const ENV_BOTH: WebhookKeyEnv = { ...ENV_ONE, WEBHOOK_KEY_2: KEY_TWO, WEBHOOK_KEY_CURRENT: '2' };

type Row = {
  projectId: string;
  url: string;
  secretCipher: string;
  keyVer: number;
  previousSecretCipher: string | null;
  previousKeyVer: number | null;
  previousExpiresAt: Date | null;
  enabled: boolean;
};
type Audit = { action: string; projectId: string | null; at: Date; meta: unknown; outcome: string };
type World = {
  projects: Array<{ id: string; key: string; status: string }>;
  webhooks: Row[];
  audits: Audit[];
  events: string[];
};

function makeWorld(): World {
  return { projects: [{ id: 'p-alpha', key: 'alpha', status: 'active' }], webhooks: [], audits: [], events: [] };
}

function fakeDb(world: World): StudioDb {
  const tx = {
    lockProject: async (key: string) => {
      world.events.push('lockProject');
      const project = world.projects.find((p) => p.key === key);
      return project ? { project: { ...project }, channels: [] } : null;
    },
    lockProjectWebhook: async (projectId: string) => {
      world.events.push('lockProjectWebhook');
      const row = world.webhooks.find((w) => w.projectId === projectId);
      return row ? { ...row } : null;
    },
    projectWebhook: {
      create: async ({ data }: { data: Partial<Row> & Pick<Row, 'projectId' | 'url' | 'secretCipher' | 'keyVer'> }) => {
        world.webhooks.push({ previousSecretCipher: null, previousKeyVer: null, previousExpiresAt: null, enabled: true, ...data } as Row);
        return {};
      },
      updateMany: async ({ where, data }: { where: { projectId: string; secretCipher: string; keyVer: number }; data: Partial<Row> }) => {
        const hits = world.webhooks.filter(
          (w) => w.projectId === where.projectId && w.secretCipher === where.secretCipher && w.keyVer === where.keyVer,
        );
        for (const hit of hits) Object.assign(hit, data);
        return { count: hits.length };
      },
    },
    auditLog: {
      create: async ({ data }: { data: Audit }) => {
        world.audits.push({ ...data });
        return { id: `a-${world.audits.length}` };
      },
    },
    // The test-send limit's locking read (S6 P8 review P2). The fake serialises by the project lock above, as TiDB does.
    countRecentWebhookTestsForUpdate: async (projectId: string, since: Date) => {
      world.events.push('countRecentWebhookTests');
      const hits = world.audits.filter(
        (a) => a.projectId === projectId && a.action === 'delivery.webhook.test' && a.at.getTime() > since.getTime(),
      );
      return Math.min(hits.length, 1);
    },
  };
  const db = {
    project: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        const project = world.projects.find((p) => p.key === where.key);
        return project ? { id: project.id } : null;
      },
    },
    projectWebhook: {
      findUnique: async ({ where }: { where: { projectId: string } }) => {
        const row = world.webhooks.find((w) => w.projectId === where.projectId);
        return row ? { ...row } : null;
      },
    },
    $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => {
      const before = structuredClone({ webhooks: world.webhooks, audits: world.audits });
      try {
        return await fn(tx);
      } catch (error) {
        world.webhooks = before.webhooks;
        world.audits = before.audits;
        throw error;
      }
    },
  };
  return db as unknown as StudioDb;
}

type Sent = { url: string; body: string; signature: string };

function recordingSender(sent: Sent[], result: WebhookSendResult = { ok: true, status: 204 }) {
  return async (request: WebhookRequest): Promise<WebhookSendResult> => {
    sent.push({ url: request.url, body: request.body, signature: request.signature });
    return result;
  };
}

function ctx(world: World, at: number, env: WebhookKeyEnv, extra: Partial<WebhookCtx> = {}): WebhookCtx {
  return {
    db: fakeDb(world),
    actor: OWNER,
    requestId: 'req-s6p8',
    clientIp: null,
    now: () => new Date(at),
    env,
    ...extra,
  };
}

async function failureOf(work: Promise<unknown>): Promise<StudioHandlerError> {
  try {
    await work;
  } catch (error) {
    assert.ok(error instanceof StudioHandlerError, `expected a handler error, got ${String(error)}`);
    return error;
  }
  assert.fail('expected the call to fail');
}

test('a first save needs a url, creates the row and shows the secret once; the stored cipher opens to it', async () => {
  const world = makeWorld();
  const missing = await failureOf(putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { enabled: true }));
  assert.deepEqual([missing.code, missing.reason], ['VALIDATION_ERROR', 'invalid_body']);
  assert.equal(world.webhooks.length, 0);

  const created = await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE });
  assert.deepEqual(created.webhook, { url: URL_ONE, enabled: true, previousSecretActive: false, previousExpiresAt: null });
  assert.match(created.secret ?? '', /^cmsw_[0-9A-Za-z_-]{43}$/);
  const row = world.webhooks[0];
  assert.ok(row);
  assert.equal(row.keyVer, 1);
  assert.equal(decryptWebhookSecret(row.secretCipher, 'p-alpha', 1, ENV_ONE), created.secret);

  const read = await readWebhookConfig(ctx(world, T0 + 1000, ENV_ONE), 'alpha');
  assert.deepEqual(read.webhook, { url: URL_ONE, enabled: true, previousSecretActive: false, previousExpiresAt: null });
  assert.equal(JSON.stringify(read).includes(created.secret ?? ''), false, 'GET never returns the secret');
  assert.equal(JSON.stringify(read).includes(row.secretCipher), false, 'GET never returns the cipher');
});

test('an invalid URL is refused before any lock is taken', async () => {
  const world = makeWorld();
  for (const url of ['http://hooks.example.test/x', 'https://u:p@hooks.example.test/x', 'https://hooks.example.test:8443/x', 'https://hooks.example.test/x#f', `https://${'a'.repeat(600)}.test/`]) {
    const error = await failureOf(putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url }));
    assert.deepEqual([error.code, error.reason], ['VALIDATION_ERROR', 'invalid_body']);
  }
  assert.deepEqual(world.events, []);
});

test('the project lock is taken before the webhook row, in every writer (the Outbox order, S6 P7)', async () => {
  const world = makeWorld();
  await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE });
  world.events.length = 0;
  await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { rotateSecret: true });
  assert.deepEqual(world.events, ['lockProject', 'lockProjectWebhook']);
  world.events.length = 0;
  await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { enabled: false });
  assert.deepEqual(world.events, ['lockProject', 'lockProjectWebhook']);
});

test('a rotation moves the old secret to previous for 24 h: the old secret signs and verifies inside the window, the new one after it', async () => {
  const world = makeWorld();
  const first = await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE });
  const rotated = await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { rotateSecret: true });
  assert.ok(rotated.secret && rotated.secret !== first.secret);
  assert.equal(rotated.webhook.previousSecretActive, true);
  assert.equal(rotated.webhook.previousExpiresAt, new Date(T0 + WEBHOOK_PREVIOUS_WINDOW_MS).toISOString());
  const row = world.webhooks[0];
  assert.ok(row);
  assert.equal(row.previousKeyVer, 1);
  assert.equal(decryptWebhookSecret(row.previousSecretCipher ?? '', 'p-alpha', 1, ENV_ONE), first.secret);

  const sent: Sent[] = [];
  const inside = T0 + HOUR;
  assert.deepEqual(await testWebhook(ctx(world, inside, ENV_ONE, { send: recordingSender(sent) }), 'alpha'), { ok: true });
  const after = T0 + WEBHOOK_PREVIOUS_WINDOW_MS + 1000;
  assert.deepEqual(await testWebhook(ctx(world, after, ENV_ONE, { send: recordingSender(sent) }), 'alpha'), { ok: true });
  assert.equal(sent.length, 2);

  const [early, late] = sent;
  assert.ok(early && late);
  const earlyReq = { headers: new Headers({ 'X-CMS-Signature': early.signature }), rawBody: early.body };
  assert.equal(verifyWebhook(earlyReq, first.secret ?? '', Math.floor(inside / 1000)), true, 'the old secret verifies inside the window');
  assert.equal(verifyWebhook(earlyReq, rotated.secret ?? '', Math.floor(inside / 1000)), false, 'the new secret does not sign inside the window');
  const lateReq = { headers: new Headers({ 'X-CMS-Signature': late.signature }), rawBody: late.body };
  assert.equal(verifyWebhook(lateReq, rotated.secret ?? '', Math.floor(after / 1000)), true, 'the new secret signs after the window');
  assert.equal(verifyWebhook(lateReq, first.secret ?? '', Math.floor(after / 1000)), false);
});

test('a second rotation inside the window answers 409 and changes nothing; dropPrevious rotates and clears the previous secret at once', async () => {
  const world = makeWorld();
  await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE });
  await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { rotateSecret: true });
  const before = structuredClone(world.webhooks);
  const audits = world.audits.length;

  const refused = await failureOf(putWebhookConfig(ctx(world, T0 + HOUR, ENV_ONE), 'alpha', { rotateSecret: true }));
  assert.deepEqual([refused.code, refused.reason], ['CONFLICT', 'rotation_pending']);
  assert.deepEqual(world.webhooks, before);
  assert.equal(world.audits.length, audits, 'a refused rotation writes no audit row');

  const dropped = await putWebhookConfig(ctx(world, T0 + HOUR, ENV_ONE), 'alpha', { rotateSecret: true, dropPrevious: true });
  assert.match(dropped.secret ?? '', /^cmsw_/);
  assert.deepEqual(dropped.webhook, { url: URL_ONE, enabled: true, previousSecretActive: false, previousExpiresAt: null });
  const row = world.webhooks[0];
  assert.equal(row?.previousSecretCipher, null);
  assert.equal(row?.previousKeyVer, null);
  assert.equal(row?.previousExpiresAt, null);
});

test('dropPrevious without rotateSecret, and a body with no change, are handled without a write', async () => {
  const world = makeWorld();
  await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE });
  const error = await failureOf(putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { dropPrevious: true }));
  assert.deepEqual([error.code, error.reason], ['VALIDATION_ERROR', 'invalid_body']);
  const audits = world.audits.length;
  const same = await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE, enabled: true });
  assert.equal(same.secret, undefined);
  assert.equal(world.audits.length, audits, 'an unchanged save audits nothing');
});

test('a URL or enabled change needs no key; a rotation or a first save without a key answers 503 with a fixed code and writes nothing', async () => {
  const world = makeWorld();
  await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE });
  const before = structuredClone(world.webhooks);

  const noKey = await failureOf(putWebhookConfig(ctx(world, T0, {}), 'alpha', { rotateSecret: true }));
  assert.equal(noKey.code, 'UNAVAILABLE');
  assert.equal(noKey.reason, null);
  assert.deepEqual(world.webhooks, before);
  const response = mapThrownHandlerError(noKey);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: { code: 'UNAVAILABLE' } });

  const badKey = await failureOf(putWebhookConfig(ctx(world, T0, { WEBHOOK_KEY_CURRENT: '1', WEBHOOK_KEY_1: 'not-hex' }), 'alpha', { rotateSecret: true }));
  assert.equal(badKey.code, 'UNAVAILABLE');

  const changed = await putWebhookConfig(ctx(world, T0, {}), 'alpha', { url: URL_TWO, enabled: false });
  assert.deepEqual(changed.webhook, { url: URL_TWO, enabled: false, previousSecretActive: false, previousExpiresAt: null });
  assert.equal(world.webhooks[0]?.url, URL_TWO);

  const empty = makeWorld();
  const create = await failureOf(putWebhookConfig(ctx(empty, T0, {}), 'alpha', { url: URL_ONE }));
  assert.equal(create.code, 'UNAVAILABLE');
  assert.equal(empty.webhooks.length, 0, 'a create without a key leaves no row');
});

test('the previous cipher is decrypted only while its window is open', async () => {
  const world = makeWorld();
  await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE });
  await putWebhookConfig(ctx(world, T0, ENV_BOTH), 'alpha', { rotateSecret: true });
  const row = world.webhooks[0];
  assert.equal(row?.keyVer, 2);
  assert.equal(row?.previousKeyVer, 1);

  // Key 1 is gone from the environment. Inside the window the previous secret must be opened, so the send fails
  // with a fixed 503. After the window only the current key is needed, so the same environment sends.
  const sent: Sent[] = [];
  const inside = await failureOf(testWebhook(ctx(world, T0 + HOUR, ENV_TWO_ONLY, { send: recordingSender(sent) }), 'alpha'));
  assert.equal(inside.code, 'UNAVAILABLE');
  assert.equal(sent.length, 0);
  assert.deepEqual(
    await testWebhook(ctx(world, T0 + WEBHOOK_PREVIOUS_WINDOW_MS + 1000, ENV_TWO_ONLY, { send: recordingSender(sent) }), 'alpha'),
    { ok: true },
  );
  assert.equal(sent.length, 1);
});

test('test send: a signed ping, a fixed result code only, and one per project per 10 s', async () => {
  const world = makeWorld();
  await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE });
  const sent: Sent[] = [];
  const failing = recordingSender(sent, { ok: false, code: 'tls' });
  const result = await testWebhook(ctx(world, T0 + 1000, ENV_ONE, { send: failing }), 'alpha');
  assert.deepEqual(result, { ok: false, code: 'tls' });
  assert.deepEqual(Object.keys(result).sort(), ['code', 'ok']);
  assert.equal(JSON.stringify(result).includes(URL_ONE), false);

  const [ping] = sent;
  assert.ok(ping);
  assert.equal(ping.url, URL_ONE);
  assert.deepEqual(JSON.parse(ping.body), { event: 'ping', project: 'alpha', channel: null, releaseSeq: null, channelRevision: null });
  assert.match(ping.signature, /^t=\d+,v1=[0-9a-f]{64}$/);

  const limited = await failureOf(testWebhook(ctx(world, T0 + 1000 + WEBHOOK_TEST_INTERVAL_MS - 1, ENV_ONE, { send: recordingSender(sent) }), 'alpha'));
  assert.deepEqual([limited.code, limited.reason], ['RATE_LIMITED', null]);
  assert.equal(sent.length, 1, 'a limited test sends nothing');

  const allowed = await testWebhook(ctx(world, T0 + 1000 + WEBHOOK_TEST_INTERVAL_MS + 1, ENV_ONE, { send: recordingSender(sent) }), 'alpha');
  assert.deepEqual(allowed, { ok: true });
  assert.equal(sent.length, 2);
  assert.equal(mapThrownHandlerError(limited).status, 429);
});

test('test send with no webhook is NOT_FOUND and sends nothing', async () => {
  const world = makeWorld();
  const sent: Sent[] = [];
  const error = await failureOf(testWebhook(ctx(world, T0, ENV_ONE, { send: recordingSender(sent) }), 'alpha'));
  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(sent.length, 0);
});

test('audit rows hold operation and projectId only: no URL, secret, cipher or signature', async () => {
  const world = makeWorld();
  const sent: Sent[] = [];
  const created = await putWebhookConfig(ctx(world, T0, ENV_ONE), 'alpha', { url: URL_ONE });
  await putWebhookConfig(ctx(world, T0 + 1, ENV_ONE), 'alpha', { url: URL_TWO });
  await putWebhookConfig(ctx(world, T0 + 2, ENV_ONE), 'alpha', { rotateSecret: true });
  await testWebhook(ctx(world, T0 + 60_000, ENV_ONE, { send: recordingSender(sent) }), 'alpha');
  assert.deepEqual(
    world.audits.map((a) => [a.action, (a.meta as { operation: string }).operation]),
    [
      ['delivery.webhook.update', 'create'],
      ['delivery.webhook.update', 'update'],
      ['delivery.webhook.rotate', 'rotate'],
      ['delivery.webhook.test', 'test'],
    ],
  );
  const dump = JSON.stringify(world.audits);
  for (const forbidden of [URL_ONE, URL_TWO, created.secret ?? '', 'cmsw_', 'cmsd_', sent[0]?.signature ?? '']) {
    assert.equal(forbidden.length > 0 && dump.includes(forbidden), false);
  }
  for (const audit of world.audits) {
    assert.deepEqual(Object.keys(audit.meta as object).sort(), ['operation', 'projectId']);
    assert.doesNotThrow(() => validateAuditMeta(audit.action, audit.meta));
  }
  assert.throws(() => validateAuditMeta('delivery.webhook.test', { operation: 'test', projectId: 'p-alpha', url: URL_ONE }));
});
