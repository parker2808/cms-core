import { PREVIEW_NONCE_PATTERN, type PreviewFromFrame, previewFromFrameSchema } from './preview-message.ts';

/**
 * The parent's side of the /preview handshake (S5 V2; design S5-publish-design.md V2; Part 8 P8-R17, ADR-33). Pure:
 * no DOM and no React, so the rules are tested directly. The React component (preview-parent.ts) feeds it the
 * iframe's load events, the window messages and a timer, and posts whatever `shouldPost` allows.
 *
 * Rules:
 * - A message counts only when it comes from the frame's own window and its origin is 'null' (the frame is sandboxed,
 *   so it has an opaque origin), and only when it parses with the zod schema for frame messages.
 * - Data is posted only after `ready`, and only while this is the first load of the frame document (`loads === 1`).
 * - A second `load` of the frame stops it: no data is posted, and the frame is reloaded.
 * - No `ready` within the timeout is the failure state.
 */

export const PREVIEW_READY_TIMEOUT_MS = 3000;
export const PREVIEW_STUDIO_FRAME_ORIGIN = 'null';

export type HandshakeState = {
  /** `load` events of the current frame document: 0 before the first, 1 while it is the only one. */
  loads: number;
  /** A valid `ready` came from the frame since the last reload. */
  ready: boolean;
  /** The nonce of the last render posted to this document, or null. */
  nonce: string | null;
  /** The last render's nonce was acknowledged with `applied`. */
  applied: boolean;
  /** The timeout passed before `ready`. */
  failed: boolean;
};

export const INITIAL_HANDSHAKE: HandshakeState = { loads: 0, ready: false, nonce: null, applied: false, failed: false };

export type HandshakeEvent =
  | { kind: 'load' }
  | { kind: 'frame-message'; fromFrame: boolean; origin: string; data: unknown }
  | { kind: 'timeout' }
  | { kind: 'posted'; nonce: string }
  | { kind: 'reloaded' };

export type HandshakeAction = { kind: 'reload' };

/** Applies one event. Returns the new state and the actions the DOM must perform (only `reload` for now). */
export function reduceHandshake(
  state: HandshakeState,
  event: HandshakeEvent,
): { state: HandshakeState; actions: HandshakeAction[] } {
  switch (event.kind) {
    case 'load': {
      if (state.loads === 0) return { state: { ...state, loads: 1 }, actions: [] };
      // A second load of the frame: it navigated away from the document this parent trusts. Stop, and reload it.
      return { state: { ...INITIAL_HANDSHAKE }, actions: [{ kind: 'reload' }] };
    }
    case 'frame-message': {
      const parsed = acceptFrameMessage(event);
      if (parsed === null) return { state, actions: [] };
      if (parsed.type === 'ready') {
        if (state.ready) return { state, actions: [] };
        return { state: { ...state, ready: true, failed: false }, actions: [] };
      }
      if (state.nonce !== null && parsed.nonce === state.nonce) {
        return { state: { ...state, applied: true }, actions: [] };
      }
      return { state, actions: [] };
    }
    case 'timeout':
      return { state: state.ready ? state : { ...state, failed: true }, actions: [] };
    case 'posted':
      return { state: { ...state, nonce: event.nonce, applied: false }, actions: [] };
    case 'reloaded':
      return { state: { ...INITIAL_HANDSHAKE }, actions: [] };
  }
}

/**
 * The message as a frame message, or null. Only the frame's own window, the opaque origin and the zod shape pass.
 * The nonce pattern is checked by the schema too (PREVIEW_NONCE_PATTERN), so a refused nonce is never compared.
 */
export function acceptFrameMessage(event: {
  fromFrame: boolean;
  origin: string;
  data: unknown;
}): PreviewFromFrame | null {
  if (!event.fromFrame) return null;
  if (event.origin !== PREVIEW_STUDIO_FRAME_ORIGIN) return null;
  const parsed = previewFromFrameSchema.safeParse(event.data);
  if (!parsed.success) return null;
  if (parsed.data.type === 'applied' && !PREVIEW_NONCE_PATTERN.test(parsed.data.nonce)) return null;
  return parsed.data;
}

/** True when the parent may post the current render to the frame: ready, and still the first load. */
export function shouldPost(state: HandshakeState): boolean {
  return state.ready && state.loads === 1;
}
