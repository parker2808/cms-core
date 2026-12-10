import type { LoggerInstance } from '@auth/core/types';

import { writeStructuredLog } from '../structured-log.ts';

const ALLOWED_AUTH_ERROR_CODES = new Set([
  'AdapterError',
  'AccessDenied',
  'CallbackRouteError',
  'ErrorPageLoop',
  'EventError',
  'InvalidCallbackUrl',
  'InvalidCheck',
  'InvalidEndpoints',
  'InvalidProvider',
  'JWTSessionError',
  'MissingAdapter',
  'MissingAdapterMethods',
  'MissingAPIRoute',
  'MissingAuthorize',
  'MissingSecret',
  'OAuthAccountNotLinked',
  'OAuthCallbackError',
  'OAuthProfileParseError',
  'OAuthSignInError',
  'SessionTokenError',
  'SignInError',
  'UnknownAction',
]);

function allowlistedCode(raw: unknown): string {
  const code = typeof raw === 'string' ? raw : raw && typeof raw === 'object' && 'name' in raw
    ? String((raw as { name: unknown }).name)
    : String(raw);
  return ALLOWED_AUTH_ERROR_CODES.has(code) ? code : 'unknown';
}

/** Auth.js logger: fixed structured codes only, never payloads (P2-R27). */
export function createStudioAuthLogger(write?: (line: string) => void): LoggerInstance {
  return {
    error(code) {
      writeStructuredLog({ level: 'error', event: 'auth.error', code: allowlistedCode(code) }, write);
    },
    warn(code) {
      writeStructuredLog({ level: 'warn', event: 'auth.warn', code: allowlistedCode(code) }, write);
    },
    debug() {
      /* intentionally silent */
    },
  };
}