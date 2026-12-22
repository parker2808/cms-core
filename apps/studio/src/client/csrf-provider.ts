'use client';

import { createContext, createElement, type ReactNode, useCallback, useContext, useState } from 'react';

import { createStudioCsrfSession, type StudioClientResult } from './studio-csrf.ts';

type Session = ReturnType<typeof createStudioCsrfSession>;

const CsrfContext = createContext<Session | null>(null);

/** One session per mount, token in memory only; later changes to initialToken are ignored (remount to reset). */
export function CsrfProvider(props: { initialToken: string | null; children?: ReactNode }) {
  const [session] = useState(() => createStudioCsrfSession({
    initialToken: props.initialToken,
    fetch: (url, init) => globalThis.fetch(url, init),
  }));
  return createElement(CsrfContext.Provider, { value: session }, props.children);
}

function useSession(hook: string): Session {
  const session = useContext(CsrfContext);
  if (session === null) throw new Error(`${hook} must be used inside CsrfProvider`);
  return session;
}

export function useApiFetch(): Session['apiFetch'] {
  return useSession('useApiFetch').apiFetch;
}

/** Binds a Server Action to the session token: the action is called as action(token, input). */
export function useAction<I, T>(action: (csrf: string, input: I) => Promise<unknown>): (input: I) => Promise<StudioClientResult<T>> {
  const session = useSession('useAction');
  return useCallback((input: I) => session.runAction<I, T>(action, input), [session, action]);
}
