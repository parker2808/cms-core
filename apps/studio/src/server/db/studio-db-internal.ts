import type { PrismaClient } from '../../generated/prisma/client.ts';

const STUDIO_DB_INTERNAL = Symbol('studioDbInternal');

export type StudioDbInternal = {
  client: PrismaClient;
};

export function attachStudioDbInternal(
  target: object,
  internal: StudioDbInternal,
): void {
  Object.defineProperty(target, STUDIO_DB_INTERNAL, {
    value: internal,
    enumerable: false,
    configurable: false,
    writable: false,
  });
}

export function readStudioDbInternal(target: object): StudioDbInternal {
  const internal = (target as Record<symbol, StudioDbInternal | undefined>)[
    STUDIO_DB_INTERNAL
  ];
  if (!internal) {
    throw new Error('StudioDb internal client missing');
  }
  return internal;
}