/** Denied page (WF-2.2) state and markup. Pure: no next/*, no hooks, so the server page can render it. */

import { createElement, type ReactNode } from 'react';

export type DeniedState = 'membership' | 'unavailable';

const LINK_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;

/**
 * Only the exact string `AccessDenied` gets the membership copy. A missing, repeated, differently cased
 * or otherwise odd value gets the generic "Cannot sign in right now" copy. Never returns a query value.
 */
export function deniedStateFromQuery(query: { error?: unknown }): DeniedState {
  return query.error === 'AccessDenied' ? 'membership' : 'unavailable';
}

export type DeniedPanelProps = { state: DeniedState };

/** Renders the denied copy. Takes only the derived state, so no query value can reach the markup. */
export function DeniedPanel({ state }: DeniedPanelProps): ReactNode {
  if (state === 'membership') {
    return createElement(
      'main',
      null,
      createElement('h1', null, 'This account has not been granted access'),
      createElement('p', { role: 'status' }, "This account is not in Studio's list. Ask the owner to add you."),
      createElement('p', null, 'To use another account, sign out on github.com first.'),
      createElement('p', null, createElement('a', { href: '/login', style: LINK_STYLE }, 'Back to sign-in')),
    );
  }
  return createElement(
    'main',
    null,
    createElement('h1', null, 'Cannot sign in right now'),
    createElement('p', { role: 'alert' }, 'Try again in a few minutes.'),
    createElement('p', null, createElement('a', { href: '/login', style: LINK_STYLE }, 'Retry')),
  );
}
