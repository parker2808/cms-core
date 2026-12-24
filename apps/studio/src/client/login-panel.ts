'use client';

import { createElement, type ReactNode, useEffect, useState } from 'react';

import { type LoginUrlState, safeReturnPath } from './login-state.ts';

const CSRF_PATH = '/api/auth/csrf';
const SIGN_IN_PATH = '/api/auth/signin/github';
const RETRY_AFTER_MS = 10_000;
const CSRF_TOKEN_SHAPE = /^[\x21-\x7e]{1,512}$/;

export type LoginPanelProps = { state: LoginUrlState; callbackUrl: string };

/**
 * Form fields for the Auth.js sign-in POST. The token comes from GET /api/auth/csrf and must be
 * printable ASCII. The callback is checked again with safeReturnPath. Null when the token is malformed.
 */
export function signInFormFields(
  csrfToken: unknown,
  callbackUrl: string,
): ReadonlyArray<readonly [name: string, value: string]> | null {
  if (typeof csrfToken !== 'string' || !CSRF_TOKEN_SHAPE.test(csrfToken)) return null;
  return [
    ['csrfToken', csrfToken],
    ['callbackUrl', safeReturnPath(callbackUrl)],
  ];
}

/** Starts GitHub sign-in with a plain form POST, not a server action. False when the bootstrap fails. */
export async function startSignIn(callbackUrl: string): Promise<boolean> {
  try {
    const response = await fetch(CSRF_PATH, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    const token = typeof body === 'object' && body !== null && 'csrfToken' in body ? body.csrfToken : null;
    const fields = signInFormFields(token, callbackUrl);
    if (fields === null) return false;
    const form = document.createElement('form');
    form.method = 'post';
    form.action = SIGN_IN_PATH;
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
  }
}

type Phase = 'idle' | 'redirecting' | 'failed';

/** Sign-in panel (WF-2.1). Receives only the derived state and the safe callback path. */
export function LoginPanel({ state, callbackUrl }: LoginPanelProps): ReactNode {
  const [phase, setPhase] = useState<Phase>('idle');
  const [attempt, setAttempt] = useState(0);
  const [retryReady, setRetryReady] = useState(false);

  useEffect(() => {
    if (phase !== 'redirecting') return undefined;
    const timer = setTimeout(() => setRetryReady(true), RETRY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [phase, attempt]);

  const begin = (): void => {
    setRetryReady(false);
    setAttempt((n) => n + 1);
    setPhase('redirecting');
    void startSignIn(callbackUrl).then((started) => {
      if (!started) setPhase('failed');
    });
  };

  const busy = phase === 'redirecting';
  const failure = phase === 'failed' || (phase === 'idle' && state === 'unavailable');
  const notice = busy
    ? 'Redirecting to GitHub...'
    : phase === 'idle' && state === 'cancelled'
      ? 'You cancelled sign-in. Press the button to try again.'
      : phase === 'idle' && state === 'expired'
        ? 'Your session has expired. Sign in again.'
        : '';

  return createElement(
    'main',
    null,
    createElement('h1', null, 'cms-core Studio'),
    createElement('p', null, 'internal tool, only authorized accounts'),
    createElement('p', { 'aria-live': 'polite' }, notice),
    createElement('input', { type: 'text' }),
    failure ? createElement('p', { role: 'alert' }, 'Cannot sign in right now. Try again in a moment.') : null,
    createElement(
      'button',
      { type: 'button', disabled: busy, onClick: begin },
      busy ? 'Redirecting...' : failure ? 'Try again' : 'Sign in with GitHub',
    ),
    busy && retryReady ? createElement('button', { type: 'button', onClick: begin }, 'Try again') : null,
    createElement(
      'p',
      null,
      'reads public profile only (read:user); Studio does not read your repos and stores no GitHub token',
    ),
  );
}
