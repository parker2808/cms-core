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

function recordStreamChunk(chunks: string[], chunk: unknown, encoding?: unknown) {
  if (typeof chunk === 'string') {
    chunks.push(chunk);
    return;
  }
  if (chunk instanceof Uint8Array) {
    const enc =
      typeof encoding === 'string' && encoding.length > 0
        ? (encoding as BufferEncoding)
        : 'utf8';
    chunks.push(Buffer.from(chunk).toString(enc));
    return;
  }
  if (chunk !== undefined && chunk !== null) {
    chunks.push(String(chunk));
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
  const streamChunks: string[] = [];
  const loggerChunks: string[] = [];
  let installed = false;

  const originals = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
    stdoutWrite: process.stdout.write.bind(process.stdout),
    stderrWrite: process.stderr.write.bind(process.stderr),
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

  const capture = {
    install() {
      if (installed) return;
      installed = true;
      console.log = (...args: unknown[]) => recordConsole('log', args);
      console.info = (...args: unknown[]) => recordConsole('info', args);
      console.warn = (...args: unknown[]) => recordConsole('warn', args);
      console.error = (...args: unknown[]) => recordConsole('error', args);
      console.debug = (...args: unknown[]) => recordConsole('debug', args);
      process.stdout.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
        recordStreamChunk(streamChunks, chunk, encoding);
        return originals.stdoutWrite(chunk as never, encoding as never, cb as never);
      }) as typeof process.stdout.write;
      process.stderr.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
        recordStreamChunk(streamChunks, chunk, encoding);
        return originals.stderrWrite(chunk as never, encoding as never, cb as never);
      }) as typeof process.stderr.write;
    },
    restore() {
      if (!installed) return;
      installed = false;
      console.log = originals.log;
      console.info = originals.info;
      console.warn = originals.warn;
      console.error = originals.error;
      console.debug = originals.debug;
      process.stdout.write = originals.stdoutWrite;
      process.stderr.write = originals.stderrWrite;
    },
    blob() {
      return JSON.stringify({
        console: consoleChunks,
        streams: streamChunks,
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

  return capture;
}

export async function withOutputCapture<T>(
  fn: (capture: OutputCapture) => Promise<T> | T,
): Promise<T> {
  const capture = createOutputCapture();
  capture.install();
  try {
    return await fn(capture);
  } finally {
    capture.restore();
  }
}