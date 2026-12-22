import type { HealthProbeDb, HealthProbeFactory } from '../db/studio-db-types.ts';

export type HealthBody = {
  ok: boolean;
  version: string;
  db: 'ok' | 'error';
  migrations: 'ok' | 'pending' | 'unknown';
};

export type HealthResult = { status: 200 | 503; body: HealthBody };

export type HealthCheckInput = {
  probe: HealthProbeFactory;
  expected: readonly string[];
  sha: string | undefined;
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 3000;
const SHA_RE = /^[0-9a-f]{40}$/;
const FAILED: unique symbol = Symbol('health-probe-failed');

let inFlight: Promise<HealthResult> | null = null;

/**
 * Concurrent calls on one instance share the in-progress check. The shared value is the
 * {status, body} pair, never a Response. The slot is cleared when the check settles, so
 * nothing is cached after completion.
 */
export function checkHealth(input: HealthCheckInput): Promise<HealthResult> {
  if (inFlight !== null) return inFlight;
  const run = runCheck(input);
  inFlight = run;
  const clear = (): void => {
    inFlight = null;
  };
  void run.then(clear, clear);
  return run;
}

async function runCheck({
  probe,
  expected,
  sha,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: HealthCheckInput): Promise<HealthResult> {
  const version = versionOf(sha);
  let db: HealthProbeDb;
  try {
    db = await probe();
  } catch {
    return result(version, 'error', 'unknown');
  }
  const pinged = await within(() => db.ping(), timeoutMs);
  if (pinged === FAILED) return result(version, 'error', 'unknown');
  const names = await within(() => db.appliedMigrationNames(), timeoutMs);
  if (names === FAILED) return result(version, 'ok', 'unknown');
  const applied = new Set(names);
  const missing = expected.some((name) => !applied.has(name));
  return result(version, 'ok', missing ? 'pending' : 'ok');
}

function versionOf(sha: string | undefined): string {
  return sha !== undefined && SHA_RE.test(sha) ? sha.slice(0, 7) : 'unknown';
}

function result(
  version: string,
  db: HealthBody['db'],
  migrations: HealthBody['migrations'],
): HealthResult {
  const ok = db === 'ok' && migrations === 'ok';
  return { status: ok ? 200 : 503, body: { ok, version, db, migrations } };
}

async function within<T>(work: () => Promise<T>, timeoutMs: number): Promise<T | typeof FAILED> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof FAILED>((resolve) => {
    timer = setTimeout(() => resolve(FAILED), timeoutMs);
  });
  try {
    const outcome = Promise.resolve()
      .then(work)
      .catch((): typeof FAILED => FAILED);
    return await Promise.race([outcome, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
