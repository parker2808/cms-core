import { type RefreshFailureReason, runWithCsrfRetry } from './csrf-retry.ts';
import {
  createStudioCsrfTransport,
  type StudioCsrfTransport,
  type StudioCsrfTransportOptions,
} from './studio-csrf-transport.ts';

export type StudioClientResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; requestId?: string; status?: number }; refreshFailure?: RefreshFailureReason };
export type StudioMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type StudioApiInit = { method?: StudioMethod; json?: unknown; signal?: AbortSignal };

type Outcome = StudioClientResult<unknown>;
const BASE = 'http://studio.invalid';
const METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const UNPARSED = Symbol('unparsed');
const fail = (code: string, status?: number): Outcome => ({ ok: false, error: status === undefined ? { code } : { code, status } });

/** Token leak guard: same origin, path equal to its raw text (no dot segments, no decoding), under /api/studio/. */
function assertStudioPath(path: unknown): void {
  if (typeof path !== 'string') throw new TypeError('apiFetch path must be a string');
  const url = new URL(path, BASE);
  if (url.origin !== BASE || url.pathname !== (path.split(/[?#]/, 1)[0] ?? '') || !url.pathname.startsWith('/api/studio/')) {
    throw new TypeError('apiFetch path must be a plain /api/studio/ path');
  }
}

/** Status decides: 2xx is data; CSRF_INVALID counts only on 403; anything else without an error code is UNAVAILABLE. */
function adapt(status: number, body: unknown): Outcome {
  if (status >= 200 && status < 300) return body === UNPARSED ? fail('INVALID_RESPONSE') : { ok: true, data: body };
  const error = (body as { error?: { code?: unknown } } | null)?.error;
  const code = typeof error?.code === 'string' ? error.code : undefined;
  if (code === undefined || (code === 'CSRF_INVALID' && status !== 403)) return fail('UNAVAILABLE', status);
  return { ok: false, error: { code, status } };
}

/** Ensures a token, runs the write, retries once after refresh (F1), then maps the post-retry outcome. */
async function runCsrfWrite(transport: StudioCsrfTransport, call: (csrf: string) => Promise<Outcome>): Promise<Outcome> {
  const ensured = await transport.ensureToken();
  if (!ensured.ok) return fail(ensured.reason === 'session_revoked' ? 'UNAUTHORIZED' : 'UNAVAILABLE');
  const getToken = (): string => transport.getToken() ?? (() => { throw new Error('CSRF token missing after bootstrap'); })();
  const { result, refreshFailure } = await runWithCsrfRetry({ call, getToken, refresh: transport.refresh });
  const outcome = result as Outcome;
  if (refreshFailure === undefined || outcome.ok) return outcome;
  if (refreshFailure === 'session_revoked') return { ok: false, error: { code: 'UNAUTHORIZED' }, refreshFailure };
  return { ...outcome, refreshFailure };
}

/** Callers must encodeURIComponent every dynamic path segment: a raw `?`, `#`, `/`, `..`, space or non-ASCII byte is refused. */
export function createStudioCsrfSession(options: StudioCsrfTransportOptions) {
  const transport = createStudioCsrfTransport(options);
  const fetchFn = options.fetch;
  return {
    async apiFetch<T>(path: `/api/studio/${string}`, init: StudioApiInit = {}): Promise<StudioClientResult<T>> {
      assertStudioPath(path);
      const method = (init.method ?? 'GET').toUpperCase();
      if (!METHODS.has(method)) throw new TypeError('unsupported apiFetch method');
      if (method === 'GET' && init.json !== undefined) throw new TypeError('GET cannot carry json');
      const body = init.json === undefined ? undefined : JSON.stringify(init.json);
      const send = async (csrf: string | null): Promise<Outcome> => {
        const headers: Record<string, string> = csrf === null ? {} : { 'x-studio-csrf': csrf };
        if (body !== undefined) headers['content-type'] = 'application/json';
        const response = await fetchFn(path, { method, headers, body, credentials: 'same-origin', redirect: 'error', signal: init.signal });
        const parsed: unknown = await response.json().catch((error: unknown) => {
          if (error instanceof SyntaxError) return UNPARSED;
          throw error;
        });
        return adapt(response.status, parsed);
      };
      const outcome = method === 'GET' ? await send(null) : await runCsrfWrite(transport, send);
      return outcome as StudioClientResult<T>;
    },
  };
}
