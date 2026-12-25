/** Server runtime only: Node fetch + release validation. */
import { readRelease, type ReadReleaseOptions, type ReleaseEnvelope, ReleaseReadError } from './envelope';

export type DeliveryFetchResponse = {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
};

export type DeliveryFetch = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  },
) => Promise<DeliveryFetchResponse>;

export type DeliveryClientOptions = {
  baseUrl: string;
  token: string;
  project: string;
  channel: string;
  packageVersion: string;
  bundledSnapshot: ReleaseEnvelope;
  fetch?: DeliveryFetch;
  /** Per-request ceiling; fresh timeout signal on each get() (default 5000). */
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type DeliverySource = 'network' | 'cache' | 'bundled';

export type DeliveryGetResult = {
  envelope: ReleaseEnvelope;
  source: DeliverySource;
  warnings?: readonly string[];
};

export class DeliveryClientError extends Error {
  constructor(
    readonly code: 'INVALID_SNAPSHOT' | 'NETWORK',
    message: string,
  ) {
    super(message);
    this.name = 'DeliveryClientError';
  }
}

function parseSemverParts(version: string): number[] {
  return version.split('.').map((part) => {
    const value = Number.parseInt(part, 10);
    return Number.isFinite(value) ? value : 0;
  });
}

export function isMinPackageGreater(minPackage: string, packageVersion: string): boolean {
  const left = parseSemverParts(minPackage);
  const right = parseSemverParts(packageVersion);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta > 0) return true;
    if (delta < 0) return false;
  }
  return false;
}

function readOptionsFrom(
  lastGood: ReleaseEnvelope | undefined,
  bundled: ReleaseEnvelope,
): ReadReleaseOptions {
  const anchor = lastGood ?? bundled;
  return {
    lastSeenSeq: anchor.release.seq,
    lastSeenChannelRevision: anchor.channelRevision,
  };
}

function validateBundled(snapshot: ReleaseEnvelope): ReleaseEnvelope {
  try {
    return readRelease(snapshot);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid bundled snapshot';
    throw new DeliveryClientError('INVALID_SNAPSHOT', message);
  }
}

function fallback(
  lastGood: ReleaseEnvelope | undefined,
  bundled: ReleaseEnvelope,
  warnings: string[],
): DeliveryGetResult {
  if (lastGood) {
    return { envelope: lastGood, source: 'cache', warnings: warnings.length ? warnings : undefined };
  }
  return { envelope: bundled, source: 'bundled', warnings: warnings.length ? warnings : undefined };
}

function buildUrl(options: DeliveryClientOptions): string {
  const base = options.baseUrl.replace(/\/$/, '');
  return `${base}/api/delivery/v1/${encodeURIComponent(options.project)}/${encodeURIComponent(options.channel)}`;
}

function authHeaders(options: DeliveryClientOptions, etag: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.token}`,
    'X-CMS-Package': options.packageVersion,
    Accept: 'application/json',
  };
  if (etag) headers['If-None-Match'] = etag;
  return headers;
}

function sanitizeClientMessage(message: string, token: string): string {
  if (token.length > 0 && message.includes(token)) {
    return 'network failure';
  }
  return message;
}

function resolveFetch(custom?: DeliveryFetch): DeliveryFetch {
  if (custom) return custom;
  const candidate = (globalThis as { fetch?: DeliveryFetch }).fetch;
  if (!candidate) {
    throw new DeliveryClientError('NETWORK', 'fetch is not available; inject fetch in options');
  }
  return candidate;
}

function mergeAbortSignals(timeoutMs: number, caller?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!caller || caller.aborted) {
    return timeoutSignal;
  }
  const anyFn = (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === 'function') {
    return anyFn([timeoutSignal, caller]);
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  timeoutSignal.addEventListener('abort', abort, { once: true });
  caller.addEventListener('abort', abort, { once: true });
  return controller.signal;
}

function statusFallbackWarning(status: number): string | undefined {
  if (status === 401) return 'delivery unauthorized (401), using fallback snapshot';
  if (status === 404) return 'delivery not found (404), using fallback snapshot';
  return undefined;
}

export function createDeliveryClient(options: DeliveryClientOptions): {
  get(): Promise<DeliveryGetResult>;
} {
  const http = resolveFetch(options.fetch);
  const bundled = validateBundled(options.bundledSnapshot);
  const timeoutMs = options.timeoutMs ?? 5000;
  let lastGood: ReleaseEnvelope | undefined;
  let etag: string | undefined;

  return {
    async get(): Promise<DeliveryGetResult> {
      const warnings: string[] = [];
      let response: DeliveryFetchResponse;
      const requestSignal = mergeAbortSignals(timeoutMs, options.signal);
      try {
        response = await http(buildUrl(options), {
          method: 'GET',
          headers: authHeaders(options, etag),
          signal: requestSignal,
        });
      } catch (error) {
        const message = sanitizeClientMessage(
          error instanceof Error ? error.message : 'network failure',
          options.token,
        );
        return fallback(lastGood, bundled, [...warnings, message]);
      }

      if (response.status === 304) {
        if (lastGood) return { envelope: lastGood, source: 'cache' };
        return { envelope: bundled, source: 'bundled' };
      }

      const statusWarning = statusFallbackWarning(response.status);
      if (statusWarning) {
        warnings.push(statusWarning);
      }

      if (response.status === 401 || response.status === 404) {
        return fallback(lastGood, bundled, warnings);
      }

      if (response.status >= 500) {
        return fallback(lastGood, bundled, warnings);
      }

      if (!response.ok) {
        return fallback(lastGood, bundled, warnings);
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        const message = sanitizeClientMessage(
          error instanceof Error ? error.message : 'invalid json',
          options.token,
        );
        return fallback(lastGood, bundled, [...warnings, message]);
      }

      let envelope: ReleaseEnvelope;
      try {
        envelope = readRelease(body, readOptionsFrom(lastGood, bundled));
      } catch (error) {
        const message =
          error instanceof ReleaseReadError || error instanceof Error
            ? error.message
            : 'release validation failed';
        return fallback(
          lastGood,
          bundled,
          [...warnings, sanitizeClientMessage(message, options.token)],
        );
      }

      if (envelope.project !== options.project || envelope.channel !== options.channel) {
        return fallback(lastGood, bundled, [
          ...warnings,
          'release project or channel does not match the client options',
        ]);
      }

      if (isMinPackageGreater(envelope.release.minPackage, options.packageVersion)) {
        warnings.push(
          `release minPackage ${envelope.release.minPackage} exceeds client ${options.packageVersion}`,
        );
        return fallback(lastGood, bundled, warnings);
      }

      const nextEtag = response.headers.get('etag') ?? response.headers.get('ETag') ?? undefined;
      if (nextEtag) etag = nextEtag;
      lastGood = envelope;
      return { envelope, source: 'network', warnings: warnings.length ? warnings : undefined };
    },
  };
}