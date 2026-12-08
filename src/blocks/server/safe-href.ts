const DANGEROUS_SCHEME =
  /^(?:javascript|data|vbscript)\s*:/i;

const BIDI_AND_FORMAT_CHARS =
  /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffd]/g;

function stripControlChars(value: string): string {
  let out = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code > 0x1f && code !== 0x7f) out += value[index];
  }
  return out.replace(BIDI_AND_FORMAT_CHARS, '');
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

function prepareSurface(raw: string): string {
  return collapseHrefWhitespace(stripControlChars(decodeHrefEntities(raw.trim())));
}

function decodedForValidation(surface: string): string {
  return collapseHrefWhitespace(tryPercentDecode(surface));
}

function validateHref(decoded: string): boolean {
  if (!decoded) return false;
  if (BIDI_AND_FORMAT_CHARS.test(decoded)) return false;
  const normalized = collapseHrefWhitespace(stripControlChars(decoded));
  if (!normalized) return false;
  if (normalized.startsWith('//') || normalized.startsWith('/\\')) return false;
  if (DANGEROUS_SCHEME.test(normalized)) return false;
  const lower = normalized.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:')
  ) {
    return false;
  }
  if (normalized.startsWith('/')) {
    if (normalized.length === 1 || normalized[1] === '/' || normalized[1] === '\\') return false;
    if (normalized.includes('\\')) return false;
    const pathBody = normalized.slice(1);
    if (/[^\u0020-\u007e]/.test(pathBody)) return false;
    return true;
  }
  if (!lower.startsWith('https:')) return false;
  const httpsMatch = /^https:\/\/[^/?#\s]+/i.exec(normalized);
  if (!httpsMatch) return false;
  const tail = normalized.slice(httpsMatch[0].length);
  const decodedTail = collapseHrefWhitespace(tryPercentDecode(tail));
  if (decodedTail.startsWith('//') || decodedTail.includes('\\')) return false;
  if (/[^\u0020-\u007e]/.test(tail)) return false;
  return true;
}

/** P5-R7: only `https:` or a single leading slash relative path. */
export function normalizeProseHref(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const surface = prepareSurface(raw);
  if (!surface) return null;
  const decoded = decodedForValidation(surface);
  if (!validateHref(decoded)) return null;
  if (surface.startsWith('/')) return surface;
  if (/^https:\/\//i.test(surface)) return surface;
  return null;
}

export function isExternalHttpsHref(href: string): boolean {
  return href.toLowerCase().startsWith('https:');
}