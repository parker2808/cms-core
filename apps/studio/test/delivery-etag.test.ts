import assert from 'node:assert/strict';
import { test } from 'node:test';

import { deliveryEtag, ifNoneMatchHits } from '../src/server/delivery/etag.ts';

// S6 P6 and P6b ETag rows (design section 4; Revision 1 R1.4). The tag covers the checksum, the channel revision, the
// image host list, and the project and channel names. A changed host list is a new tag, so it is never a 304.

const CHECKSUM = 'a'.repeat(64);
const OTHER_CHECKSUM = 'b'.repeat(64);
const BASE = {
  project: 'alpha',
  channel: 'production',
  checksum: CHECKSUM,
  channelRevision: 1,
  imageHosts: [] as string[],
};

test('the ETag is a quoted v2 tag with the project, the channel and 32 hex characters', () => {
  const tag = deliveryEtag(BASE);
  assert.match(tag, /^"v2\.alpha\.production\.[0-9a-f]{32}"$/);
});

test('the ETag changes when the channel revision changes, even with the same checksum', () => {
  const at1 = deliveryEtag({ ...BASE, channelRevision: 1 });
  const at2 = deliveryEtag({ ...BASE, channelRevision: 2 });
  assert.notEqual(at1, at2);
});

test('the ETag changes with the checksum, the project and the channel, and is stable for the same input', () => {
  const tag = deliveryEtag({ ...BASE, channelRevision: 4 });
  assert.equal(deliveryEtag({ ...BASE, channelRevision: 4 }), tag);
  assert.notEqual(deliveryEtag({ ...BASE, channelRevision: 4, checksum: OTHER_CHECKSUM }), tag);
  assert.notEqual(deliveryEtag({ ...BASE, channelRevision: 4, project: 'beta' }), tag);
  assert.notEqual(deliveryEtag({ ...BASE, channelRevision: 4, channel: 'staging' }), tag);
});

test('the ETag changes when the image host list changes: added, replaced or extended (P6b)', () => {
  const none = deliveryEtag(BASE);
  const one = deliveryEtag({ ...BASE, imageHosts: ['cdn.example.test'] });
  assert.notEqual(one, none);
  assert.notEqual(deliveryEtag({ ...BASE, imageHosts: ['img.example.test'] }), one);
  assert.notEqual(deliveryEtag({ ...BASE, imageHosts: ['cdn.example.test', 'img.example.test'] }), one);
  assert.equal(deliveryEtag({ ...BASE, imageHosts: ['cdn.example.test'] }), one, 'the same list gives the same tag');
});

test('the ETag depends on the order of the list and on its entries, not on a joined string (P6b)', () => {
  const ab = deliveryEtag({ ...BASE, imageHosts: ['cdn.example.test', 'img.example.test'] });
  const ba = deliveryEtag({ ...BASE, imageHosts: ['img.example.test', 'cdn.example.test'] });
  const joined = deliveryEtag({ ...BASE, imageHosts: ['cdn.example.test,img.example.test'] });
  assert.notEqual(ab, ba);
  assert.notEqual(ab, joined);
});

test('an empty list gives the same tag every time, whether the project has no list or an empty one (P6b)', () => {
  assert.equal(deliveryEtag({ ...BASE, imageHosts: [] }), deliveryEtag(BASE));
});

test('If-None-Match: null never hits, an exact tag hits, a weak tag hits, a list hits when one member matches', () => {
  const tag = deliveryEtag({ ...BASE, channelRevision: 1 });
  assert.equal(ifNoneMatchHits(null, tag), false);
  assert.equal(ifNoneMatchHits(tag, tag), true);
  assert.equal(ifNoneMatchHits(`W/${tag}`, tag), true);
  assert.equal(ifNoneMatchHits(`"nope", W/${tag}`, tag), true);
  assert.equal(ifNoneMatchHits(`"v2.alpha.production.${'f'.repeat(32)}"`, tag), false);
  assert.equal(ifNoneMatchHits(`"v1.alpha.production.${'f'.repeat(32)}"`, tag), false);
});
