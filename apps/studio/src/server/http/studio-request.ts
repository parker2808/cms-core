import type { NextRequest } from 'next/server';

export type StudioIncomingRequest = NextRequest | Request;

export function studioRequestUrl(request: StudioIncomingRequest): URL {
  if ('nextUrl' in request) {
    const nextUrl = request.nextUrl;
    if (nextUrl instanceof URL) {
      return nextUrl;
    }
  }
  return new URL(request.url);
}