const ALLOWED_INPUT_KEYS = new Set([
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

const OUTPUT_KEY: Record<string, string> = {
  level: 'lvl',
  requestId: 'rid',
};

const IDENTITY_VALUE_FIELDS = new Set(['event', 'rid', 'actor', 'route']);

const REDACTED = '[REDACTED]';

const SENSITIVE_KEY =
  /(?:^|_)(?:token|cookie|secret|password|authorization|connectionstring|connection_string|apikey|api_key)(?:_|$)|^cookie$/i;

const TIME_LIKE = /^\d{1,2}:\d{2}(:\d{2})?$/;

const IPV4 =
  /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]\d|\d)\b/g;

const IPV6_COMPRESSED = /(?:[0-9a-f]{1,4}:){2,}[0-9a-f]{0,4}/gi;

const WHOLE_VALUE_VERSION_ONLY = /^\d+(?:\.\d+){0,2}$/;

function skipEmbeddedIpRedaction(value: string, field?: string): boolean {
  if (field === 'version') return true;
  return WHOLE_VALUE_VERSION_ONLY.test(value);
}

function ipv6FragmentShouldRedact(match: string): boolean {
  if (TIME_LIKE.test(match)) return false;
  if (match.length < 8) return false;
  if (!/(?:[0-9a-f]{1,4}:){2,}[0-9a-f]{0,4}/i.test(match)) return false;
  const colonCount = (match.match(/:/g) ?? []).length;
  if (colonCount < 2) return false;
  if (match.includes('::') && match.replace(/::/g, '').length < 3) return false;
  return true;
}

function redactEmbeddedNetworkAddresses(value: string, field?: string): string {
  if (skipEmbeddedIpRedaction(value, field)) {
    return value;
  }
  IPV4.lastIndex = 0;
  let result = value.replace(IPV4, () => REDACTED);
  for (let pass = 0; pass < 8; pass += 1) {
    IPV6_COMPRESSED.lastIndex = 0;
    const next = result.replace(IPV6_COMPRESSED, (match) =>
      ipv6FragmentShouldRedact(match) ? REDACTED : match,
    );
    if (next === result) break;
    result = next;
  }
  return result;
}

function redactKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

function redactStringValue(value: string, field?: string): unknown {
  if (value.includes('mysql://') || value.includes('postgres://') || value.includes('tidb://')) {
    return REDACTED;
  }
  value = redactEmbeddedNetworkAddresses(value, field);
  if (value.startsWith('Bearer ')) {
    return REDACTED;
  }
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(value)) {
    return REDACTED;
  }
  const skipLongToken = field !== undefined && IDENTITY_VALUE_FIELDS.has(field);
  if (!skipLongToken && /^[A-Za-z0-9._-]{20,}$/.test(value)) {
    return REDACTED;
  }
  if (value.length > 4_096) {
    return REDACTED;
  }
  return value;
}

function redactValue(value: unknown, field?: string): unknown {
  if (typeof value === 'string') {
    return redactStringValue(value, field);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, field));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const childField = OUTPUT_KEY[k] ?? k;
      out[k] = redactKey(k) ? REDACTED : redactValue(v, childField);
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
  const sanitized: Record<string, unknown> = { t: new Date().toISOString() };
  for (const [key, value] of Object.entries(input)) {
    if (!ALLOWED_INPUT_KEYS.has(key)) continue;
    if (redactKey(key)) {
      sanitized[OUTPUT_KEY[key] ?? key] = REDACTED;
      continue;
    }
    const outputKey = OUTPUT_KEY[key] ?? key;
    sanitized[outputKey] = redactValue(value, outputKey);
  }
  if (typeof sanitized.lvl !== 'string' || typeof sanitized.event !== 'string') {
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
