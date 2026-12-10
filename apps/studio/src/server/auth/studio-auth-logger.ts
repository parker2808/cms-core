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

/** Auth.js warning codes (@auth/core 0.41.3) kept for ops identity. */
const ALLOWED_AUTH_WARN_CODES = new Set([
  'csrf-disabled',
  'debug-enabled',
  'env-url-basepath-mismatch',
  'env-url-basepath-redundant',
  'experimental-webauthn',
  'audit-append-failed',
]);

function authCodeFromRaw(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && 'name' in raw) {
    return String((raw as { name: unknown }).name);
  }
  return String(raw);
}

function allowlistedErrorCode(raw: unknown): string {
  const code = authCodeFromRaw(raw);
  return ALLOWED_AUTH_ERROR_CODES.has(code) ? code : 'unknown';
}

function allowlistedWarnCode(raw: unknown): string {
  const code = authCodeFromRaw(raw);
  return ALLOWED_AUTH_WARN_CODES.has(code) ? code : 'unknown';
}

/** Auth.js logger: fixed structured codes only, never payloads (P2-R27). */
export function createStudioAuthLogger(write?: (line: string) => void): LoggerInstance {
  return {
    error(code) {
      writeStructuredLog(
        { level: 'error', event: 'auth.error', code: allowlistedErrorCode(code) },
        write,
      );
    },
    warn(code) {
      writeStructuredLog(
        { level: 'warn', event: 'auth.warn', code: allowlistedWarnCode(code) },
        write,
      );
    },
    debug() {
      /* intentionally silent */
    },
  };
}