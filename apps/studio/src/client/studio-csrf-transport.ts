import { createCsrfRefresher, type RefreshOutcome } from './csrf-retry.ts';

export type StudioCsrfFetch = (url: string, init: RequestInit) => Promise<Response>;

export type StudioCsrfTransportOptions = {
  initialToken: string | null;
  fetch: StudioCsrfFetch;
  timeoutMs?: number;
};

export type EnsureTokenOutcome =
  | { ok: true }
  | { ok: false; reason: 'session_revoked' | 'unavailable' | 'invalid_response' };

export type StudioCsrfTransport = {
  getToken(): string | null;
  ensureToken(): Promise<EnsureTokenOutcome>;
  refresh(): Promise<RefreshOutcome>;
};

const CSRF_PATH = '/api/studio/session/csrf';
const DEFAULT_TIMEOUT_MS = 10_000;

class TransportTimeoutError extends Error {
  constructor() {
    super('csrf transport timed out');
    this.name = 'TransportTimeoutError';
  }
}

/** Runs work against a hard deadline that covers headers and body; the request is aborted on timeout. */
async function withDeadline<T>(
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TransportTimeoutError());
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function readJsonOrNull(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** Memory-only CSRF token store: one bootstrap GET, one refresh POST at a time, both deadline-bounded. */
export function createStudioCsrfTransport(options: StudioCsrfTransportOptions): StudioCsrfTransport {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchFn = options.fetch;
  let token: string | null = options.initialToken !== null && options.initialToken !== '' ? options.initialToken : null;
  const setToken = (next: string) => { token = next; };

  const credentials = { credentials: 'same-origin', cache: 'no-store', redirect: 'error' } as const;

  const { refresh } = createCsrfRefresher({
    requestRefresh: () =>
      withDeadline(timeoutMs, async (signal) => {
        const response = await fetchFn(CSRF_PATH, { ...credentials, method: 'POST', signal });
        return { status: response.status, body: await readJsonOrNull(response) };
      }).catch(() => ({ status: 0, body: null })),
    onToken: setToken,
  });

  let bootstrap: Promise<EnsureTokenOutcome> | null = null;

  async function bootstrapOnce(): Promise<EnsureTokenOutcome> {
    let result: { status: number; body: unknown };
    try {
      result = await withDeadline(timeoutMs, async (signal) => {
        const response = await fetchFn(CSRF_PATH, { ...credentials, method: 'GET', signal });
        return { status: response.status, body: await readJsonOrNull(response) };
      });
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
    if (result.status === 401) return { ok: false, reason: 'session_revoked' };
    if (result.status === 403 && isCsrfInvalidBody(result.body)) {
      const outcome = await refresh();
      return outcome.ok ? { ok: true } : { ok: false, reason: outcome.reason };
    }
    if (result.status !== 200) return { ok: false, reason: 'unavailable' };
    const issued = (result.body as { token?: unknown } | null)?.token;
    if (typeof issued !== 'string' || issued === '') return { ok: false, reason: 'invalid_response' };
    setToken(issued);
    return { ok: true };
  }

  return {
    getToken: () => token,
    ensureToken() {
      if (token !== null) return Promise.resolve({ ok: true });
      bootstrap ??= bootstrapOnce().finally(() => { bootstrap = null; });
      return bootstrap;
    },
    refresh,
  };
}

function isCsrfInvalidBody(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false;
  const error = (body as { error?: unknown }).error;
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'CSRF_INVALID';
}
