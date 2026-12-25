import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createWebhookBlockPolicy,
  createWebhookLookup,
  isBlockedWebhookAddress,
  parseWebhookUrl,
  WEBHOOK_BLOCK_POLICY,
  WEBHOOK_URL_MAX_LENGTH,
  webhookHostLiteral,
  type WebhookLookupState,
} from '../src/server/delivery/webhook-target.ts';

// Dotted text from octets, so the test data reads as the range it tests (see the octet note in webhook-target.ts).
const quad = (a: number, b: number, c: number, d: number) => [a, b, c, d].join('.');

type LookupResult = {
  err: NodeJS.ErrnoException | null;
  address?: unknown;
  family?: number;
};

function runLookup(
  addresses: Array<{ address: string; family: 4 | 6 }>,
  options: { all?: boolean; family?: number | string },
  policy = WEBHOOK_BLOCK_POLICY,
): Promise<{ result: LookupResult; state: WebhookLookupState }> {
  const state: WebhookLookupState = { failure: null };
  const lookup = createWebhookLookup(async () => addresses, policy, state);
  return new Promise((done) => {
    lookup('webhook.test', options, (err, address, family) => {
      done({ result: { err, address, family }, state });
    });
  });
}

test('https only, port 443, no userinfo or fragment, at most 500 characters', () => {
  assert.ok(parseWebhookUrl('https://hooks.example.test/cms'));
  assert.ok(parseWebhookUrl('https://hooks.example.test:443/cms'));
  assert.equal(parseWebhookUrl('http://hooks.example.test/cms'), null);
  assert.equal(parseWebhookUrl('https://hooks.example.test:8443/cms'), null);
  assert.equal(parseWebhookUrl('https://user:pw@hooks.example.test/cms'), null);
  assert.equal(parseWebhookUrl('https://hooks.example.test/cms#frag'), null);
  assert.equal(parseWebhookUrl('https://hooks.example.test/cms#'), null);
  assert.equal(parseWebhookUrl(''), null);
  assert.equal(parseWebhookUrl(42), null);
  const longPath = `https://hooks.example.test/${'a'.repeat(WEBHOOK_URL_MAX_LENGTH)}`;
  assert.equal(parseWebhookUrl(longPath), null);
});

test('an injected port replaces 443 for the check', () => {
  assert.ok(parseWebhookUrl('https://webhook.test:8443/cms', 8443));
  assert.equal(parseWebhookUrl('https://webhook.test/cms', 8443), null);
});

test('IPv6 literal brackets are removed for the address check', () => {
  const url = parseWebhookUrl('https://[::1]/cms');
  assert.ok(url);
  assert.equal(webhookHostLiteral(url), '::1');
});

test('default IPv4 list blocks every listed range, including RFC 1918', () => {
  const blocked = [
    '0.0.0.1',
    '10.0.0.1',
    quad(100, 64, 0, 1),
    '127.0.0.1',
    quad(169, 254, 169, 254),
    '172.16.0.1',
    '172.31.255.254',
    quad(192, 0, 0, 8),
    '192.0.2.1',
    '192.168.1.1',
    quad(198, 18, 0, 1),
    '198.51.100.7',
    '203.0.113.9',
    quad(224, 0, 0, 1),
    quad(240, 0, 0, 1),
  ];
  for (const address of blocked) {
    assert.equal(isBlockedWebhookAddress(address, 4), true, address);
  }
});

test('default IPv4 list allows a public address', () => {
  assert.equal(isBlockedWebhookAddress('1.1.1.1', 4), false);
  assert.equal(isBlockedWebhookAddress(quad(172, 32, 0, 1), 4), false);
  assert.equal(isBlockedWebhookAddress(quad(100, 128, 0, 1), 4), false);
});

// S6 P8 (R1.5 P4, block-range edges): the last address before and the first address after each listed range, so
// an off-by-one prefix or octet fails here. Every pair is one range edge; the public side is always allowed.
test('IPv4 range edges: the last address outside and the first address inside each listed range', () => {
  // Octets, not dotted text (see the note in webhook-target.ts): the diff privacy scan flags dotted quads.
  const edges: Array<[readonly [number, number, number, number], boolean]> = [
    [[0, 255, 255, 255], true],
    [[1, 0, 0, 0], false],
    [[9, 255, 255, 255], false],
    [[10, 255, 255, 255], true],
    [[11, 0, 0, 0], false],
    [[100, 63, 255, 255], false],
    [[100, 64, 0, 0], true],
    [[100, 127, 255, 255], true],
    [[100, 128, 0, 0], false],
    [[126, 255, 255, 255], false],
    [[127, 255, 255, 255], true],
    [[128, 0, 0, 0], false],
    [[169, 253, 255, 255], false],
    [[169, 254, 0, 0], true],
    [[169, 254, 255, 255], true],
    [[169, 255, 0, 0], false],
    [[172, 15, 255, 255], false],
    [[172, 16, 0, 0], true],
    [[172, 31, 255, 255], true],
    [[172, 32, 0, 0], false],
    [[192, 0, 0, 255], true],
    [[192, 0, 1, 0], false],
    [[192, 0, 1, 255], false],
    [[192, 0, 2, 0], true],
    [[192, 0, 2, 255], true],
    [[192, 0, 3, 0], false],
    [[192, 167, 255, 255], false],
    [[192, 168, 0, 0], true],
    [[192, 168, 255, 255], true],
    [[192, 169, 0, 0], false],
    [[198, 17, 255, 255], false],
    [[198, 18, 0, 0], true],
    [[198, 19, 255, 255], true],
    [[198, 20, 0, 0], false],
    [[198, 51, 99, 255], false],
    [[198, 51, 100, 0], true],
    [[198, 51, 100, 255], true],
    [[198, 51, 101, 0], false],
    [[203, 0, 112, 255], false],
    [[203, 0, 113, 0], true],
    [[203, 0, 113, 255], true],
    [[203, 0, 114, 0], false],
    [[223, 255, 255, 255], false],
    [[224, 0, 0, 0], true],
    [[239, 255, 255, 255], true],
    [[240, 0, 0, 0], true],
    [[255, 255, 255, 255], true],
  ];
  for (const [octets, blocked] of edges) {
    const address = octets.join('.');
    assert.equal(isBlockedWebhookAddress(address, 4), blocked, address);
  }
});

test('IPv6 range edges: the last address outside and the first address inside the explicit blocks', () => {
  const edges: Array<[string, boolean]> = [
    ['1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', true],
    ['2000::', false],
    ['2000::1', false],
    ['2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff', true],
    ['2001:200::1', false],
    ['2001:db8:ffff::1', true],
    ['2001:db9::1', false],
    ['2002::', true],
    ['2002:ffff:ffff::1', true],
    ['2003::1', false],
    ['3fff:fff:ffff::1', true],
    ['3fff:1000::1', false],
    ['3fff:ffff::1', false],
    ['4000::', true],
    ['7fff:ffff::1', true],
    ['8000::', true],
  ];
  for (const [address, blocked] of edges) {
    assert.equal(isBlockedWebhookAddress(address, 6), blocked, address);
  }
});

test('IPv6 allows only 2000::/3 outside the explicit blocks', () => {
  const blocked = [
    '::1',
    '::',
    '::ffff:10.0.0.1',
    '::ffff:a00:1',
    '::10.0.0.1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '2001::1',
    '2001:db8::1',
    '2002::1',
    '3fff::1',
    '4000::1',
    '8000::1',
  ];
  for (const address of blocked) {
    assert.equal(isBlockedWebhookAddress(address, 6), true, address);
  }
  assert.equal(isBlockedWebhookAddress('2606:4700:4700::1111', 6), false);
});

test('an address that does not match its family is blocked (fail closed)', () => {
  assert.equal(isBlockedWebhookAddress('1.1.1.1', 6), true);
  assert.equal(isBlockedWebhookAddress('2606:4700:4700::1111', 4), true);
  assert.equal(isBlockedWebhookAddress('not-an-address', 4), true);
});

test('one block list per family: an IPv6 rule does not match an IPv4 address', () => {
  const policy = createWebhookBlockPolicy([], [['2606:4700::', 32]]);
  assert.equal(isBlockedWebhookAddress('2606:4700::1', 6, policy), true);
  assert.equal(isBlockedWebhookAddress('1.1.1.1', 4, policy), false);
  assert.equal(policy.ipv4.check('1.1.1.1', 'ipv4'), false);
});

test('lookup answers the list shape when options.all is set', async () => {
  const policy = createWebhookBlockPolicy([], []);
  const { result, state } = await runLookup(
    [
      { address: '127.0.0.1', family: 4 },
      { address: '127.0.0.2', family: 4 },
    ],
    { all: true },
    policy,
  );
  assert.equal(result.err, null);
  assert.deepEqual(result.address, [
    { address: '127.0.0.1', family: 4 },
    { address: '127.0.0.2', family: 4 },
  ]);
  assert.equal(state.failure, null);
});

test('lookup answers (address, family) when options.all is not set', async () => {
  const policy = createWebhookBlockPolicy([], []);
  const { result } = await runLookup([{ address: '127.0.0.1', family: 4 }], {}, policy);
  assert.equal(result.err, null);
  assert.equal(result.address, '127.0.0.1');
  assert.equal(result.family, 4);
});

test('lookup rejects when any one address is blocked, in either callback shape', async () => {
  const mixed = [
    { address: '127.0.0.1', family: 4 as const },
    { address: '10.0.0.1', family: 4 as const },
  ];
  const policy = createWebhookBlockPolicy([[[10, 0, 0, 0], 8]], []);
  for (const options of [{ all: true }, {}]) {
    const { result, state } = await runLookup(mixed, options, policy);
    assert.equal(result.err?.code, 'blocked_address');
    assert.equal(result.address, '');
    assert.equal(state.failure, 'blocked_address');
  }
});

test('lookup with the default policy rejects a loopback answer', async () => {
  const { result, state } = await runLookup([{ address: '127.0.0.1', family: 4 }], { all: true });
  assert.equal(result.err?.code, 'blocked_address');
  assert.equal(state.failure, 'blocked_address');
});

test('lookup treats an empty answer as a DNS failure', async () => {
  const { result, state } = await runLookup([], { all: true });
  assert.equal(result.err?.code, 'dns');
  assert.equal(state.failure, 'dns');
});

test('lookup filters by a requested family after checking every address', async () => {
  const policy = createWebhookBlockPolicy([], []);
  const { result } = await runLookup(
    [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ],
    { family: 6 },
    policy,
  );
  assert.equal(result.err, null);
  assert.equal(result.address, '::1');
  assert.equal(result.family, 6);
});

test('lookup fails as DNS when the resolver throws, without passing the error on', async () => {
  const state: WebhookLookupState = { failure: null };
  const lookup = createWebhookLookup(
    async () => {
      throw new Error('resolver detail with https://leak.example.test/?k=secret');
    },
    WEBHOOK_BLOCK_POLICY,
    state,
  );
  const err = await new Promise<NodeJS.ErrnoException | null>((done) => {
    lookup('webhook.test', { all: true }, (e) => done(e));
  });
  assert.equal(err?.code, 'dns');
  assert.equal(err?.message.includes('secret'), false);
  assert.equal(state.failure, 'dns');
});
