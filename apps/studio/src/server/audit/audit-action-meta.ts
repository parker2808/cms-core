export const AUDIT_META_MAX_BYTES = 2048;

/** Known audit actions from Part 2 section 8 plus S2e member status naming. */
export const AUDIT_ACTIONS = [
  'auth.login.ok',
  'auth.login.denied',
  'auth.logout',
  'session.revoke',
  'session.revoke_all',
  'csrf.reject',
  'csrf.refresh',
  'member.add',
  'member.role.change',
  'member.disable',
  'member.enable',
  'member.remove',
  'member.owner.reset',
  'project.member.set',
  'release.publish',
  'release.rollback',
  'channel.move',
  'settings.change',
  'draft.import',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const DELIVERY_TOKEN_PREFIX = 'delivery.token.';

const META_REQUIRED_ACTIONS = new Set<string>([
  'auth.login.denied',
  'member.owner.reset',
  'member.role.change',
  'member.add',
  'project.member.set',
  'settings.change',
  'draft.import',
]);

export function isAuditAction(value: string): value is AuditAction {
  if ((AUDIT_ACTIONS as readonly string[]).includes(value)) return true;
  return value.startsWith(DELIVERY_TOKEN_PREFIX);
}

function assertKnownAction(action: string): void {
  if (action.startsWith(DELIVERY_TOKEN_PREFIX)) return;
  if (!(AUDIT_ACTIONS as readonly string[]).includes(action)) {
    throw new Error(`unknown audit action: ${action}`);
  }
}

function assertPlainObject(value: unknown): Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('audit meta must be a plain object');
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error('audit meta must be a plain object');
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(obj: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new Error(`audit meta has unknown field: ${key}`);
    }
  }
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (typeof v !== 'string' || v.length === 0) {
    throw new Error(`audit meta field ${key} must be a non-empty string`);
  }
  return v;
}

function requireNumber(obj: Record<string, unknown>, key: string): number {
  const v = obj[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`audit meta field ${key} must be a finite number`);
  }
  return v;
}

function optionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') {
    throw new Error(`audit meta field ${key} must be a string when present`);
  }
  return v;
}

function assertMetaSize(meta: unknown): void {
  const bytes = Buffer.byteLength(JSON.stringify(meta ?? null), 'utf8');
  if (bytes > AUDIT_META_MAX_BYTES) {
    throw new Error(`audit meta exceeds ${AUDIT_META_MAX_BYTES} bytes`);
  }
}

function validateDeliveryTokenMeta(obj: Record<string, unknown>): void {
  rejectUnknownKeys(obj, ['operation', 'projectId']);
  requireString(obj, 'operation');
  if (obj.projectId !== undefined) {
    requireString(obj, 'projectId');
  }
}

/** Strict per-action meta validation (P2-R47). */
export function validateAuditMeta(action: string, meta: unknown): Record<string, unknown> | null {
  assertKnownAction(action);

  if (META_REQUIRED_ACTIONS.has(action) && (meta === undefined || meta === null)) {
    throw new Error(`audit meta is required for action ${action}`);
  }

  if (meta === undefined || meta === null) {
    assertMetaSize(null);
    return null;
  }

  const obj = assertPlainObject(meta);
  if (action.startsWith(DELIVERY_TOKEN_PREFIX)) {
    validateDeliveryTokenMeta(obj);
    assertMetaSize(obj);
    return obj;
  }
  switch (action as AuditAction) {
    case 'auth.login.denied':
      rejectUnknownKeys(obj, ['reason']);
      requireString(obj, 'reason');
      break;
    case 'member.owner.reset':
      rejectUnknownKeys(obj, ['disabledOwners']);
      requireNumber(obj, 'disabledOwners');
      break;
    case 'member.disable':
    case 'member.enable':
      rejectUnknownKeys(obj, ['fromRole', 'toRole', 'fromStatus', 'toStatus']);
      optionalString(obj, 'fromRole');
      optionalString(obj, 'toRole');
      optionalString(obj, 'fromStatus');
      optionalString(obj, 'toStatus');
      break;
    case 'member.remove':
      rejectUnknownKeys(obj, []);
      break;
    case 'member.role.change':
      rejectUnknownKeys(obj, ['fromRole', 'toRole']);
      requireString(obj, 'fromRole');
      requireString(obj, 'toRole');
      break;
    case 'member.add':
      rejectUnknownKeys(obj, ['githubId', 'role']);
      requireString(obj, 'githubId');
      requireString(obj, 'role');
      break;
    case 'project.member.set':
      rejectUnknownKeys(obj, ['projectId', 'role']);
      requireString(obj, 'projectId');
      requireString(obj, 'role');
      break;
    case 'session.revoke':
    case 'session.revoke_all':
    case 'csrf.reject':
    case 'csrf.refresh':
    case 'auth.login.ok':
    case 'auth.logout':
      rejectUnknownKeys(obj, []);
      break;
    case 'release.publish':
    case 'release.rollback':
    case 'channel.move':
      rejectUnknownKeys(obj, ['releaseId', 'channel', 'reason']);
      optionalString(obj, 'releaseId');
      optionalString(obj, 'channel');
      optionalString(obj, 'reason');
      break;
    case 'settings.change':
      rejectUnknownKeys(obj, ['key']);
      requireString(obj, 'key');
      break;
    case 'draft.import':
      rejectUnknownKeys(obj, ['acceptedCount', 'ignoredCount']);
      requireNumber(obj, 'acceptedCount');
      requireNumber(obj, 'ignoredCount');
      break;
    default:
      throw new Error(`unknown audit action: ${action}`);
  }
  assertMetaSize(obj);
  return obj;
}