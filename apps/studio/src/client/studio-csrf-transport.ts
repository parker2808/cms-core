import { createCsrfRefresher, type RefreshOutcome } from './csrf-retry.ts';

export type StudioCsrfFetch = (url: string, init: RequestInit) => Promise<Response>;

export type StudioCsrfTransportOptions = {
  initialToken: string | null;
  fetch: StudioCsrfFetch;
  timeoutMs?: number;
};

export type StudioCsrfTransport = {
  getToken(): string | null;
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

/** Memory-only CSRF token store: one refresh POST at a time, deadline-bounded. */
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

  return { getToken: () => token, refresh };
}
