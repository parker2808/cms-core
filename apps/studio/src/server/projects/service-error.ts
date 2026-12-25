export const CONFLICT_REASONS = [
  'key_taken',
  'name_taken',
  'limit_reached',
  'stale',
  'busy',
  'project_archived',
  'channel_protected',
] as const;

// S5 P7: the three 422 answers of publish (new reasons, design section 4).
export const VALIDATION_REASONS = [
  'confirm_mismatch',
  'release_not_found',
  'idempotency_mismatch',
  'checks_failed',
  'no_changes',
] as const;

export type ConflictReason = (typeof CONFLICT_REASONS)[number];
export type ValidationReason = (typeof VALIDATION_REASONS)[number];
export type StudioHandlerErrorCode = 'NOT_FOUND' | 'FORBIDDEN' | 'CONFLICT' | 'VALIDATION_ERROR';

export type StudioHandlerErrorInit =
  | { code: 'NOT_FOUND' | 'FORBIDDEN' }
  | { code: 'CONFLICT'; reason: ConflictReason }
  | { code: 'VALIDATION_ERROR'; reason: ValidationReason };

/** Carries a code and a fixed reason only. Never a message, SQL or values. */
export class StudioHandlerError extends Error {
  readonly code: StudioHandlerErrorCode;
  readonly reason: ConflictReason | ValidationReason | null;

  constructor(init: StudioHandlerErrorInit) {
    super(init.code);
    this.name = 'StudioHandlerError';
    this.code = init.code;
    this.reason = 'reason' in init ? init.reason : null;
  }
}
