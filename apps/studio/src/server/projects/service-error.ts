export const CONFLICT_REASONS = [
  'key_taken',
  'name_taken',
  'limit_reached',
  'stale',
  'busy',
  'project_archived',
  'channel_protected',
  // S6 P8 (design section 5, R1.2 item 1): a second rotation while the previous secret's window is open.
  'rotation_pending',
  // S6 P9: a resync for a channel whose project has no enabled webhook (nothing would be queued).
  'webhook_not_enabled',
] as const;

// S5 P7: the 422 answers of publish. `invalid_body` is a schema failure of the publish input (never a 500).
// S5 P11: `no_release` is the 422 answer of revert when the head names no release.
// S6 P5: `channel_not_found` is the 422 answer of a token create that names a channel the project does not have.
export const VALIDATION_REASONS = [
  'confirm_mismatch',
  'release_not_found',
  'idempotency_mismatch',
  'checks_failed',
  'no_changes',
  'invalid_body',
  'no_release',
  'channel_not_found',
] as const;

export type ConflictReason = (typeof CONFLICT_REASONS)[number];
export type ValidationReason = (typeof VALIDATION_REASONS)[number];
// S6 P8: UNAVAILABLE (503) is a missing or unusable webhook encryption key, with no reason; RATE_LIMITED (429)
// is the test-send limit. Both carry the code only.
export type StudioHandlerErrorCode =
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'VALIDATION_ERROR'
  | 'UNAVAILABLE'
  | 'RATE_LIMITED';

export type StudioHandlerErrorInit =
  | { code: 'NOT_FOUND' | 'FORBIDDEN' | 'UNAVAILABLE' | 'RATE_LIMITED' }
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
