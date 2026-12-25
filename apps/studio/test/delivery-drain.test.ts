import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { test } from 'node:test';

import type { OutboxFinish, OutboxRow, OutboxSendDecision, OutboxSendTarget } from '../src/server/db/outbox-claim.ts';
import type { OutboxDrainDb } from '../src/server/db/studio-db-types.ts';
import { afterResponse } from '../src/server/delivery/after-response.ts';
import {
  createDrainThrottle,
  type OutboxDrainDeps,
  runOutboxDrain,
  scheduleOutboxDrain,
} from '../src/server/delivery/drain.ts';
import { OUTBOX_DRAIN_INTERVAL_MS } from '../src/server/delivery/outbox-policy.ts';
import { encryptWebhookSecret, generateWebhookSecret, type WebhookKeyEnv } from '../src/server/delivery/webhook-secret.ts';
import type { WebhookRequest, WebhookSendResult } from '../src/server/delivery/webhook-send.ts';
import type { StructuredLogInput } from '../src/server/structured-log.ts';

// S6 P9 (design section 6): the drain's decisions with a fake Outbox handle, a fake sender and real encryption and
// signing. The drain itself is the unit: it never sees a clock but the signature's timestamp (injected), and every
// row state change is an expectation on the recorded finish. The database rules (locks, counted statements, the
// window) are real-TiDB rows (delivery-tidb-integration.test.ts) and fake-client SQL rows (delivery-outbox-sql.test.ts).

const PROJECT_ID = 'p-drain-unit';
const PROJECT_KEY = 'drain-unit';
const TARGET_URL = 'https://hooks.example.test/drain-unit';
const NOW_MS = 1_800_000_000_000;
const ENV: WebhookKeyEnv = { WEBHOOK_KEY_CURRENT: '1', WEBHOOK_KEY_1: randomBytes(32).toString('hex') };
const FIXED_CODES = new Set(['http_500', 'http_404', 'timeout', 'internal', 'secret_unavailable', 'key_unavailable', 'read_failed']);

function row(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    id: 'ob-1',
    projectId: PROJECT_ID,
    channelName: 'production',
    releaseId: 'rel-1',
    channelRevision: 3,
    event: 'channel.moved',
    attempts: 0,
    ...overrides,
  };
}

/** A send decision that carries `secret` sealed for the project, as the locked read would return it. */
function sendTarget(secret: string, overrides: Partial<OutboxSendTarget> = {}): OutboxSendTarget {
  const sealed = encryptWebhookSecret(secret, PROJECT_ID, ENV);
  return {
    kind: 'send',
    projectId: PROJECT_ID,
    projectKey: PROJECT_KEY,
    channelName: 'production',
    event: 'channel.moved',
    releaseSeq: 7,
    channelRevision: 3,
    url: TARGET_URL,
    cipher: sealed.cipher,
    keyVer: sealed.keyVer,
    ...overrides,
  };
}

type Finished = { id: string; token: string; finish: OutboxFinish };

function fakeDrainDb(options: {
  rows: OutboxRow[];
  decide: (row: OutboxRow) => OutboxSendDecision | Promise<OutboxSendDecision>;
  claimAttempts?: (row: OutboxRow) => number | null;
  readError?: boolean;
  finishError?: boolean;
}) {
  const finished: Finished[] = [];
  const calls: string[] = [];
  let limit = -1;
  const find = (id: string): OutboxRow => {
    const found = options.rows.find((candidate) => candidate.id === id);
    if (found === undefined) throw new Error('unknown row in fake');
    return found;
  };
  const drainDb: OutboxDrainDb = {
    async findCandidates(requested) {
      limit = requested;
      return options.rows;
    },
    async failExhaustedLeases() {
      calls.push('failExhaustedLeases');
      return 0;
    },
    async claim(id) {
      calls.push(`claim:${id}`);
      const current = find(id);
      return options.claimAttempts ? options.claimAttempts(current) : current.attempts + 1;
    },
    async readSendTarget(current) {
      calls.push(`read:${current.id}`);
      if (options.readError) throw new Error('database unavailable');
      return options.decide(current);
    },
    async finish(id, token, finish) {
      calls.push(`finish:${id}`);
      if (options.finishError) throw new Error('write failed');
      finished.push({ id, token, finish });
      return true;
    },
  };
  return { drainDb, finished, calls, limit: () => limit };
}

function fakeSend(result: WebhookSendResult | 'throw') {
  const requests: WebhookRequest[] = [];
  const send = async (request: WebhookRequest): Promise<WebhookSendResult> => {
    requests.push(request);
    if (result === 'throw') throw new Error('transport failed');
    return result;
  };
  return { send, requests };
}

function deps(
  drainDb: OutboxDrainDb,
  send: (request: WebhookRequest) => Promise<WebhookSendResult>,
  logs: StructuredLogInput[] = [],
  env: WebhookKeyEnv = ENV,
): OutboxDrainDeps {
  return {
    drainDb,
    env,
    send,
    now: () => new Date(NOW_MS),
    newClaimToken: () => 'claim-token-1',
    log: (input) => logs.push(input),
  };
}

/** The HMAC the receiver checks: `t=<sec>,v1=<hex>` over `t + "." + body` with the given secret. */
function expectedV1(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex');
}

test('S6 P9 drain: a due row is claimed, sent once with the signer header only, and finished as sent', async () => {
  const secret = generateWebhookSecret();
  const fake = fakeDrainDb({ rows: [row()], decide: () => sendTarget(secret) });
  const transport = fakeSend({ ok: true, status: 200 });

  const report = await runOutboxDrain(deps(fake.drainDb, transport.send));

  assert.equal(fake.limit(), 5, 'the drain asks for at most five candidates');
  assert.deepEqual(report, { candidates: 1, claimed: 1, sent: 1, retried: 0, failed: 0, stale: 0, deferred: 0 });
  assert.deepEqual(fake.finished, [{ id: 'ob-1', token: 'claim-token-1', finish: { kind: 'sent' } }]);
  assert.equal(transport.requests.length, 1, 'exactly one request is sent');

  const request = transport.requests[0];
  assert.ok(request, 'the request was captured');
  assert.deepEqual(Object.keys(request).sort(), ['body', 'signature', 'url'], 'the sender gets the signer header only');
  assert.equal(request.url, TARGET_URL);

  const body = JSON.parse(request.body) as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(body).sort(),
    ['channel', 'channelRevision', 'event', 'project', 'releaseSeq'],
    'the body carries the pointer only, never release data',
  );
  assert.deepEqual(body, { event: 'channel.moved', project: PROJECT_KEY, channel: 'production', releaseSeq: 7, channelRevision: 3 });

  const match = /^t=([0-9]{1,12}),v1=([0-9a-f]{64})$/.exec(request.signature);
  assert.ok(match, 'the header has one timestamp and one v1');
  const timestamp = Number(match[1]);
  assert.equal(timestamp, Math.floor(NOW_MS / 1000), 'the signature time is the injected clock');
  assert.equal(match[2], expectedV1(secret, timestamp, request.body), 'the v1 verifies with the current secret');
});

test('S6 P9 drain: the signature uses the secret the locked decision chose (previous inside its window)', async () => {
  const current = generateWebhookSecret();
  const previous = generateWebhookSecret();
  // The decision sealed the previous secret: the window was open when the database chose it.
  const sealedPrevious = encryptWebhookSecret(previous, PROJECT_ID, ENV);
  const fake = fakeDrainDb({
    rows: [row()],
    decide: () => sendTarget(previous, { cipher: sealedPrevious.cipher, keyVer: sealedPrevious.keyVer }),
  });
  const transport = fakeSend({ ok: true, status: 204 });

  await runOutboxDrain(deps(fake.drainDb, transport.send));

  const request = transport.requests[0];
  assert.ok(request);
  const match = /^t=([0-9]{1,12}),v1=([0-9a-f]{64})$/.exec(request.signature);
  assert.ok(match);
  assert.equal(match[2], expectedV1(previous, Number(match[1]), request.body), 'signed with the previous secret');
  assert.notEqual(match[2], expectedV1(current, Number(match[1]), request.body), 'not with the current secret');
});

test('S6 P9 drain: a stale decision finishes the row as stale and sends nothing', async () => {
  const fake = fakeDrainDb({ rows: [row()], decide: () => ({ kind: 'stale' }) });
  const transport = fakeSend({ ok: true, status: 200 });

  const report = await runOutboxDrain(deps(fake.drainDb, transport.send));

  assert.equal(report.stale, 1);
  assert.equal(report.sent, 0);
  assert.equal(transport.requests.length, 0, 'a stale row never reaches the sender');
  assert.deepEqual(fake.finished, [{ id: 'ob-1', token: 'claim-token-1', finish: { kind: 'stale' } }]);
});

test('S6 P9 drain: a row whose claim is lost is not read, not sent and not finished', async () => {
  const fake = fakeDrainDb({ rows: [row()], decide: () => ({ kind: 'stale' }), claimAttempts: () => null });
  const transport = fakeSend({ ok: true, status: 200 });

  const report = await runOutboxDrain(deps(fake.drainDb, transport.send));

  assert.deepEqual(report, { candidates: 1, claimed: 0, sent: 0, retried: 0, failed: 0, stale: 0, deferred: 0 });
  assert.deepEqual(fake.calls, ['failExhaustedLeases', 'claim:ob-1'], 'nothing reads, sends or finishes a lost claim');
  assert.equal(transport.requests.length, 0);
});

test('S6 P9 drain: a missing key gives the attempt back (release) and sends nothing', async () => {
  const secret = generateWebhookSecret();
  const sealed = encryptWebhookSecret(secret, PROJECT_ID, ENV);
  const fake = fakeDrainDb({
    rows: [row({ attempts: 2 })],
    decide: () => sendTarget(secret, { cipher: sealed.cipher, keyVer: 9 }),
  });
  const transport = fakeSend({ ok: true, status: 200 });
  const logs: StructuredLogInput[] = [];

  const report = await runOutboxDrain(deps(fake.drainDb, transport.send, logs));

  assert.equal(report.deferred, 1);
  assert.equal(transport.requests.length, 0, 'no key, no send');
  assert.deepEqual(fake.finished, [
    { id: 'ob-1', token: 'claim-token-1', finish: { kind: 'release', delaySeconds: 300, code: 'key_unavailable' } },
  ]);
  assert.deepEqual(logs, [], 'a missing key is not logged by the drain');
});

test('S6 P9 drain: a secret that cannot be opened counts as a failed attempt with a fixed code', async () => {
  const secret = generateWebhookSecret();
  // Sealed for another project: the authenticated data does not match this row's project.
  const sealed = encryptWebhookSecret(secret, 'p-other-project', ENV);
  const fake = fakeDrainDb({ rows: [row()], decide: () => sendTarget(secret, { cipher: sealed.cipher, keyVer: sealed.keyVer }) });
  const transport = fakeSend({ ok: true, status: 200 });

  const report = await runOutboxDrain(deps(fake.drainDb, transport.send));

  assert.equal(report.retried, 1);
  assert.equal(transport.requests.length, 0);
  assert.deepEqual(fake.finished[0]?.finish, { kind: 'retry', delaySeconds: 60, code: 'secret_unavailable' });
});

test('S6 P9 drain: retry delays follow the table; the eighth failed attempt makes the row failed', async () => {
  const secret = generateWebhookSecret();
  const expected: Array<[number, OutboxFinish]> = [
    [1, { kind: 'retry', delaySeconds: 60, code: 'http_500' }],
    [2, { kind: 'retry', delaySeconds: 300, code: 'http_500' }],
    [3, { kind: 'retry', delaySeconds: 1800, code: 'http_500' }],
    [4, { kind: 'retry', delaySeconds: 7200, code: 'http_500' }],
    [5, { kind: 'retry', delaySeconds: 43200, code: 'http_500' }],
    [6, { kind: 'retry', delaySeconds: 43200, code: 'http_500' }],
    [7, { kind: 'retry', delaySeconds: 43200, code: 'http_500' }],
    [8, { kind: 'failed', code: 'http_500' }],
  ];
  for (const [attempts, finish] of expected) {
    // The claim made `attempts` attempts, so the row being sent is at attempts - 1 before the claim.
    const fake = fakeDrainDb({ rows: [row({ attempts: attempts - 1 })], decide: () => sendTarget(secret) });
    const transport = fakeSend({ ok: false, code: 'http_500' });
    await runOutboxDrain(deps(fake.drainDb, transport.send));
    assert.deepEqual(fake.finished[0]?.finish, finish, `attempt ${attempts}`);
  }
});

test('S6 P9 drain: failure codes are the sender codes; a thrown send is internal and retried', async () => {
  const secret = generateWebhookSecret();
  const timeout = fakeDrainDb({ rows: [row()], decide: () => sendTarget(secret) });
  await runOutboxDrain(deps(timeout.drainDb, fakeSend({ ok: false, code: 'timeout' }).send));
  assert.deepEqual(timeout.finished[0]?.finish, { kind: 'retry', delaySeconds: 60, code: 'timeout' });

  const thrown = fakeDrainDb({ rows: [row()], decide: () => sendTarget(secret) });
  const report = await runOutboxDrain(deps(thrown.drainDb, fakeSend('throw').send));
  assert.equal(report.retried, 1);
  assert.deepEqual(thrown.finished[0]?.finish, { kind: 'retry', delaySeconds: 60, code: 'internal' });
});

test('S6 P9 drain: a failed decision read gives the attempt back and sends nothing', async () => {
  const fake = fakeDrainDb({ rows: [row({ attempts: 1 })], decide: () => ({ kind: 'stale' }), readError: true });
  const transport = fakeSend({ ok: true, status: 200 });

  const report = await runOutboxDrain(deps(fake.drainDb, transport.send));

  assert.equal(report.deferred, 1);
  assert.equal(transport.requests.length, 0);
  assert.deepEqual(fake.finished[0]?.finish, { kind: 'release', delaySeconds: 300, code: 'read_failed' });
});

test('S6 P9 drain: rows that cannot be tried wait, so a healthy row behind them is still sent', async () => {
  // A table stand-in applies the finishes. Five older rows have a key this drainer cannot open; the newest row is
  // healthy. Pass one takes the five and releases them; a release moves nextAttemptAt forward, so pass two must reach
  // the healthy row. Without the wait pass two would claim the same five again and send nothing.
  const clock = { ms: NOW_MS };
  const sealedWithMissingKey = (secret: string) => {
    const sealed = encryptWebhookSecret(secret, PROJECT_ID, ENV);
    return { cipher: sealed.cipher, keyVer: 9 };
  };
  const secret = generateWebhookSecret();
  type Stored = OutboxRow & { status: string; dueAt: number };
  const stored: Stored[] = Array.from({ length: 6 }, (_, index) => ({
    ...row({ id: `ob-starve-${index}`, channelRevision: 3 }),
    status: 'pending',
    dueAt: NOW_MS - (6 - index) * 1000,
  }));
  const healthyId = 'ob-starve-5';
  const find = (id: string): Stored => {
    const found = stored.find((candidate) => candidate.id === id);
    if (found === undefined) throw new Error('unknown row in fake');
    return found;
  };
  const drainDb: OutboxDrainDb = {
    async findCandidates(limit) {
      return stored
        .filter((candidate) => candidate.status === 'pending' && candidate.dueAt <= clock.ms)
        .sort((a, b) => a.dueAt - b.dueAt)
        .slice(0, limit);
    },
    async failExhaustedLeases() {
      return 0;
    },
    async claim(id) {
      const current = find(id);
      if (current.status !== 'pending' || current.dueAt > clock.ms) return null;
      current.status = 'sending';
      current.attempts += 1;
      return current.attempts;
    },
    async readSendTarget(current) {
      if (current.id === healthyId) return sendTarget(secret);
      return sendTarget(secret, sealedWithMissingKey(secret));
    },
    async finish(id, _token, finish) {
      const current = find(id);
      if (current.status !== 'sending') return false;
      if (finish.kind === 'sent') current.status = 'sent';
      if (finish.kind === 'stale') current.status = 'stale';
      if (finish.kind === 'failed') current.status = 'failed';
      if (finish.kind === 'retry') {
        current.status = 'pending';
        current.dueAt = clock.ms + finish.delaySeconds * 1000;
      }
      if (finish.kind === 'release') {
        current.status = 'pending';
        current.attempts -= 1;
        current.dueAt = clock.ms + finish.delaySeconds * 1000;
      }
      return true;
    },
  };
  const transport = fakeSend({ ok: true, status: 200 });

  const first = await runOutboxDrain(deps(drainDb, transport.send));
  assert.equal(first.deferred, 5, 'the five older rows are released');
  assert.equal(first.sent, 0);

  const second = await runOutboxDrain(deps(drainDb, transport.send));
  assert.equal(second.candidates, 1, 'the released rows are not due again yet');
  assert.equal(second.sent, 1, 'the healthy row behind them is sent');
  assert.deepEqual(
    transport.requests.map((request) => (JSON.parse(request.body) as { channelRevision: number }).channelRevision),
    [3],
    'one send, for the healthy row',
  );
  assert.equal(find(healthyId).status, 'sent');
  assert.equal(find('ob-starve-0').attempts, 0, 'a released row gives its attempt back');
});

test('S6 P9 drain: a failing finish is logged as a code and the run still completes', async () => {
  const secret = generateWebhookSecret();
  const fake = fakeDrainDb({ rows: [row()], decide: () => sendTarget(secret), finishError: true });
  const transport = fakeSend({ ok: true, status: 200 });
  const logs: StructuredLogInput[] = [];

  const report = await runOutboxDrain(deps(fake.drainDb, transport.send, logs));

  assert.equal(report.claimed, 1, 'the row was claimed and sent');
  assert.deepEqual(logs, [{ level: 'warn', event: 'outbox.finish', code: 'write_failed' }]);
});

test('S6 P9 drain: no URL, secret, signature or response reaches a finish or a log line', async () => {
  const secret = generateWebhookSecret();
  const fake = fakeDrainDb({
    rows: [row({ id: 'ob-a' }), row({ id: 'ob-b', channelRevision: 4 }), row({ id: 'ob-c' })],
    decide: (current) => (current.id === 'ob-c' ? { kind: 'stale' } : sendTarget(secret)),
  });
  const logs: StructuredLogInput[] = [];
  const transport = fakeSend({ ok: false, code: 'http_500' });

  await runOutboxDrain(deps(fake.drainDb, transport.send, logs));

  const recorded = JSON.stringify({ finished: fake.finished, logs });
  assert.equal(recorded.includes(TARGET_URL), false, 'the URL is never stored or logged');
  assert.equal(recorded.includes(secret), false, 'the secret is never stored or logged');
  for (const entry of fake.finished) {
    const finish = entry.finish;
    if (finish.kind === 'retry' || finish.kind === 'failed' || finish.kind === 'release') {
      assert.ok(FIXED_CODES.has(finish.code) || finish.code === 'key_unavailable', `fixed code: ${finish.code}`);
    }
  }
});

test('S6 P9 drain: scheduleOutboxDrain schedules one task, and a refusing scheduler (no request scope) does not reject', async () => {
  const unrun: Array<() => Promise<void>> = [];
  await scheduleOutboxDrain({} as never, (task) => {
    unrun.push(task);
  });
  assert.equal(unrun.length, 1, 'one drain is scheduled');

  await assert.doesNotReject(() =>
    scheduleOutboxDrain({} as never, () => {
      throw new Error('after() called outside a request scope');
    }),
  );
});

test('S6 P9 after: outside a Next request the scheduler resolves and the task is not run', async () => {
  let ran = false;
  await assert.doesNotReject(() =>
    afterResponse(async () => {
      ran = true;
    }),
  );
  assert.equal(ran, false, 'no request scope, no drain');
});

test('S6 P9 drain: the read gate lets one drain through per interval, the first call passing', () => {
  assert.equal(OUTBOX_DRAIN_INTERVAL_MS, 60_000);
  const gate = createDrainThrottle(OUTBOX_DRAIN_INTERVAL_MS);
  assert.equal(gate.take(0), true, 'the first call passes');
  assert.equal(gate.take(1_000), false);
  assert.equal(gate.take(59_999), false, 'inside the interval');
  assert.equal(gate.take(60_000), true, 'at the interval it passes again');
  assert.equal(gate.take(60_001), false);
  assert.equal(gate.take(10), true, 'a clock that moved back does not block for ever');
});
