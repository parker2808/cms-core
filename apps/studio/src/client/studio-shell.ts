'use client';

import { createElement, type ReactNode, useState } from 'react';

const CSRF_PATH = '/api/auth/csrf';
const SIGN_OUT_PATH = '/api/auth/signout';
const SIGN_OUT_CALLBACK = '/login';
const CSRF_TOKEN_SHAPE = /^[\x21-\x7e]{1,512}$/;
const SIGN_OUT_TIMEOUT_MS = 10_000;

const CONTROL_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;

/**
 * Form fields for the Auth.js sign-out POST. The token comes from GET /api/auth/csrf and must be
 * printable ASCII. The callback is always /login. Null when the token is malformed.
 */
export function signOutFormFields(
  csrfToken: unknown,
): ReadonlyArray<readonly [name: string, value: string]> | null {
  if (typeof csrfToken !== 'string' || !CSRF_TOKEN_SHAPE.test(csrfToken)) return null;
  return [
    ['csrfToken', csrfToken],
    ['callbackUrl', SIGN_OUT_CALLBACK],
  ];
}

/**
 * Signs out with a plain form POST after GET /api/auth/csrf, not the signOut() server passthrough,
 * so the existing CSRF cookie cleanup on /signout runs. False when the bootstrap fails, times out or the form is malformed.
 */
export async function startSignOut(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SIGN_OUT_TIMEOUT_MS);
  try {
    const response = await fetch(CSRF_PATH, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    const token = typeof body === 'object' && body !== null && 'csrfToken' in body ? body.csrfToken : null;
    const fields = signOutFormFields(token);
    if (fields === null) return false;
    const form = document.createElement('form');
    form.method = 'post';
    form.action = SIGN_OUT_PATH;
    for (const [name, value] of fields) {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = value;
      form.append(input);
    }
    document.body.append(form);
    form.submit();
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export type StudioShellProps = { login: string | null; children?: ReactNode };

/**
 * Authenticated shell (F3): skip link, nav, the signed-in login name and Sign out. The login name is
 * rendered as text only; it never goes into a URL or a log. Pages render their own h1 inside the main landmark.
 */
export function StudioShell({ login, children }: StudioShellProps): ReactNode {
  const [phase, setPhase] = useState<'idle' | 'signing-out' | 'failed'>('idle');

  const signOut = (): void => {
    setPhase('signing-out');
    void startSignOut().then((started) => {
      if (!started) setPhase('failed');
    });
  };

  return createElement(
    'div',
    null,
    createElement('a', { href: '#content', style: CONTROL_STYLE }, 'Skip to content'),
    createElement(
      'header',
      null,
      createElement(
        'nav',
        { 'aria-label': 'Studio' },
        createElement('a', { href: '/', style: CONTROL_STYLE }, 'Studio home'),
        createElement('a', { href: '/settings/members/sessions', style: CONTROL_STYLE }, 'My sessions'),
      ),
      login === null ? null : createElement('p', null, `Signed in as ${login}`),
      createElement(
        'button',
        { type: 'button', disabled: phase === 'signing-out', onClick: signOut, style: CONTROL_STYLE },
        phase === 'signing-out' ? 'Signing out...' : 'Sign out',
      ),
      phase === 'failed' ? createElement('p', { role: 'alert' }, 'Cannot sign out right now. Try again.') : null,
    ),
    createElement('main', { id: 'content', tabIndex: -1 }, children),
  );
}
