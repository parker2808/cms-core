function parseOklch(input: string): { l: number; c: number; h: number } | undefined {
  const match = /^oklch\(\s*([0-9.]+)(%?)\s+([0-9.]+)\s+([0-9.]+)\s*\)$/i.exec(input.trim());
  if (!match) return undefined;
  let l = Number(match[1]);
  if (match[2] === '%') {
    l /= 100;
  }
  return { l, c: Number(match[3]), h: Number(match[4]) };
}

function oklabToLinearRgb(L: number, a: number, b: number) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  };
}

function linearToSrgb(channel: number): number {
  const clamped = Math.min(1, Math.max(0, channel));
  if (clamped <= 0.0031308) {
    return 12.92 * clamped;
  }
  return 1.055 * clamped ** (1 / 2.4) - 0.055;
}

function toHexByte(channel: number): string {
  return Math.round(linearToSrgb(channel) * 255)
    .toString(16)
    .padStart(2, '0');
}

export function oklchToHex(input: string): string | undefined {
  const parsed = parseOklch(input);
  if (!parsed) return undefined;
  const hueRad = (parsed.h * Math.PI) / 180;
  const a = parsed.c * Math.cos(hueRad);
  const b = parsed.c * Math.sin(hueRad);
  const linear = oklabToLinearRgb(parsed.l, a, b);
  return `#${toHexByte(linear.r)}${toHexByte(linear.g)}${toHexByte(linear.b)}`;
}

export function normalizeHexColor(hex: string): string {
  const normalized = hex.replace('#', '');
  const expanded =
    normalized.length === 3
      ? [...normalized].map((digit) => digit.repeat(2)).join('')
      : normalized.length === 8
        ? normalized.slice(0, 6)
        : normalized;
  return `#${expanded.toLowerCase()}`;
}

export function hexLuminance(hex: string): number {
  const normalized = normalizeHexColor(hex).replace('#', '');
  const rgb = normalized.match(/[\da-f]{2}/gi)?.map((part) => parseInt(part, 16) / 255);
  if (!rgb || rgb.length !== 3) return 0;
  const linear = rgb.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

export function contrastRatioFromHex(foreground: string, background: string): number {
  const values = [hexLuminance(foreground), hexLuminance(background)].sort(
    (left, right) => right - left,
  );
  return ((values[0] ?? 0) + 0.05) / ((values[1] ?? 0) + 0.05);
}

export function colorToContrastHex(value: string): string | undefined {
  if (value.startsWith('#')) {
    return normalizeHexColor(value);
  }
  if (value.toLowerCase().startsWith('oklch(')) {
    return oklchToHex(value);
  }
  return undefined;
}