/**
 * Normalize client IP before HMAC (P2-R53). IPv4 as-is; IPv6 truncated to /64 prefix.
 */
export function normalizeIpForAudit(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.includes('.')) {
    if (!/^[\d.]+$/.test(trimmed) || trimmed.split('.').length !== 4) {
      return null;
    }
    return trimmed;
  }

  if (!trimmed.includes(':')) {
    return null;
  }

  const parts = expandIpv6(trimmed);
  if (!parts) return null;
  const prefix = parts.slice(0, 4).join(':');
  return `${prefix}::`;
}

function expandIpv6(ip: string): string[] | null {
  const lower = ip.toLowerCase();
  if (lower.includes('::')) {
    const [head, tail] = lower.split('::');
    const headParts = head ? head.split(':').filter(Boolean) : [];
    const tailParts = tail ? tail.split(':').filter(Boolean) : [];
    const missing = 8 - headParts.length - tailParts.length;
    if (missing < 0) return null;
    const full = [...headParts, ...Array(missing).fill('0'), ...tailParts];
    if (full.length !== 8) return null;
    return full.map((p) => p.padStart(4, '0'));
  }
  const split = lower.split(':');
  if (split.length !== 8) return null;
  return split.map((p) => p.padStart(4, '0'));
}