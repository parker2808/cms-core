import {
  channelNameSchema,
  moveRouteReasonSchema,
  releaseIdSchema,
} from '../projects/project-validation.ts';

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
  'release.integrity_failed',
  'channel.move',
  'project.create',
  'project.update',
  'project.archive',
  'project.restore',
  'channel.create',
  'channel.policy',
  'channel.delete',
  'settings.change',
  'draft.import',
  'draft.revert',
  'release.restore_to_draft',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const DELIVERY_TOKEN_PREFIX = 'delivery.token.';
// S6 P8 (design section 5): webhook configuration, rotation and test send. Meta is `operation` and `projectId`
// only: never the URL, a secret, a signature or a response.
const DELIVERY_WEBHOOK_PREFIX = 'delivery.webhook.';
const DELIVERY_AUDIT_PREFIXES: readonly string[] = [DELIVERY_TOKEN_PREFIX, DELIVERY_WEBHOOK_PREFIX];
// S6 P9 (design section 6): the owner's resync of one channel's Outbox row. Meta is `operation` and `projectId` only.
const DELIVERY_AUDIT_ACTIONS: readonly string[] = ['delivery.resync'];

function isDeliveryAction(action: string): boolean {
  return DELIVERY_AUDIT_ACTIONS.includes(action) || DELIVERY_AUDIT_PREFIXES.some((prefix) => action.startsWith(prefix));
}

const META_REQUIRED_ACTIONS = new Set<string>([
  'auth.login.denied',
  'member.owner.reset',
  'member.role.change',
  'member.add',
  'project.member.set',
  'project.create',
  'project.update',
  'channel.create',
  'channel.policy',
  'channel.move',
  'channel.delete',
  'release.rollback',
  'settings.change',
  'draft.import',
  'draft.revert',
  'release.restore_to_draft',
]);

/** Project PATCH fields that `project.update` may name. Field names only, never values. */
const PROJECT_UPDATE_FIELDS = new Set<string>(['name', 'note', 'packageVersion', 'imageHosts']);

const CHANNEL_POLICIES = new Set<string>(['latest', 'pinned']);

export function isAuditAction(value: string): value is AuditAction {
  if ((AUDIT_ACTIONS as readonly string[]).includes(value)) return true;
  return isDeliveryAction(value);
}

function assertKnownAction(action: string): void {
  if (isDeliveryAction(action)) return;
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

/** `fields` for project.update: a non-empty comma list of allowlisted field names. */
function requireFieldList(obj: Record<string, unknown>, key: string): void {
  const names = requireString(obj, key).split(',');
  for (const name of names) {
    if (!PROJECT_UPDATE_FIELDS.has(name)) {
      throw new Error(`audit meta field ${key} must be a comma list of project field names`);
    }
  }
}

function optionalPolicy(obj: Record<string, unknown>, key: string): void {
  const v = optionalString(obj, key);
  if (v !== undefined && !CHANNEL_POLICIES.has(v)) {
    throw new Error(`audit meta field ${key} must be latest or pinned when present`);
  }
}

/** Channel name, using the same rule as the channel routes (project validation module). */
function requireChannelName(obj: Record<string, unknown>, key: string): void {
  const v = requireString(obj, key);
  if (!channelNameSchema.safeParse(v).success) {
    throw new Error(`audit meta field ${key} must be a channel name`);
  }
}

/** Release id, using the same rule as the release routes (project validation module). */
function optionalReleaseId(obj: Record<string, unknown>, key: string): void {
  const v = optionalString(obj, key);
  if (v !== undefined && !releaseIdSchema.safeParse(v).success) {
    throw new Error(`audit meta field ${key} must be a release id when present`);
  }
}

/** Required release id for a move or rollback (S3 P11): the release id rule, never free text. */
function requireReleaseId(obj: Record<string, unknown>, key: string): void {
  const v = requireString(obj, key);
  if (!releaseIdSchema.safeParse(v).success) {
    throw new Error(`audit meta field ${key} must be a release id`);
  }
}

/** Move reason for channel.move and release.rollback: the two route reasons only (S3 P11). */
function requireMoveReason(obj: Record<string, unknown>, key: string): void {
  const v = requireString(obj, key);
  if (!moveRouteReasonSchema.safeParse(v).success) {
    throw new Error(`audit meta field ${key} must be manual or rollback`);
  }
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
  if (isDeliveryAction(action)) {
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
      // S5 P7: ids and counts only, never the doc or the notes.
      rejectUnknownKeys(obj, ['releaseId', 'seq', 'itemCount', 'movedChannels']);
      requireReleaseId(obj, 'releaseId');
      requireNumber(obj, 'seq');
      requireNumber(obj, 'itemCount');
      requireNumber(obj, 'movedChannels');
      break;
    case 'release.integrity_failed':
      rejectUnknownKeys(obj, ['seq']);
      requireNumber(obj, 'seq');
      break;
    case 'channel.move':
    case 'release.rollback':
      rejectUnknownKeys(obj, ['channel', 'releaseId', 'reason']);
      requireChannelName(obj, 'channel');
      requireReleaseId(obj, 'releaseId');
      requireMoveReason(obj, 'reason');
      break;
    case 'project.update':
      rejectUnknownKeys(obj, ['fields']);
      requireFieldList(obj, 'fields');
      break;
    case 'project.archive':
    case 'project.restore':
      rejectUnknownKeys(obj, []);
      break;
    case 'project.create':
    case 'channel.create':
    case 'channel.policy':
    case 'channel.delete':
      rejectUnknownKeys(obj, ['channel', 'policy', 'releaseId']);
      requireChannelName(obj, 'channel');
      optionalPolicy(obj, 'policy');
      optionalReleaseId(obj, 'releaseId');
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
    case 'draft.revert':
      rejectUnknownKeys(obj, ['kind', 'scope', 'key']);
      requireString(obj, 'kind');
      requireString(obj, 'scope');
      requireString(obj, 'key');
      break;
    case 'release.restore_to_draft':
      // S5 P12: the restored release's seq and the number of drafts written. Never a document or a name.
      rejectUnknownKeys(obj, ['seq', 'changed']);
      requireNumber(obj, 'seq');
      requireNumber(obj, 'changed');
      break;
    default:
      throw new Error(`unknown audit action: ${action}`);
  }
  assertMetaSize(obj);
  return obj;
}