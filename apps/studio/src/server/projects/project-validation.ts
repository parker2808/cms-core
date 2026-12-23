import { z } from 'zod';

// Pure validation for Part 3 projects and channels (docs/plans/studio-v2/03-project-va-kenh.md).
// No DB, route or Prisma import.

export const PROJECT_KEY_MIN_LENGTH = 3;
export const PROJECT_KEY_MAX_LENGTH = 40;
export const CHANNEL_NAME_MAX_LENGTH = 30;
// P3-R11: enforced by the channel service, not by a schema here.
export const MAX_CHANNELS_PER_PROJECT = 5;
export const IMAGE_HOSTS_MAX = 20;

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

export type ProjectKey = z.infer<typeof projectKeySchema>;
export type ChannelName = z.infer<typeof channelNameSchema>;
export type ChannelPolicy = z.infer<typeof channelPolicySchema>;
export type MoveReason = z.infer<typeof moveReasonSchema>;
export type ImageHosts = z.infer<typeof imageHostsSchema>;
