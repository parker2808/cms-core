import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  acceptFrameMessage,
  type HandshakeState,
  INITIAL_HANDSHAKE,
  reduceHandshake,
  shouldPost,
} from '../src/client/preview-handshake.ts';
import { PREVIEW_MESSAGE_CHANNEL, previewFromFrameSchema } from '../src/client/preview-message.ts';

// S5 V2: the parent's handshake (design S5-publish-design.md V2; Part 8 P8-R17, ADR-33). Pure reducer, no DOM.

const NONCE = 'abcdefghijklmnop';
const READY = { channel: PREVIEW_MESSAGE_CHANNEL, type: 'ready' };
const APPLIED = { channel: PREVIEW_MESSAGE_CHANNEL, type: 'applied', nonce: NONCE };

function frame(data: unknown, overrides: { fromFrame?: boolean; origin?: string } = {}) {
  return { kind: 'frame-message' as const, fromFrame: overrides.fromFrame ?? true, origin: overrides.origin ?? 'null', data };
}

function run(events: Parameters<typeof reduceHandshake>[1][], start: HandshakeState = INITIAL_HANDSHAKE) {
  let state = start;
  const actions: string[] = [];
  for (const event of events) {
    const result = reduceHandshake(state, event);
    state = result.state;
    actions.push(...result.actions.map((action) => action.kind));
  }
  return { state, actions };
}

test('V2-H1: a message that is not from the frame window is ignored', () => {
  const { state } = run([{ kind: 'load' }, frame(READY, { fromFrame: false })]);
  assert.equal(state.ready, false);
});

test('V2-H2: a message with a non-opaque origin is ignored, even when its shape is right', () => {
  const { state } = run([{ kind: 'load' }, frame(READY, { origin: 'https://studio.example' })]);
  assert.equal(state.ready, false);
});

test('V2-H3: a message of the wrong shape (extra key, wrong channel, wrong type) is ignored', () => {
  const extra = run([{ kind: 'load' }, frame({ ...READY, extra: 1 })]).state;
  const channel = run([{ kind: 'load' }, frame({ ...READY, channel: 'other' })]).state;
  const type = run([{ kind: 'load' }, frame({ ...READY, type: 'render' })]).state;
  assert.equal(extra.ready || channel.ready || type.ready, false);
});

test('V2-H4: an applied message with a malformed nonce is ignored', () => {
  const start = run([{ kind: 'load' }, frame(READY), { kind: 'posted', nonce: NONCE }]).state;
  const bad = run([frame({ ...APPLIED, nonce: 'short' })], start).state;
  assert.equal(bad.applied, false);
});

test('V2-H5: data is posted only after ready, and only while this is the first load', () => {
  const beforeAnything = INITIAL_HANDSHAKE;
  assert.equal(shouldPost(beforeAnything), false);
  const readyFirst = run([frame(READY)]).state;
  assert.equal(shouldPost(readyFirst), false, 'ready before the first load waits for the load');
  const loaded = run([frame(READY), { kind: 'load' }]).state;
  assert.equal(shouldPost(loaded), true);
});

test('V2-H6: a ready that arrives after the first load is accepted and allows the post', () => {
  const state = run([{ kind: 'load' }, frame(READY)]).state;
  assert.equal(shouldPost(state), true);
});

test('V2-H7: a second load stops the frame: nothing is posted and the frame is reloaded', () => {
  const posted = run([{ kind: 'load' }, frame(READY), { kind: 'posted', nonce: NONCE }]).state;
  const second = run([{ kind: 'load' }, frame(READY), { kind: 'posted', nonce: NONCE }, { kind: 'load' }]);
  assert.deepEqual(second.actions, ['reload']);
  assert.equal(shouldPost(second.state), false);
  assert.equal(second.state.ready, false);
  assert.equal(second.state.nonce, null);
  assert.equal(shouldPost(posted), true);
});

test('V2-H8: a ready that arrives during the reset window does not allow a post before the reloaded document loads', () => {
  const afterReset = run([{ kind: 'load' }, { kind: 'load' }]).state;
  const navigatedReady = run([frame(READY)], afterReset).state;
  assert.equal(shouldPost(navigatedReady), false);
  assert.equal(shouldPost(run([{ kind: 'load' }], navigatedReady).state), true, 'the reloaded document loads once');
});

test('V2-H9: no ready within the timeout is the failure state; a ready afterwards clears it', () => {
  const failed = run([{ kind: 'load' }, { kind: 'timeout' }]).state;
  assert.equal(failed.failed, true);
  const recovered = run([{ kind: 'load' }, { kind: 'timeout' }, frame(READY)]).state;
  assert.equal(recovered.failed, false);
  assert.equal(recovered.ready, true);
});

test('V2-H10: a ready before the timeout means no failure', () => {
  const state = run([{ kind: 'load' }, frame(READY), { kind: 'timeout' }]).state;
  assert.equal(state.failed, false);
});

test('V2-H11: applied counts only with the nonce of the last post', () => {
  const posted = run([{ kind: 'load' }, frame(READY), { kind: 'posted', nonce: NONCE }]).state;
  assert.equal(run([frame(APPLIED)], posted).state.applied, true);
  const other = run([frame({ ...APPLIED, nonce: 'zyxwvutsrqponmlk' })], posted).state;
  assert.equal(other.applied, false);
  const reposted = run([{ kind: 'posted', nonce: 'zyxwvutsrqponmlk' }], posted).state;
  assert.equal(reposted.applied, false, 'a new post clears the acknowledgement');
});

test('V2-H12: the parent accepts a frame message exactly when the zod schema does (origin and window fixed)', () => {
  const samples: unknown[] = [
    READY,
    APPLIED,
    { ...READY, extra: 1 },
    { ...APPLIED, nonce: 'short' },
    { channel: PREVIEW_MESSAGE_CHANNEL, type: 'render' },
    null,
    'ready',
  ];
  for (const data of samples) {
    const zod = previewFromFrameSchema.safeParse(data);
    const parent = acceptFrameMessage({ fromFrame: true, origin: 'null', data }) !== null;
    assert.equal(parent, zod.success, `decision for ${JSON.stringify(data)}`);
  }
});
