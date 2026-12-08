declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(chunk: string): { digest(encoding: 'hex'): string };
  };
  export function createHmac(algorithm: string, secret: string): {
    update(chunk: string): { digest(encoding: 'hex'): string };
  };
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

declare const Buffer: {
  from(data: string, encoding: 'hex'): Uint8Array;
};

interface AbortSignal {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
}

interface AbortController {
  readonly signal: AbortSignal;
  abort(): void;
}

declare const AbortSignal: {
  timeout(milliseconds: number): AbortSignal;
  any?(signals: AbortSignal[]): AbortSignal;
};

declare const AbortController: {
  new (): AbortController;
};