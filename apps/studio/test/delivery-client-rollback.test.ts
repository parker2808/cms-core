import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createDeliveryClient,
  type DeliveryFetch,
  type ReleaseEnvelope,
} from '@parker2808/cms-core/release';

import {
  bearer,
  BETA_MARKER,
  makeHarness,
  paramsFor,
  publishRelease,
  type ServiceHarness,
  setChannel,
  setImageHosts,
  standardWorld,
  type World,
} from './delivery-fixtures.ts';

// S6 P6b end to end (design section 8; Revision 1 R1.4): the published createDeliveryClient against the real delivery
// handler over the fake database. The only fake is the transport: its fetch calls the handler in-process. Publish, a
// rollback to an older release with a higher channel revision and a lower seq (accepted), a replayed older answer
// (refused), and an image host change (a 200, then a 304) all go through the client's own checks.

const CLIENT_ID = { baseUrl: 'https://studio.test', project: 'alpha', channel: 'production', packageVersion: '0.2.0' };

type Transport = {
  fetch: DeliveryFetch;
  served: string[];
  /** The HTTP status of every answer the handler gave, in order (a replayed answer is not the handler's, so not recorded). */
  statuses: number[];
  replayNext: (body: string) => void;
};

/** A fetch that calls the handler and records every 200 body and every status. replayNext() makes the next call answer an older body. */
function transportFor(h: ServiceHarness): Transport {
  const served: string[] = [];
  const statuses: number[] = [];
  let replay: string | null = null;
  const fetch: DeliveryFetch = async (input, init) => {
    if (replay !== null) {
      const body = replay;
      replay = null;
      return { ok: true, status: 200, headers: new Headers(), json: async () => JSON.parse(body) as unknown };
    }
    const url = new URL(input);
    const [project, channel] = url.pathname.split('/').slice(4).map((part) => decodeURIComponent(part));
    const request = new Request(input, { headers: init?.headers });
    const response = await h.service.handle(request, paramsFor(project ?? '', channel ?? ''));
    const text = await response.text();
    statuses.push(response.status);
    if (response.status === 200) served.push(text);
    return {
      ok: response.ok,
      status: response.status,
      headers: response.headers,
      json: async () => JSON.parse(text) as unknown,
    };
  };
  return {
    fetch,
    served,
    statuses,
    replayNext: (body) => {
      replay = body;
    },
  };
}

/** Publishes release 2: alpha's own doc changes, the shared and beta docs do not. */
function publishSecondRelease(world: World): void {
  publishRelease(world, {
    id: 'rel-2',
    seq: 2,
    items: [
      { scope: 'shared', doc: { values: { brand: 'shared-1' } } },
      { scope: 'alpha', doc: { values: { brand: 'alpha-2' } } },
      { scope: 'beta', doc: { values: { brand: BETA_MARKER } } },
    ],
  });
}

test('publish, rollback to an older release with a higher revision, a replayed older answer, and an image host change', async () => {
  const { world, tokenA } = standardWorld();
  const h = makeHarness(world, { ip: null });

  // The bundled snapshot is what the host ships: the release that is live at build time (rel-1, revision 1).
  const bundledResponse = await h.service.handle(h.nextRequest(bearer(tokenA)), paramsFor('alpha', 'production'));
  assert.equal(bundledResponse.status, 200);
  const bundled = (await bundledResponse.json()) as ReleaseEnvelope;

  const transport = transportFor(h);
  const client = createDeliveryClient({
    ...CLIENT_ID,
    token: tokenA,
    bundledSnapshot: bundled,
    fetch: transport.fetch,
  });

  // 1. The server agrees with the bundled release.
  const start = await client.get();
  assert.equal(start.source, 'network');
  assert.equal(start.envelope.release.id, 'rel-1');

  // 2. Publish release 2 (seq 2) on channel revision 2. The client follows it.
  publishSecondRelease(world);
  setChannel(world, 'p-alpha', 'production', 'rel-2', 2);
  const published = await client.get();
  assert.equal(published.source, 'network');
  assert.equal(published.envelope.release.id, 'rel-2');
  assert.equal(published.envelope.release.seq, 2);
  assert.equal(published.envelope.channelRevision, 2);
  const revisionTwoAnswer = transport.served.at(-1);
  assert.ok(revisionTwoAnswer !== undefined, 'the revision 2 answer was served');

  // 3. Roll back to release 1: seq drops to 1, the channel revision rises to 3. The client accepts it (P1 fix).
  setChannel(world, 'p-alpha', 'production', 'rel-1', 3);
  const rolledBack = await client.get();
  assert.equal(rolledBack.source, 'network');
  assert.equal(rolledBack.warnings, undefined);
  assert.equal(rolledBack.envelope.release.id, 'rel-1');
  assert.equal(rolledBack.envelope.release.seq, 1);
  assert.equal(rolledBack.envelope.channelRevision, 3);

  // 4. A replayed copy of the revision 2 answer is refused: the client keeps release 1 at revision 3.
  transport.replayNext(revisionTwoAnswer);
  const replayed = await client.get();
  assert.equal(replayed.source, 'cache');
  assert.equal(replayed.envelope.release.id, 'rel-1');
  assert.equal(replayed.envelope.channelRevision, 3);
  assert.ok(
    replayed.warnings?.some((warning) => warning === 'channel revision regressed'),
    `expected the regression warning, got ${JSON.stringify(replayed.warnings)}`,
  );

  // 5. An image host change is a new ETag, so the client gets the list (200). With no further change it is a 304.
  setImageHosts(world, 'p-alpha', ['cdn.example.test']);
  const withHosts = await client.get();
  assert.equal(withHosts.source, 'network');
  assert.deepEqual(withHosts.envelope.imageHosts, ['cdn.example.test']);
  assert.equal(withHosts.envelope.release.id, 'rel-1');

  // A 304 and a fallback both read as 'cache' to the client, so the status is what proves the 304.
  const answersBefore = transport.statuses.length;
  const unchanged = await client.get();
  assert.equal(transport.statuses.length, answersBefore + 1, 'one request was made');
  assert.equal(transport.statuses.at(-1), 304, 'the unchanged list is answered 304, not a fallback');
  assert.equal(unchanged.source, 'cache');
  assert.equal(unchanged.warnings, undefined);
  assert.deepEqual(unchanged.envelope.imageHosts, ['cdn.example.test']);
});
