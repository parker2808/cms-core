'use client';

/**
 * The preview parent (S5 V2; WF-8.3). It shows the /preview frame for one project and posts the scoped token CSS
 * the server built (src/server/releases/preview-data.ts) to it, after the frame's `ready`. The handshake rules are in
 * preview-handshake.ts. The frame is sandboxed (`allow-scripts` only), so its origin is 'null' and the parent must
 * post with targetOrigin '*': the message therefore carries only a nonce, the mode and the CSS, which the viewer is
 * already allowed to see. No cookie, token or sample data beyond that goes in it.
 *
 * Mode, width and light or dark are client state. Width sizes the frame only; it is not device emulation. The page
 * is server rendered for its data; this module imports nothing from ./release or the server.
 */

import { createElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import {
  type HandshakeEvent,
  type HandshakeState,
  INITIAL_HANDSHAKE,
  PREVIEW_READY_TIMEOUT_MS,
  reduceHandshake,
  shouldPost,
} from './preview-handshake.ts';
import { PREVIEW_MESSAGE_CHANNEL, type PreviewRender, previewRenderSchema } from './preview-message.ts';
import { DEFAULT_PREVIEW_WIDTH, PREVIEW_MODES, PREVIEW_WIDTHS, type PreviewMode, type PreviewWidth } from './tokens-preview.ts';

export const PREVIEW_FRAME_PATH = '/preview';

/** What the server sends for one project view. The CSS is already scoped; null means the sample is not available. */
export type PreviewViewData = {
  projectKey: string;
  projectName: string;
  /** True for the "Shared only" view: the shared values, no project overrides. */
  sharedOnly: boolean;
  /** Saved draft revision of the view. */
  draftRevision: number;
  draftCss: string | null;
  /** The latest release, or null before the first publish. */
  release: { seq: number; css: string | null } | null;
};

export type PreviewStage = 'draft' | 'compare' | 'release';
export type CompareSide = 'before' | 'after';

const STAGE_LABEL = { draft: 'Draft', compare: 'Draft vs release', release: 'Release' } as const;
const MODE_LABEL: Record<PreviewMode, string> = { light: 'Light', dark: 'Dark' };
const FRAME_HEIGHT = '640px';
const BUTTON_STYLE = { minHeight: '44px', minWidth: '44px', padding: '0 12px', maxWidth: '100%', overflowWrap: 'anywhere' } as const;
const CURRENT_STYLE = { fontWeight: 700, textDecoration: 'underline', textUnderlineOffset: '4px' } as const;
const GROUP_STYLE = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', margin: '0 0 12px' } as const;
const NOTE_STYLE = { overflowWrap: 'anywhere', margin: '0 0 8px' } as const;
// No maxWidth here: the frame keeps its width (390, 768 or 1440 px) and the region above scrolls it.
const FRAME_STYLE = { display: 'block', border: '1px solid var(--builder-border, #ccc)', height: FRAME_HEIGHT } as const;

function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The CSS for the chosen stage and side, or null when there is nothing to show. */
export function cssFor(data: PreviewViewData, stage: PreviewStage, side: CompareSide): string | null {
  if (stage === 'release') return data.release?.css ?? null;
  if (stage === 'compare') return side === 'before' ? (data.release?.css ?? null) : data.draftCss;
  return data.draftCss;
}

function toggle(label: string, pressed: boolean, onClick: () => void, key: string, disabled = false): ReactNode {
  return createElement(
    'button',
    {
      key,
      type: 'button',
      'aria-pressed': pressed,
      disabled,
      onClick,
      style: pressed ? { ...BUTTON_STYLE, ...CURRENT_STYLE } : BUTTON_STYLE,
    },
    label,
  );
}

/**
 * The parent's controls and the frame. Pure markup over props and the handshake snapshot, so a test can walk it.
 * `frameKey` changes on every reload, which remounts the iframe (a new document, a new handshake).
 */
export function PreviewScreen(props: {
  data: PreviewViewData;
  stage: PreviewStage;
  side: CompareSide;
  mode: PreviewMode;
  width: PreviewWidth;
  frameKey: number;
  failed: boolean;
  /** True once the parent's listener is installed on the client. Until then no frame is rendered. */
  mounted: boolean;
  onStage: (stage: PreviewStage) => void;
  onSide: (side: CompareSide) => void;
  onMode: (mode: PreviewMode) => void;
  onWidth: (width: PreviewWidth) => void;
  onReload: () => void;
  onLoad: () => void;
  frameRef: { current: HTMLIFrameElement | null };
  headingId: string;
}): ReactNode {
  const { data } = props;
  const hasRelease = data.release !== null;
  const cssNow = cssFor(data, props.stage, props.side);
  const title = data.sharedOnly ? `Shared only: ${data.projectName}` : `View as ${data.projectName}`;
  return createElement(
    'section',
    { 'aria-labelledby': props.headingId },
    // The project name is user text and can be one long unbroken word: it wraps inside the column, not past it.
    createElement('h2', { id: props.headingId, style: { overflowWrap: 'anywhere', maxWidth: '100%' } }, title),
    createElement(
      'p',
      { style: NOTE_STYLE },
      `Saved draft r${data.draftRevision}. Unsaved edits are not shown. Token values only: components, pages and code-level project overrides are not shown.`,
    ),
    createElement(
      'div',
      { role: 'group', 'aria-label': 'Preview stage', style: GROUP_STYLE },
      ...(['draft', 'compare', 'release'] as const).map((stage) =>
        toggle(
          stage === 'compare' && data.release !== null
            ? `Draft vs r${data.release.seq}`
            : stage === 'release' && data.release !== null
              ? `Release r${data.release.seq}`
              : STAGE_LABEL[stage],
          props.stage === stage,
          () => props.onStage(stage),
          `stage-${stage}`,
          stage !== 'draft' && !hasRelease,
        ),
      ),
    ),
    props.stage === 'compare'
      ? createElement(
          'div',
          { role: 'group', 'aria-label': 'Compare side', style: GROUP_STYLE },
          toggle('Before', props.side === 'before', () => props.onSide('before'), 'side-before'),
          toggle('After', props.side === 'after', () => props.onSide('after'), 'side-after'),
        )
      : null,
    createElement(
      'div',
      { role: 'group', 'aria-label': 'Preview width', style: GROUP_STYLE },
      ...PREVIEW_WIDTHS.map((width) => toggle(`${width} px`, props.width === width, () => props.onWidth(width), `width-${width}`)),
    ),
    createElement(
      'div',
      { role: 'group', 'aria-label': 'Preview mode', style: GROUP_STYLE },
      ...PREVIEW_MODES.map((mode) => toggle(MODE_LABEL[mode], props.mode === mode, () => props.onMode(mode), `mode-${mode}`)),
    ),
    cssNow === null
      ? createElement('p', { role: 'status', style: NOTE_STYLE }, 'Preview is not available. The saved values could not be shown here.')
      : createElement(
          'div',
          // The scroll container for a frame wider than the column (768 and 1440 px). It scrolls inside itself, and it
          // is focusable so that keyboard users can scroll it (axe: scrollable-region-focusable).
          { role: 'region', 'aria-label': 'Preview frame', tabIndex: 0, style: { maxWidth: '100%', overflowX: 'auto' } },
          // The frame is created only after the parent's message listener is installed (on the client, after mount).
          // Server markup has no frame, so the frame's `ready` can never arrive before the listener exists.
          props.mounted
            ? createElement('iframe', {
                key: `frame-${props.frameKey}`,
                ref: props.frameRef,
                src: PREVIEW_FRAME_PATH,
                title: `Preview of ${data.projectName}`,
                sandbox: 'allow-scripts',
                onLoad: props.onLoad,
                style: { ...FRAME_STYLE, width: `${props.width}px` },
              })
            : createElement('p', { style: NOTE_STYLE }, 'Loading preview.'),
          props.failed
            ? createElement(
                'div',
                { role: 'alert', style: NOTE_STYLE },
                createElement('p', { style: NOTE_STYLE }, 'Preview failed to load.'),
                createElement('button', { type: 'button', onClick: props.onReload, style: BUTTON_STYLE }, 'Reload preview'),
              )
            : null,
        ),
  );
}

/** Keeps the handshake, the posted message and the frame in step. Returns the screen's props. */
export function PreviewParent(props: { data: PreviewViewData }): ReactNode {
  const { data } = props;
  const headingId = useId();
  const [stage, setStage] = useState<PreviewStage>('draft');
  const [side, setSide] = useState<CompareSide>('after');
  const [mode, setMode] = useState<PreviewMode>('light');
  const [width, setWidth] = useState<PreviewWidth>(DEFAULT_PREVIEW_WIDTH);
  const [frameKey, setFrameKey] = useState(0);
  const [snapshot, setSnapshot] = useState<HandshakeState>(INITIAL_HANDSHAKE);
  const [mounted, setMounted] = useState(false);

  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const stateRef = useRef<HandshakeState>(INITIAL_HANDSHAKE);
  const lastKeyRef = useRef<string | null>(null);
  const cssRef = useRef<{ css: string | null; mode: PreviewMode }>({ css: null, mode });
  cssRef.current = { css: cssFor(data, stage, side), mode };
  const dataRef = useRef<PreviewViewData>(data);

  function apply(event: HandshakeEvent): void {
    const result = reduceHandshake(stateRef.current, event);
    stateRef.current = result.state;
    setSnapshot(result.state);
    if (result.actions.some((action) => action.kind === 'reload')) restartFrame();
  }

  /**
   * A new frame document: the old one is removed, the handshake starts again, and the 3 s timer restarts with the
   * new frame. Every change of the shown stage, side, mode or data restarts the frame, so the parent never posts a
   * new render into a document it has already loaded (a frame that navigated between loads could otherwise receive it).
   */
  function restartFrame(): void {
    stateRef.current = INITIAL_HANDSHAKE;
    setSnapshot(INITIAL_HANDSHAKE);
    lastKeyRef.current = null;
    setFrameKey((key) => key + 1);
  }

  /** Posts the current render when the handshake allows it and it differs from the last one posted. */
  function sync(): void {
    const frame = frameRef.current;
    const { css, mode: currentMode } = cssRef.current;
    if (frame === null || frame.contentWindow === null || css === null) return;
    if (!shouldPost(stateRef.current)) return;
    const key = `${currentMode}\u0000${css}`;
    if (key === lastKeyRef.current) return;
    const message: PreviewRender = { channel: PREVIEW_MESSAGE_CHANNEL, type: 'render', nonce: newNonce(), mode: currentMode, css };
    // The frame is sandboxed (opaque origin): '*' is the only target a parent can name. The message carries no secret.
    if (!previewRenderSchema.safeParse(message).success) return;
    frame.contentWindow.postMessage(message, '*');
    lastKeyRef.current = key;
    apply({ kind: 'posted', nonce: message.nonce });
  }

  useEffect(() => {
    function onMessage(event: MessageEvent): void {
      const frame = frameRef.current;
      apply({
        kind: 'frame-message',
        fromFrame: frame !== null && frame.contentWindow !== null && event.source === frame.contentWindow,
        origin: event.origin,
        data: event.data,
      });
      sync();
    }
    window.addEventListener('message', onMessage);
    // Only now may a frame exist: the listener is in place before the first iframe is rendered (see PreviewScreen).
    setMounted(true);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // A new frame document (frameKey) starts a new timeout, and only once the frame exists.
  useEffect(() => {
    if (!mounted) return;
    const timer = window.setTimeout(() => apply({ kind: 'timeout' }), PREVIEW_READY_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [frameKey, mounted]);

  // New data restarts the frame (see restartFrame). The first render has nothing to restart.
  useEffect(() => {
    if (dataRef.current === data) return;
    dataRef.current = data;
    restartFrame();
  }, [data]);

  return PreviewScreen({
    data,
    stage,
    side,
    mode,
    width,
    frameKey,
    failed: snapshot.failed,
    mounted,
    onStage: (next) => {
      if (next === stage) return;
      setStage(next);
      restartFrame();
    },
    onSide: (next) => {
      if (next === side) return;
      setSide(next);
      restartFrame();
    },
    onMode: (next) => {
      if (next === mode) return;
      setMode(next);
      restartFrame();
    },
    onWidth: setWidth,
    onReload: restartFrame,
    onLoad: () => {
      apply({ kind: 'load' });
      sync();
    },
    frameRef,
    headingId,
  });
}
