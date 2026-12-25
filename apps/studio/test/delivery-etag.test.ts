import assert from 'node:assert/strict';
import { test } from 'node:test';

import { deliveryEtag, ifNoneMatchHits } from '../src/server/delivery/etag.ts';

// S6 P6 ETag rows (design section 4; Revision 1 item 4). The tag covers the checksum, the channel revision, and the
// project and channel names.

const CHECKSUM = 'a'.repeat(64);
const OTHER_CHECKSUM = 'b'.repeat(64);

test('the ETag is a quoted v1 tag with the project, the channel and 32 hex characters', () => {
  const tag = deliveryEtag({ project: 'alpha', channel: 'production', checksum: CHECKSUM, channelRevision: 1 });
  assert.match(tag, /^"v1\.alpha\.production\.[0-9a-f]{32}"$/);
});

test('the ETag changes when the channel revision changes, even with the same checksum', () => {
  const at1 = deliveryEtag({ project: 'alpha', channel: 'production', checksum: CHECKSUM, channelRevision: 1 });
  const at2 = deliveryEtag({ project: 'alpha', channel: 'production', checksum: CHECKSUM, channelRevision: 2 });
  assert.notEqual(at1, at2);
});

test('the ETag changes with the checksum, the project and the channel, and is stable for the same input', () => {
  const base = { project: 'alpha', channel: 'production', checksum: CHECKSUM, channelRevision: 4 };
  const tag = deliveryEtag(base);
  assert.equal(deliveryEtag({ ...base }), tag);
  assert.notEqual(deliveryEtag({ ...base, checksum: OTHER_CHECKSUM }), tag);
  assert.notEqual(deliveryEtag({ ...base, project: 'beta' }), tag);
  assert.notEqual(deliveryEtag({ ...base, channel: 'staging' }), tag);
});

test('If-None-Match: null never hits, an exact tag hits, a weak tag hits, a list hits when one member matches', () => {
  const tag = deliveryEtag({ project: 'alpha', channel: 'production', checksum: CHECKSUM, channelRevision: 1 });
  assert.equal(ifNoneMatchHits(null, tag), false);
  assert.equal(ifNoneMatchHits(tag, tag), true);
  assert.equal(ifNoneMatchHits(`W/${tag}`, tag), true);
  assert.equal(ifNoneMatchHits(`"nope", W/${tag}`, tag), true);
  assert.equal(ifNoneMatchHits(`"v1.alpha.production.${'f'.repeat(32)}"`, tag), false);
});
