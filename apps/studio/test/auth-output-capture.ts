import assert from 'node:assert/strict';

export type AuthLogger = {
  error: (code: unknown, metadata?: unknown) => void;
  warn: (code: unknown) => void;
  debug: (code: unknown, metadata?: unknown) => void;
};

export type SentinelBundle = {
  sessionToken: string;
  sessionHash: string;
  authSecret: string;
  githubClientSecret: string;
  githubAccessToken: string;
  githubRefreshToken: string;
  githubIdToken: string;
};

export function buildSentinels(input: {
  sessionToken: string;
  sessionHash: string;
  authSecret: string;
  githubClientSecret: string;
  githubAccessToken: string;
  githubRefreshToken: string;
  githubIdToken: string;
}): SentinelBundle {
  return { ...input };
}

function serializeArg(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export type OutputCapture = {
  install: () => void;
  restore: () => void;
  blob: () => string;
  logger: AuthLogger;
  assertNoSentinelLeak: (sentinels: SentinelBundle) => void;
};

export function createOutputCapture(): OutputCapture {
  const consoleChunks: string[] = [];
  const loggerChunks: string[] = [];

  const originals = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };

  const recordConsole = (label: string, args: unknown[]) => {
    consoleChunks.push(`${label}:${args.map(serializeArg).join(' ')}`);
  };

  const logger: AuthLogger = {
    error(code, metadata) {
      loggerChunks.push(`error:${String(code)}:${serializeArg(metadata)}`);
    },
    warn(code) {
      loggerChunks.push(`warn:${String(code)}`);
    },
    debug(code, metadata) {
      loggerChunks.push(`debug:${String(code)}:${serializeArg(metadata)}`);
    },
  };

  return {
    install() {
      console.log = (...args: unknown[]) => recordConsole('log', args);
      console.info = (...args: unknown[]) => recordConsole('info', args);
      console.warn = (...args: unknown[]) => recordConsole('warn', args);
      console.error = (...args: unknown[]) => recordConsole('error', args);
      console.debug = (...args: unknown[]) => recordConsole('debug', args);
    },
    restore() {
      console.log = originals.log;
      console.info = originals.info;
      console.warn = originals.warn;
      console.error = originals.error;
      console.debug = originals.debug;
    },
    blob() {
      return JSON.stringify({
        console: consoleChunks,
        logger: loggerChunks,
      });
    },
    logger,
    assertNoSentinelLeak(sentinels: SentinelBundle) {
      const blob = this.blob();
      for (const [key, value] of Object.entries(sentinels)) {
        assert.ok(value.length > 0, `sentinel ${key} must be non-empty`);
        assert.ok(
          !blob.includes(value),
          `credential leak (${key}) found in captured output: ${blob.slice(0, 500)}`,
        );
      }
    },
  };
}