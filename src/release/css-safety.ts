const UNSAFE_PATTERNS = ['}', ';', '/*', '</style>', 'url(', '@import', '\n', '\r'] as const;

export function assertSafeCssIdentifier(name: string): void {
  if (!/^builder-[a-z0-9-]+$/.test(name)) {
    throw new TokenCssSafetyError('INVALID_NAME', `Unsafe token name: ${name}`);
  }
  for (const pattern of UNSAFE_PATTERNS) {
    if (name.includes(pattern)) {
      throw new TokenCssSafetyError('INVALID_NAME', `Unsafe token name: ${name}`);
    }
  }
}

export function assertSafeCssScalar(fragment: string): void {
  for (const pattern of UNSAFE_PATTERNS) {
    if (fragment.includes(pattern)) {
      throw new TokenCssSafetyError('UNSAFE_VALUE', `Unsafe CSS fragment`);
    }
  }
}

export class TokenCssSafetyError extends Error {
  constructor(
    readonly code: 'INVALID_NAME' | 'UNSAFE_VALUE',
    message: string,
  ) {
    super(message);
    this.name = 'TokenCssSafetyError';
  }
}