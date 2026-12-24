/**
 * Loading and error states for the members route (S2g PR8). Pure markup: no next/*, no hooks, so the
 * route files stay thin and tests can render these helpers. Neither state renders <main> (the shell owns
 * it). The error panel takes only a retry callback, so no error value, message, digest or stack can reach
 * the markup, and nothing here logs.
 */

import { createElement, type ReactNode } from 'react';

const HEADING = 'Members and permissions';
const TARGET_STYLE = { minHeight: '44px', minWidth: '44px' } as const;
const SKELETON_BAR_STYLE = { height: '44px', marginBlock: '8px', background: 'currentColor', opacity: 0.12 } as const;

/**
 * Shown while the members page loads. The polite status line sits outside the busy region, so it is
 * announced as text. The busy region holds only the placeholder bars, which are decoration hidden from
 * assistive technology, so they add no extra text.
 */
export type MembersLoadingPanelProps = { heading?: string; loadingText?: string };

/** Heading and status copy default to the members screen; the sessions route passes its own. */
export function MembersLoadingPanel({
  heading = HEADING,
  loadingText = 'Loading members…',
}: MembersLoadingPanelProps = {}): ReactNode {
  return createElement(
    'div',
    null,
    createElement('h1', null, heading),
    createElement('p', { role: 'status', 'aria-live': 'polite' }, loadingText),
    createElement(
      'div',
      { 'aria-busy': 'true' },
      createElement(
        'div',
        { 'aria-hidden': 'true' },
        ...[0, 1, 2, 3].map((index) => createElement('div', { key: index, style: SKELETON_BAR_STYLE })),
      ),
    ),
  );
}

export type MembersErrorPanelProps = { onRetry: () => void; heading?: string; message?: string };

/**
 * Shown when the members route fails. The fixed copy names no cause. The only control is a native button
 * that calls the boundary's retry function (Next's `retry`), so the user can retry without a reload.
 */
export function MembersErrorPanel({
  onRetry,
  heading = HEADING,
  message = 'Members could not load right now.',
}: MembersErrorPanelProps): ReactNode {
  return createElement(
    'div',
    null,
    createElement('h1', null, heading),
    createElement('p', { role: 'alert' }, message),
    createElement('button', { type: 'button', onClick: onRetry, style: TARGET_STYLE }, 'Retry'),
  );
}
