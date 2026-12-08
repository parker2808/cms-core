const DANGEROUS_SCHEME =
  /^(?:javascript|data|vbscript)\s*:/i;

function stripControlChars(value: string): string {
  let out = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code > 0x1f && code !== 0x7f) out += value[index];
  }
  return out;
}

function collapseHrefWhitespace(value: string): string {
  return value.replace(/[\t\n\r\f\v\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+/g, '');
}

function decodeHrefEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&Tab;/gi, '')
    .replace(/&NewLine;/gi, '');
}

function tryPercentDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** P5-R7: only `https:` or a single leading slash relative path. */
export function normalizeProseHref(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let href = collapseHrefWhitespace(stripControlChars(decodeHrefEntities(raw.trim())));
  if (!href) return null;
  href = tryPercentDecode(href);
  href = collapseHrefWhitespace(stripControlChars(href));
  if (href.startsWith('//') || href.startsWith('/\\')) return null;
  if (DANGEROUS_SCHEME.test(href)) return null;
  const lower = href.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
    return null;
  }
  if (href.startsWith('/')) {
    if (href.length === 1 || href[1] === '/' || href[1] === '\\') return null;
    return href;
  }
  if (!lower.startsWith('https:')) return null;
  const httpsMatch = /^https:\/\/[^/?#\s]+/i.exec(href);
  if (!httpsMatch) return null;
  const tail = href.slice(httpsMatch[0].length).replace(/[^\u0020-\u007e]/g, '');
  return httpsMatch[0] + tail;
}

export function isExternalHttpsHref(href: string): boolean {
  return href.toLowerCase().startsWith('https:');
}