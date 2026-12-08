export const UNSAFE_PATTERNS = ['}', ';', '/*', '</style>', 'url(', '@import', '\n', '\r'] as const;

export function containsUnsafeCssFragment(fragment: string): boolean {
  const lower = fragment.toLowerCase();
  if (lower.includes('<')) {
    return true;
  }
  for (const pattern of UNSAFE_PATTERNS) {
    if (lower.includes(pattern.toLowerCase())) {
      return true;
    }
  }
  return false;
}

export function assertSafeCssIdentifier(name: string): void {
  if (!/^builder-[a-z0-9-]+$/.test(name)) {
    throw new TokenCssSafetyError('INVALID_NAME', `Unsafe token name: ${name}`);
  }
  if (containsUnsafeCssFragment(name)) {
    throw new TokenCssSafetyError('INVALID_NAME', `Unsafe token name: ${name}`);
  }
}

export function assertSafeCssScalar(fragment: string): void {
  if (containsUnsafeCssFragment(fragment)) {
    throw new TokenCssSafetyError('UNSAFE_VALUE', 'Unsafe CSS fragment');
  }
}

export class TokenCssSafetyError extends Error {
  constructor(
    readonly code: 'INVALID_NAME' | 'UNSAFE_VALUE' | 'UNSUPPORTED_SCALAR',
    message: string,
  ) {
    super(message);
    this.name = 'TokenCssSafetyError';
  }
}