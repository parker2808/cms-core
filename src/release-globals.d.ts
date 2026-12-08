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