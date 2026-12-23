import { z } from 'zod';

// Pure validation for Part 3 projects and channels (docs/plans/studio-v2/03-project-va-kenh.md).
// No DB, route or Prisma import.

export const PROJECT_KEY_MIN_LENGTH = 3;
export const PROJECT_KEY_MAX_LENGTH = 40;
export const CHANNEL_NAME_MAX_LENGTH = 30;
// P3-R11: enforced by the channel service, not by a schema here.
export const MAX_CHANNELS_PER_PROJECT = 5;
export const IMAGE_HOSTS_MAX = 20;
// P3-R3 display name and note; Part 3 §6 packageVersion VarChar(40).
export const PROJECT_NAME_MAX_LENGTH = 80;
export const PROJECT_NOTE_MAX_LENGTH = 300;
export const PACKAGE_VERSION_MAX_LENGTH = 40;
// Release ids belong to Part 8 and are not defined yet: conservative charset and length here.
export const RELEASE_ID_MAX_LENGTH = 64;
// Channel.revision is a Prisma Int (32-bit signed); the largest value the column can hold.
export const REVISION_MAX = 2 ** 31 - 1;

// P3-R2
export const RESERVED_PROJECT_KEYS = [
  'shared',
  'studio',
  'api',
  'preview',
  'delivery',
  'new',
  'admin',
  'settings',
] as const;

// P3-R1 starts with a letter. Stricter than spec: no trailing or doubled hyphen.
const PROJECT_KEY_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
// P3-R11 slug. Stricter than spec: at least one character, no leading, trailing or doubled hyphen.
const CHANNEL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Lowercase labels joined by dots, at least two labels: no scheme, port, path, query or wildcard.
const HOSTNAME_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// Final label all decimal or 0x-hex: rejects IPv4 in dotted, short and inet_aton forms (Part 3 §10).
const NUMERIC_TLD_RE = /^(?:\d+|0x[0-9a-f]*)$/;
const RELEASE_ID_RE = /^[A-Za-z0-9_-]+$/;

const RESERVED_KEY_SET: ReadonlySet<string> = new Set(RESERVED_PROJECT_KEYS);

export const projectKeySchema = z
  .string()
  .min(PROJECT_KEY_MIN_LENGTH)
  .max(PROJECT_KEY_MAX_LENGTH)
  .regex(PROJECT_KEY_RE, 'Key: lowercase letters, digits and single hyphens; starts with a letter')
  .refine((key) => !RESERVED_KEY_SET.has(key), 'Key is reserved');

export const channelNameSchema = z
  .string()
  .min(1)
  .max(CHANNEL_NAME_MAX_LENGTH)
  .regex(CHANNEL_NAME_RE, 'Channel name: lowercase letters, digits and single hyphens');

export const channelPolicySchema = z.enum(['latest', 'pinned']);

// P3-R15
export const moveReasonSchema = z.enum(['create', 'publish', 'manual', 'rollback', 'policy']);

export const imageHostSchema = z
  .string()
  .max(253)
  .regex(HOSTNAME_RE, 'Image host: lowercase hostname without scheme, port, path or wildcard')
  .refine(
    (host) => !NUMERIC_TLD_RE.test(host.slice(host.lastIndexOf('.') + 1)),
    'Image host: IP literals are not allowed',
  );

export const imageHostsSchema = z.array(imageHostSchema).max(IMAGE_HOSTS_MAX);

export const projectNameSchema = z.string().min(1).max(PROJECT_NAME_MAX_LENGTH);
export const projectNoteSchema = z.string().max(PROJECT_NOTE_MAX_LENGTH);
export const packageVersionSchema = z.string().min(1).max(PACKAGE_VERSION_MAX_LENGTH);
export const releaseIdSchema = z
  .string()
  .min(1)
  .max(RELEASE_ID_MAX_LENGTH)
  .regex(RELEASE_ID_RE, 'Release id: letters, digits, hyphen and underscore');
export const expectedRevisionSchema = z.number().int().positive().max(REVISION_MAX);

// Only manual and rollback reach a move route. create, publish and policy write ChannelMove rows
// from their own services and are rejected here.
export const moveRouteReasonSchema = z.enum(['manual', 'rollback']);

// Route bodies. Every object is strict, so unknown keys are rejected (PATCH rejects key and status).
export const projectCreateBodySchema = z
  .object({
    key: projectKeySchema,
    name: projectNameSchema,
    note: projectNoteSchema.optional(),
    packageVersion: packageVersionSchema.optional(),
  })
  .strict();

// imageHosts is set here only; create writes []. Empty PATCH bodies are rejected.
export const projectUpdateBodySchema = z
  .object({
    name: projectNameSchema.optional(),
    note: projectNoteSchema.nullable().optional(),
    packageVersion: packageVersionSchema.nullable().optional(),
    imageHosts: imageHostsSchema.optional(),
  })
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Update needs at least one field',
  });

export const projectArchiveBodySchema = z.object({ confirmKey: projectKeySchema }).strict();

export const projectRestoreBodySchema = z.object({}).strict();

export const channelCreateBodySchema = z
  .object({ name: channelNameSchema, policy: channelPolicySchema })
  .strict();

export const channelDeleteBodySchema = z.object({ confirmName: channelNameSchema }).strict();

export const channelPolicyBodySchema = z
  .object({ policy: channelPolicySchema, expectedRevision: expectedRevisionSchema })
  .strict();

export const channelMoveBodySchema = z
  .object({
    toReleaseId: releaseIdSchema,
    reason: moveRouteReasonSchema,
    expectedRevision: expectedRevisionSchema,
  })
  .strict();

export type MoveAction = 'channel.move' | 'release.rollback';

// Part 3 §5: a rollback move is release.rollback; a manual move is channel.move.
export function moveActionForReason(reason: MoveRouteReason): MoveAction {
  switch (reason) {
    case 'rollback':
      return 'release.rollback';
    case 'manual':
      return 'channel.move';
    default:
      throw new Error(`Unknown move reason: ${String(reason)}`);
  }
}

export type ProjectKey = z.infer<typeof projectKeySchema>;
export type ChannelName = z.infer<typeof channelNameSchema>;
export type ChannelPolicy = z.infer<typeof channelPolicySchema>;
export type MoveReason = z.infer<typeof moveReasonSchema>;
export type MoveRouteReason = z.infer<typeof moveRouteReasonSchema>;
export type ImageHosts = z.infer<typeof imageHostsSchema>;
