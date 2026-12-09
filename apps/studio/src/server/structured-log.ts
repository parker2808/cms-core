const ALLOWED_LOG_KEYS = new Set([
  'ts',
  'level',
  'event',
  'requestId',
  'route',
  'actor',
  'project',
  'ms',
  'status',
  'code',
]);

const REDACTED = '[REDACTED]';

const SENSITIVE_KEY =
  /(?:^|_)(?:token|cookie|secret|password|authorization|connectionstring|connection_string|apikey|api_key)(?:_|$)|^cookie$/i;

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const IPV6 = /(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}/i;

function redactKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

function redactValue(value: unknown): unknown {
  if (typeof value === 'string') {
    if (value.includes('mysql://') || value.includes('postgres://') || value.includes('tidb://')) {
      return REDACTED;
    }
    if (IPV4.test(value) || IPV6.test(value)) {
      return REDACTED;
    }
    if (/^(?:Bearer\s+)?[A-Za-z0-9._-]{20,}$/.test(value)) {
      return REDACTED;
    }
    if (value.length > 4_096) {
      return REDACTED;
    }
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactKey(k) ? REDACTED : redactValue(v);
    }
    return out;
  }
  return value;
}

export type StructuredLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type StructuredLogInput = {
  level: StructuredLogLevel;
  event: string;
  requestId?: string;
  route?: string;
  actor?: string;
  project?: string;
  ms?: number;
  status?: number;
  code?: string | null;
};

export function formatStructuredLogLine(
  input: StructuredLogInput & Record<string, unknown>,
): string {
  const ts = new Date().toISOString();
  const sanitized: Record<string, unknown> = { ts };
  for (const [key, value] of Object.entries(input)) {
    if (!ALLOWED_LOG_KEYS.has(key)) continue;
    if (redactKey(key)) {
      sanitized[key] = REDACTED;
      continue;
    }
    sanitized[key] = redactValue(value);
  }
  if (typeof sanitized.level !== 'string' || typeof sanitized.event !== 'string') {
    throw new Error('structured log requires level and event');
  }
  return `${JSON.stringify(sanitized)}\n`;
}

export function writeStructuredLog(
  input: StructuredLogInput & Record<string, unknown>,
  write: (line: string) => void = (line) => process.stdout.write(line),
): void {
  write(formatStructuredLogLine(input));
}