import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { createServer, type Server, type Socket } from 'node:net';
import { test } from 'node:test';

import { sendWebhook, type WebhookTransport } from '../src/server/delivery/webhook-send.ts';
import { createWebhookBlockPolicy, WEBHOOK_BLOCK_POLICY } from '../src/server/delivery/webhook-target.ts';

// Loopback only: a plain TCP listener on 127.0.0.1 (no certificate, no real DNS). Fake resolvers stand in
// for DNS, and fake transports stand in for the connection where a real one is not needed.

// Dotted text from octets, as in the target tests (see the octet note in webhook-target.ts).
const quad = (a: number, b: number, c: number, d: number) => [a, b, c, d].join('.');

const LOOPBACK_ALLOWED = createWebhookBlockPolicy([[[10, 0, 0, 0], 8]], []);
const BODY = '{"event":"release.published","project":"alpha","channel":"production","releaseSeq":3,"channelRevision":4}';
// Shaped like the signer's output (`t=<sec>,v1=<64 hex>`), computed at run time; it is not a real signature.
const SIGNATURE = `t=1,v1=${createHash('sha256').update('signature-shape-only').digest('hex')}`;
const SIGNED = { body: BODY, signature: SIGNATURE };

class FakeRequest extends EventEmitter {
  ended: string | null = null;
  destroyed = false;
  end(body: string) {
    this.ended = body;
  }
  destroy() {
    this.destroyed = true;
  }
}

function fakeResponse(status: number): IncomingMessage {
  return Object.assign(new EventEmitter(), { statusCode: status, destroy: () => undefined }) as unknown as IncomingMessage;
}

type Recorded = { hostname: string; options: RequestOptions };

function fakeTransport(status: number, calls: string[], seen: Recorded[] = []): WebhookTransport {
  return (url, options, callback) => {
    calls.push(url.hostname);
    seen.push({ hostname: url.hostname, options });
    const req = new FakeRequest();
    queueMicrotask(() => callback(fakeResponse(status)));
    return req as unknown as ClientRequest;
  };
}

// Asks for the address the way Node does, through the `lookup` the sender passed. A connection is recorded
// only when the lookup hands back an address, so a refused lookup leaves `calls` empty.
function lookingTransport(calls: string[]): WebhookTransport {
  return (url, options, callback) => {
    const req = new FakeRequest();
    const lookup = options.lookup as unknown as Lookup;
    lookup(url.hostname, { all: true }, (err) => {
      if (err) {
        req.emit('error', err);
        return;
      }
      calls.push(url.hostname);
      callback(fakeResponse(200));
    });
    return req as unknown as ClientRequest;
  };
}

type Lookup = (
  hostname: string,
  options: { all: true },
  callback: (err: NodeJS.ErrnoException | null, list?: unknown) => void,
) => void;

test('invalid URLs never reach the resolver or the transport', async () => {
  const calls: string[] = [];
  let resolved = 0;
  const resolve = async () => {
    resolved += 1;
    return [{ address: '1.1.1.1', family: 4 as const }];
  };
  const transport = fakeTransport(200, calls);
  for (const url of [
    'http://webhook.test/hook',
    'https://webhook.test:8443/hook',
    'https://user:pw@webhook.test/hook',
    'https://webhook.test/hook#x',
    '',
  ]) {
    const result = await sendWebhook({ url, ...SIGNED }, { resolve, transport });
    assert.deepEqual(result, { ok: false, code: 'invalid_url' });
  }
  assert.equal(resolved, 0);
  assert.deepEqual(calls, []);
});

test('IP literals in blocked ranges are refused with no lookup and no connection', async () => {
  const literals = [
    'https://127.0.0.1/hook',
    'https://[::1]/hook',
    'https://[::ffff:10.0.0.1]/hook',
    'https://10.0.0.1/hook',
    `https://${quad(169, 254, 169, 254)}/hook`,
    'https://192.168.1.10/hook',
    'https://[2001:db8::1]/hook',
  ];
  for (const url of literals) {
    const calls: string[] = [];
    let resolved = 0;
    const result = await sendWebhook(
      { url, ...SIGNED },
      {
        resolve: async () => {
          resolved += 1;
          return [];
        },
        transport: fakeTransport(200, calls),
      },
    );
    assert.deepEqual(result, { ok: false, code: 'blocked_address' }, url);
    assert.equal(resolved, 0, url);
    assert.deepEqual(calls, [], url);
  }
});

test('a public IPv4 literal is sent (fake transport, 200)', async () => {
  const calls: string[] = [];
  const result = await sendWebhook(
    { url: 'https://1.1.1.1/hook', ...SIGNED },
    { transport: fakeTransport(200, calls) },
  );
  assert.deepEqual(result, { ok: true, status: 200 });
  assert.deepEqual(calls, ['1.1.1.1']);
});

test('a name that resolves to any blocked address is refused before connecting', async () => {
  const calls: string[] = [];
  const result = await sendWebhook(
    { url: 'https://webhook.test/hook', ...SIGNED },
    {
      resolve: async () => [
        { address: '1.1.1.1', family: 4 },
        { address: '10.0.0.1', family: 4 },
      ],
      transport: lookingTransport(calls),
    },
  );
  assert.deepEqual(result, { ok: false, code: 'blocked_address' });
  assert.deepEqual(calls, []);
});

test('a name that rebinds from public to private is refused at the lookup, not at connect', async () => {
  // The transport asks for the address the way Node does. The check runs on the answer it gets.
  const answers: Array<string | null> = [];
  const transport: WebhookTransport = (url, options, callback) => {
    const req = new FakeRequest();
    const lookup = options.lookup as unknown as Lookup;
    lookup(url.hostname, { all: true }, (err, list) => {
      if (err) {
        answers.push(err.code ?? null);
        req.emit('error', err);
        return;
      }
      answers.push(JSON.stringify(list));
      callback(fakeResponse(200));
    });
    return req as unknown as ClientRequest;
  };
  let calls = 0;
  const resolve = async () => {
    calls += 1;
    return calls === 1
      ? [{ address: '1.1.1.1', family: 4 as const }]
      : [{ address: '10.0.0.1', family: 4 as const }];
  };
  const result = await sendWebhook({ url: 'https://webhook.test/hook', ...SIGNED }, { resolve, transport });
  assert.equal(calls, 1, 'one resolution per connection');
  assert.deepEqual(result, { ok: true, status: 200 });
  assert.equal(answers.length, 1);

  const blockedAnswers: string[] = [];
  const blockedTransport: WebhookTransport = (url, options) => {
    const req = new FakeRequest();
    const lookup = options.lookup as unknown as Lookup;
    lookup(url.hostname, { all: true }, (err) => {
      blockedAnswers.push(err?.code ?? 'none');
      req.emit('error', err ?? new Error('unexpected'));
    });
    return req as unknown as ClientRequest;
  };
  const blocked = await sendWebhook(
    { url: 'https://webhook.test/hook', ...SIGNED },
    { resolve: async () => [{ address: '10.0.0.1', family: 4 }], transport: blockedTransport },
  );
  assert.deepEqual(blocked, { ok: false, code: 'blocked_address' });
  assert.deepEqual(blockedAnswers, ['blocked_address']);
});

test('a resolver failure is reported as dns', async () => {
  const calls: string[] = [];
  const result = await sendWebhook(
    { url: 'https://webhook.test/hook', ...SIGNED },
    {
      resolve: async () => {
        throw new Error('lookup failed for webhook.test');
      },
      transport: lookingTransport(calls),
    },
  );
  assert.deepEqual(result, { ok: false, code: 'dns' });
  assert.deepEqual(calls, []);
});

test('a DNS answer that never arrives hits the overall deadline and destroys the request', async () => {
  // S6 P8 (R1.5 P4): the deadline covers the lookup as well as the socket. The lookup never calls back here.
  const requests: FakeRequest[] = [];
  const transport: WebhookTransport = (url, options) => {
    const req = new FakeRequest();
    requests.push(req);
    const lookup = options.lookup as unknown as Lookup;
    lookup(url.hostname, { all: true }, () => undefined);
    return req as unknown as ClientRequest;
  };
  const started = Date.now();
  const result = await sendWebhook(
    { url: 'https://webhook.test/hook', ...SIGNED },
    {
      resolve: () => new Promise<never>(() => undefined),
      transport,
      deadlineMs: 50,
    },
  );
  assert.deepEqual(result, { ok: false, code: 'timeout' });
  assert.ok(Date.now() - started < 2000);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.destroyed, true);
});

test('redirects are not followed: a 302 is a failure and one request is made', async () => {
  const calls: string[] = [];
  const result = await sendWebhook(
    { url: 'https://1.1.1.1/hook', ...SIGNED },
    { transport: fakeTransport(302, calls) },
  );
  assert.deepEqual(result, { ok: false, code: 'http_302' });
  assert.equal(calls.length, 1);
});

test('2xx is sent; 3xx, 4xx and 5xx are failures', async () => {
  for (const [status, expected] of [
    [204, { ok: true, status: 204 }],
    [301, { ok: false, code: 'http_301' }],
    [404, { ok: false, code: 'http_404' }],
    [500, { ok: false, code: 'http_500' }],
  ] as const) {
    const result = await sendWebhook(
      { url: 'https://1.1.1.1/hook', ...SIGNED },
      { transport: fakeTransport(status, []) },
    );
    assert.deepEqual(result, expected);
  }
});

test('the POST carries exactly the JSON type, the length and the signer header', async () => {
  const seen: Recorded[] = [];
  await sendWebhook(
    { url: 'https://1.1.1.1/hook', ...SIGNED },
    { transport: fakeTransport(200, [], seen) },
  );
  assert.equal(seen.length, 1);
  const sent = (seen[0]?.options.headers ?? {}) as Record<string, unknown>;
  assert.deepEqual(Object.keys(sent).sort(), ['X-CMS-Signature', 'content-length', 'content-type']);
  assert.equal(sent['content-type'], 'application/json');
  assert.equal(sent['content-length'], String(Buffer.byteLength(BODY)));
  assert.equal(sent['X-CMS-Signature'], SIGNATURE);
});

test('a signature that is not the signer shape is refused before any work (no resolve, no connection)', async () => {
  const calls: string[] = [];
  let resolved = 0;
  const transport = fakeTransport(200, calls);
  const malformed = [
    'v1=' + 'a'.repeat(64),
    `t=1,v1=${'a'.repeat(63)}`,
    `t=1,v1=${'a'.repeat(64)},v1=${'a'.repeat(64)}`,
    `t=1,v1=${'A'.repeat(64)}`,
    `t=1,v1=${'a'.repeat(64)}\r\nHost: evil.test`,
    '',
  ];
  for (const signature of malformed) {
    await assert.rejects(
      sendWebhook(
        { url: 'https://webhook.test/hook', body: BODY, signature },
        {
          resolve: async () => {
            resolved += 1;
            return [{ address: '1.1.1.1', family: 4 }];
          },
          transport,
        },
      ),
      /signature header is malformed/,
    );
  }
  assert.equal(resolved, 0);
  assert.deepEqual(calls, []);
});

test('every request sets rejectUnauthorized true explicitly', async () => {
  const seen: Recorded[] = [];
  await sendWebhook({ url: 'https://1.1.1.1/hook', ...SIGNED }, { transport: fakeTransport(200, [], seen) });
  await sendWebhook(
    { url: 'https://webhook.test/hook', ...SIGNED },
    { resolve: async () => [{ address: '1.1.1.1', family: 4 }], transport: fakeTransport(200, [], seen) },
  );
  assert.equal(seen.length, 2);
  for (const entry of seen) {
    assert.equal(entry.options.rejectUnauthorized, true, entry.hostname);
  }
});

test('no result or error carries the URL, its query, a header value or a response body', async () => {
  const secret = 'sup3rs3cret';
  const results = [
    await sendWebhook({ url: `https://10.0.0.1/hook?token=${secret}`, ...SIGNED }, {}),
    await sendWebhook({ url: `https://webhook.test/hook?token=${secret}#${secret}`, ...SIGNED }, {}),
    await sendWebhook(
      { url: `https://1.1.1.1/hook?token=${secret}`, ...SIGNED },
      { transport: fakeTransport(500, []) },
    ),
    await sendWebhook(
      { url: `https://webhook.test/hook?token=${secret}`, ...SIGNED },
      { resolve: async () => [{ address: '10.0.0.1', family: 4 }], transport: fakeTransport(200, []) },
    ),
  ];
  for (const result of results) {
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(JSON.stringify(result).includes('webhook.test'), false);
    assert.equal(JSON.stringify(result).includes('10.0.0.1'), false);
  }
});

// Real node:https against a loopback plain TCP listener. The listener never speaks TLS: "close" and "junk"
// end the connection, so the client sees a reset or protocol error during the handshake, which is `tls`.
async function withLoopbackListener(
  mode: 'close' | 'junk' | 'silent',
  run: (port: number, hits: () => number) => Promise<void>,
): Promise<void> {
  let hits = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    hits += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    if (mode === 'close') socket.destroy();
    if (mode === 'junk') socket.end('HTTP/1.1 400 not tls\r\n\r\n');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  try {
    await run(port, () => hits);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((done) => server.close(() => done()));
  }
}

test('loopback, allowed list: the connection arrives and the result is tls (peer closes)', async () => {
  await withLoopbackListener('close', async (port, hits) => {
    const result = await sendWebhook(
      { url: `https://webhook.test:${port}/hook?token=sup3rs3cret`, ...SIGNED },
      {
        port,
        policy: LOOPBACK_ALLOWED,
        resolve: async () => [{ address: '127.0.0.1', family: 4 }],
        deadlineMs: 3000,
      },
    );
    assert.deepEqual(result, { ok: false, code: 'tls' });
    assert.equal(hits(), 1);
    assert.equal(JSON.stringify(result).includes('sup3rs3cret'), false);
  });
});

test('loopback, allowed list: junk instead of a handshake is also tls', async () => {
  await withLoopbackListener('junk', async (port, hits) => {
    const result = await sendWebhook(
      { url: `https://webhook.test:${port}/hook`, ...SIGNED },
      {
        port,
        policy: LOOPBACK_ALLOWED,
        resolve: async () => [{ address: '127.0.0.1', family: 4 }],
        deadlineMs: 3000,
      },
    );
    assert.deepEqual(result, { ok: false, code: 'tls' });
    assert.equal(hits(), 1);
  });
});

test('loopback, default list: a loopback answer is refused and no connection arrives', async () => {
  await withLoopbackListener('close', async (port, hits) => {
    const result = await sendWebhook(
      { url: `https://webhook.test:${port}/hook`, ...SIGNED },
      {
        port,
        policy: WEBHOOK_BLOCK_POLICY,
        resolve: async () => [{ address: '127.0.0.1', family: 4 }],
        deadlineMs: 3000,
      },
    );
    assert.deepEqual(result, { ok: false, code: 'blocked_address' });
    assert.equal(hits(), 0);
  });
});

test('loopback, mixed answer (one allowed, one blocked): refused and no connection arrives', async () => {
  await withLoopbackListener('close', async (port, hits) => {
    const result = await sendWebhook(
      { url: `https://webhook.test:${port}/hook`, ...SIGNED },
      {
        port,
        policy: LOOPBACK_ALLOWED,
        resolve: async () => [
          { address: '127.0.0.1', family: 4 },
          { address: '10.0.0.1', family: 4 },
        ],
        deadlineMs: 3000,
      },
    );
    assert.deepEqual(result, { ok: false, code: 'blocked_address' });
    assert.equal(hits(), 0);
  });
});

test('loopback, a closed port is a connect failure', async () => {
  let port = 0;
  await new Promise<void>((done) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => done());
    });
  });
  const result = await sendWebhook(
    { url: `https://webhook.test:${port}/hook`, ...SIGNED },
    {
      port,
      policy: LOOPBACK_ALLOWED,
      resolve: async () => [{ address: '127.0.0.1', family: 4 }],
      deadlineMs: 3000,
    },
  );
  assert.deepEqual(result, { ok: false, code: 'connect' });
});

test('loopback, a peer that never answers hits the overall deadline', async () => {
  await withLoopbackListener('silent', async (port) => {
    const started = Date.now();
    const result = await sendWebhook(
      { url: `https://webhook.test:${port}/hook`, ...SIGNED },
      {
        port,
        policy: LOOPBACK_ALLOWED,
        resolve: async () => [{ address: '127.0.0.1', family: 4 }],
        deadlineMs: 300,
      },
    );
    assert.deepEqual(result, { ok: false, code: 'timeout' });
    assert.ok(Date.now() - started < 3000);
  });
});

test('the request sets agent false and passes the checked lookup', async () => {
  const seen: RequestOptions[] = [];
  const transport: WebhookTransport = (url, options, callback) => {
    seen.push(options);
    assert.equal(options.agent, false);
    queueMicrotask(() => callback(fakeResponse(200)));
    return new FakeRequest() as unknown as ClientRequest;
  };
  const result = await sendWebhook(
    { url: 'https://webhook.test/hook', ...SIGNED },
    { resolve: async () => [{ address: '1.1.1.1', family: 4 }], transport },
  );
  assert.deepEqual(result, { ok: true, status: 200 });
  assert.equal(seen.length, 1);
  assert.equal(typeof seen[0]?.lookup, 'function');
});
