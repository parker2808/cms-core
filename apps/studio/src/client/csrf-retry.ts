export type RefreshOutcome =
  | { ok: true; token?: string }
  | { ok: false; reason: 'session_revoked' | 'unavailable' | 'invalid_response' };

export type RefreshFailureReason = Exclude<RefreshOutcome, { ok: true }>['reason'];

export function createCsrfRefresher(deps: {
  requestRefresh: () =>
    | Promise<{ status: number; body: unknown }>
    | { status: number; body: unknown };
  onToken: (token: string) => void;
}): { refresh: () => Promise<RefreshOutcome> } {
  let inflight: Promise<RefreshOutcome> | null = null;

  const refresh = (): Promise<RefreshOutcome> => {
    if (inflight !== null) {
      return inflight;
    }
    const p = run();
    inflight = p;
    void p.finally(() => {
      if (inflight === p) {
        inflight = null;
      }
    });
    return p;
  };

  async function run(): Promise<RefreshOutcome> {
    try {
      const { status, body } = await Promise.resolve(deps.requestRefresh());
      if (status === 401) {
        return { ok: false, reason: 'session_revoked' };
      }
      if (status !== 200) {
        return { ok: false, reason: 'unavailable' };
      }
      try {
        if (typeof body !== 'object' || body === null || Array.isArray(body)) {
          return { ok: false, reason: 'invalid_response' };
        }
        const token = (body as { token?: unknown }).token;
        if (typeof token !== 'string' || token.length === 0) {
          return { ok: false, reason: 'invalid_response' };
        }
        deps.onToken(token);
        return { ok: true };
      } catch {
        return { ok: false, reason: 'unavailable' };
      }
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  }

  return { refresh };
}

export function isCsrfInvalidResult(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as { ok?: unknown; error?: unknown };
  if (record.ok !== false) {
    return false;
  }
  if (typeof record.error !== 'object' || record.error === null) {
    return false;
  }
  return (record.error as { code?: unknown }).code === 'CSRF_INVALID';
}

/** getToken and refresh are trusted not to throw; a throw propagates. */
export async function runWithCsrfRetry(deps: {
  call: (token: string) => Promise<unknown>;
  getToken: () => string;
  refresh: () => Promise<RefreshOutcome>;
}): Promise<{
  result: unknown;
  retried: boolean;
  refreshFailure?: RefreshFailureReason;
}> {
  const used = deps.getToken();
  const first = await deps.call(used);
  if (!isCsrfInvalidResult(first)) {
    return { result: first, retried: false };
  }
  if (deps.getToken() !== used) {
    const second = await deps.call(deps.getToken());
    return { result: second, retried: true };
  }
  const outcome = await deps.refresh();
  if (!outcome.ok) {
    return { result: first, retried: false, refreshFailure: outcome.reason };
  }
  const second = await deps.call(deps.getToken());
  return { result: second, retried: true };
}