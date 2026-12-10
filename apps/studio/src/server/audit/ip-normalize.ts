/**
 * Normalize client IP before HMAC (P2-R53). Canonical IPv4; IPv6 truncated to /64 prefix.
 * Rejects invalid addresses, leading-zero IPv4 octets, and ip:port forms.
 */
export function normalizeIpForAudit(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.includes(':') && trimmed.includes('.')) {
    const mapped = tryIpv4MappedIpv6(trimmed);
    if (mapped !== undefined) {
      return mapped;
    }
  }

  if (trimmed.includes(':')) {
    if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(trimmed)) {
      return null;
    }
    if (trimmed === ':::' || /^:::/.test(trimmed) || /:::$/.test(trimmed) || /\d:::/.test(trimmed)) {
      return null;
    }
    return normalizeIpv6(trimmed);
  }

  if (trimmed.includes('/')) {
    return null;
  }

  return parseCanonicalIpv4(trimmed);
}

function parseCanonicalIpv4(value: string): string | null {
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(value)) {
    return null;
  }
  const parts = value.split('.');
  const octets: number[] = [];
  for (const part of parts) {
    if (part.length > 1 && part.startsWith('0')) {
      return null;
    }
    const n = Number(part);
    if (!Number.isInteger(n) || n > 255) {
      return null;
    }
    octets.push(n);
  }
  return octets.join('.');
}

/** Returns null when mapped but invalid, undefined when not IPv4-mapped. */
function tryIpv4MappedIpv6(value: string): string | null | undefined {
  const lower = value.toLowerCase();
  const tailMatch = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(lower);
  if (tailMatch) {
    return parseCanonicalIpv4(tailMatch[1]!);
  }
  if (lower.includes('.')) {
    return null;
  }
  return undefined;
}

function normalizeIpv6(ip: string): string | null {
  const lower = ip.toLowerCase();
  if ((lower.match(/::/g) ?? []).length > 1) {
    return null;
  }

  const parts = expandIpv6(lower);
  if (!parts) return null;
  const prefix = parts.slice(0, 4).join(':');
  return `${prefix}::`;
}

function expandIpv6(ip: string): string[] | null {
  const lower = ip.toLowerCase();
  if (lower.includes('::')) {
    const [head, tail] = lower.split('::');
    const headParts = head ? head.split(':').filter((p) => p.length > 0) : [];
    const tailParts = tail ? tail.split(':').filter((p) => p.length > 0) : [];
    if (!headParts.every(isIpv6Hextet) || !tailParts.every(isIpv6Hextet)) {
      return null;
    }
    const missing = 8 - headParts.length - tailParts.length;
    if (missing < 0) return null;
    const full = [...headParts, ...Array(missing).fill('0'), ...tailParts];
    if (full.length !== 8) return null;
    return full.map((p) => p.padStart(4, '0'));
  }
  const split = lower.split(':');
  if (split.length !== 8) return null;
  if (!split.every(isIpv6Hextet)) return null;
  return split.map((p) => p.padStart(4, '0'));
}

function isIpv6Hextet(part: string): boolean {
  return /^[0-9a-f]{1,4}$/.test(part);
}