import assert from 'node:assert/strict';
import { test } from 'node:test';

import { STUDIO_ACTIONS } from '../src/server/auth/policy.ts';
import { assertStrictRouteInputSchema } from '../src/server/http/strict-input-schema.ts';
import {
  CHANNEL_NAME_MAX_LENGTH,
  channelCreateBodySchema,
  channelDeleteBodySchema,
  channelMoveBodySchema,
  channelNameSchema,
  channelPolicyBodySchema,
  channelPolicySchema,
  IMAGE_HOSTS_MAX,
  imageHostSchema,
  imageHostsSchema,
  moveActionForReason,
  moveReasonSchema,
  moveRouteReasonSchema,
  PACKAGE_VERSION_MAX_LENGTH,
  packageVersionSchema,
  PROJECT_KEY_MAX_LENGTH,
  PROJECT_KEY_MIN_LENGTH,
  PROJECT_NAME_MAX_LENGTH,
  PROJECT_NOTE_MAX_LENGTH,
  projectArchiveBodySchema,
  projectCreateBodySchema,
  projectKeySchema,
  projectNameSchema,
  projectNoteSchema,
  projectRestoreBodySchema,
  projectUpdateBodySchema,
  RESERVED_PROJECT_KEYS,
  REVISION_MAX,
} from '../src/server/projects/project-validation.ts';

function accepts(schema: { safeParse: (v: unknown) => { success: boolean } }, values: unknown[]) {
  for (const value of values) {
    assert.equal(schema.safeParse(value).success, true, `expected accept: ${JSON.stringify(value)}`);
  }
}

function rejects(schema: { safeParse: (v: unknown) => { success: boolean } }, values: unknown[]) {
  for (const value of values) {
    assert.equal(schema.safeParse(value).success, false, `expected reject: ${JSON.stringify(value)}`);
  }
}

test('project key length bounds are 3 to 40 (P3-R1)', () => {
  assert.equal(PROJECT_KEY_MIN_LENGTH, 3);
  assert.equal(PROJECT_KEY_MAX_LENGTH, 40);
  rejects(projectKeySchema, ['ab', 'a'.repeat(41)]);
  accepts(projectKeySchema, ['abc', 'a'.repeat(40)]);
});

test('project key must start with a letter and use single hyphens (P3-R1)', () => {
  rejects(projectKeySchema, ['1site', '9-lives', '-site', 'site-', 'my--site', 'my_site', 'my.site']);
  accepts(projectKeySchema, ['lil-p', 'my-site-2', 'site2024']);
});

test('project key rejects uppercase, spaces, unicode, trailing newline and non-strings', () => {
  rejects(projectKeySchema, ['Site', 'my site', 'sité', 'mysite\n', ' mysite', 123, null]);
});

test('every reserved project key is rejected, exact match only (P3-R2)', () => {
  assert.deepEqual(
    [...RESERVED_PROJECT_KEYS],
    ['shared', 'studio', 'api', 'preview', 'delivery', 'new', 'admin', 'settings'],
  );
  rejects(projectKeySchema, [...RESERVED_PROJECT_KEYS]);
  accepts(projectKeySchema, ['sharedx', 'newsite', 'api-2']);
});

test('channel name is a lowercase slug of at most 30 characters (P3-R11)', () => {
  assert.equal(CHANNEL_NAME_MAX_LENGTH, 30);
  accepts(channelNameSchema, ['production', 'staging', 'a', 'a'.repeat(30)]);
  rejects(channelNameSchema, ['', 'a'.repeat(31), 'Prod', 'my channel', '-stage', 'stage-', 'a--b', 'sá']);
  rejects(channelNameSchema, ['staging\n', 42]);
});

test('channel policy and move reason are closed enums (P3-R12, P3-R15)', () => {
  accepts(channelPolicySchema, ['latest', 'pinned']);
  rejects(channelPolicySchema, ['Latest', 'pinned ', 'candidate', '']);
  accepts(moveReasonSchema, ['create', 'publish', 'manual', 'rollback', 'policy']);
  rejects(moveReasonSchema, ['delete', 'Publish', '']);
});

test('image host accepts lowercase hostnames', () => {
  accepts(imageHostSchema, ['cdn.example.com', 'images.lil-p.dev', 'a1.b2.io']);
});

test('image host rejects scheme, port, path, query, wildcard and trailing dot', () => {
  rejects(imageHostSchema, [
    'https://cdn.example.com',
    'cdn.example.com:443',
    'cdn.example.com/img',
    'cdn.example.com?x=1',
    '*.example.com',
    'cdn.example.com.',
    'Cdn.example.com',
    'localhost',
    '',
    'exa mple.com',
    '例え.jp',
  ]);
});

test('image host rejects IPv4 literals in dotted, short and hex forms (IP-literal rule)', () => {
  rejects(imageHostSchema, ['127.0.0.1', '10.0.0.1', '1.2.3', '127.1', '0x7f.0.0.1', '0x7f.0.0.0x1']);
});

test('image host rejects a bare 0x final label (hex IPv4 tail)', () => {
  rejects(imageHostSchema, ['1.0x', 'cdn.0x']);
});

test('image host rejects a host over 253 characters (all labels valid)', () => {
  // Four 63-character labels plus "io": 258 characters, every label within the 63 limit.
  const long = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.io`;
  assert.equal(long.length, 258);
  rejects(imageHostSchema, [long]);
});

test('image host rejects a label of 64 characters', () => {
  rejects(imageHostSchema, [`${'a'.repeat(64)}.example.com`]);
  accepts(imageHostSchema, [`${'a'.repeat(63)}.example.com`]);
});

test('image host rejects IPv6 literals, plain and bracketed (IP-literal rule)', () => {
  rejects(imageHostSchema, ['::1', '2001:db8::1', '[::1]', '[2001:db8::1]']);
});

test('image hosts list holds at most 20 entries (Part 3 §9 and §10)', () => {
  assert.equal(IMAGE_HOSTS_MAX, 20);
  const twenty = Array.from({ length: 20 }, (_, i) => `h${i}.example.com`);
  const twentyOne = [...twenty, 'h20.example.com'];
  accepts(imageHostsSchema, [twenty]);
  rejects(imageHostsSchema, [twentyOne]);
  rejects(imageHostsSchema, [[...twenty.slice(0, 19), '127.0.0.1']]);
});

const KEY = 'lil-p';

test('project name is 1 to 80 characters (P3-R3)', () => {
  assert.equal(PROJECT_NAME_MAX_LENGTH, 80);
  accepts(projectNameSchema, ['L', 'a'.repeat(80)]);
  rejects(projectNameSchema, ['', 'a'.repeat(81), 42, null]);
});

test('project note is at most 300 characters (P3-R3)', () => {
  assert.equal(PROJECT_NOTE_MAX_LENGTH, 300);
  accepts(projectNoteSchema, ['', 'a'.repeat(300)]);
  rejects(projectNoteSchema, ['a'.repeat(301), 1]);
});

test('packageVersion is 1 to 40 characters (Part 3 §6)', () => {
  assert.equal(PACKAGE_VERSION_MAX_LENGTH, 40);
  accepts(packageVersionSchema, ['v0.1.0', 'a'.repeat(40)]);
  rejects(packageVersionSchema, ['', 'a'.repeat(41)]);
});

test('every route body schema is strict and passes assertStrictRouteInputSchema', () => {
  const bodies: Record<string, Parameters<typeof assertStrictRouteInputSchema>[0]> = {
    'project.create.body': projectCreateBodySchema,
    'project.update.body': projectUpdateBodySchema,
    'project.archive.body': projectArchiveBodySchema,
    'project.restore.body': projectRestoreBodySchema,
    'channel.create.body': channelCreateBodySchema,
    'channel.delete.body': channelDeleteBodySchema,
    'channel.policy.body': channelPolicyBodySchema,
    'channel.move.body': channelMoveBodySchema,
  };
  for (const [label, schema] of Object.entries(bodies)) {
    assert.doesNotThrow(() => assertStrictRouteInputSchema(schema, label), label);
  }
});

test('project create: key and name required, note and packageVersion optional, extras rejected', () => {
  accepts(projectCreateBodySchema, [
    { key: KEY, name: 'Lil P' },
    { key: KEY, name: 'Lil P', note: '', packageVersion: 'v0.1.0' },
  ]);
  rejects(projectCreateBodySchema, [
    { name: 'Lil P' },
    { key: KEY },
    { key: 'shared', name: 'Lil P' },
    { key: KEY, name: 'a'.repeat(81) },
    { key: KEY, name: 'Lil P', note: 'a'.repeat(301) },
    { key: KEY, name: 'Lil P', packageVersion: 'a'.repeat(41) },
    { key: KEY, name: 'Lil P', status: 'archived' },
    { key: KEY, name: 'Lil P', imageHosts: [] },
    { key: KEY, name: 'Lil P', extra: true },
    null,
  ]);
});

test('project PATCH: name, note, packageVersion, imageHosts only; rejects key and status (P3-T3)', () => {
  accepts(projectUpdateBodySchema, [
    { name: 'Lil P' },
    { note: null },
    { packageVersion: null },
    { imageHosts: ['cdn.example.com'] },
    { name: 'Lil P', note: 'x', packageVersion: 'v0.1.0', imageHosts: [] },
  ]);
  rejects(projectUpdateBodySchema, [
    {},
    { key: 'other-key' },
    { status: 'archived' },
    { name: 'Lil P', key: KEY },
    { name: 'Lil P', status: 'active' },
    { name: 'Lil P', releaseId: 'r1' },
    { name: 'a'.repeat(81) },
    { note: 'a'.repeat(301) },
    { packageVersion: '' },
    { name: null },
    { imageHosts: ['127.0.0.1'] },
    { imageHosts: Array.from({ length: IMAGE_HOSTS_MAX + 1 }, (_, i) => `h${i}.example.com`) },
  ]);
});

test('project archive confirms the key; restore takes an empty body only', () => {
  accepts(projectArchiveBodySchema, [{ confirmKey: KEY }]);
  rejects(projectArchiveBodySchema, [
    {},
    { confirmKey: 'shared' },
    { confirmKey: 'Lil-P' },
    { confirmKey: KEY, extra: 1 },
    null,
  ]);
  accepts(projectRestoreBodySchema, [{}]);
  rejects(projectRestoreBodySchema, [{ confirmKey: KEY }, { key: KEY }, null]);
});

test('channel create: name and policy required, extras rejected (P3-R11)', () => {
  accepts(channelCreateBodySchema, [
    { name: 'staging', policy: 'latest' },
    { name: 'a', policy: 'pinned' },
    { name: 'a'.repeat(CHANNEL_NAME_MAX_LENGTH), policy: 'pinned' },
  ]);
  rejects(channelCreateBodySchema, [
    { name: 'staging' },
    { policy: 'latest' },
    { name: 'a'.repeat(CHANNEL_NAME_MAX_LENGTH + 1), policy: 'latest' },
    { name: 'Staging', policy: 'latest' },
    { name: 'staging', policy: 'candidate' },
    { name: 'staging', policy: 'latest', releaseId: 'r1' },
    { name: 'staging', policy: 'latest', revision: 1 },
  ]);
});

test('channel delete types the channel name to confirm', () => {
  accepts(channelDeleteBodySchema, [{ confirmName: 'staging' }]);
  rejects(channelDeleteBodySchema, [
    {},
    { confirmName: 'Staging' },
    { confirmName: 'staging', extra: true },
  ]);
});

test('channel policy needs policy and a positive integer expectedRevision (P3-R13)', () => {
  assert.equal(REVISION_MAX, 2 ** 31 - 1);
  accepts(channelPolicyBodySchema, [
    { policy: 'pinned', expectedRevision: 1 },
    { policy: 'latest', expectedRevision: REVISION_MAX },
  ]);
  rejects(channelPolicyBodySchema, [
    { policy: 'pinned' },
    { policy: 'pinned', expectedRevision: 0 },
    { policy: 'pinned', expectedRevision: -1 },
    { policy: 'pinned', expectedRevision: 1.5 },
    { policy: 'pinned', expectedRevision: '1' },
    { policy: 'pinned', expectedRevision: null },
    { policy: 'pinned', expectedRevision: REVISION_MAX + 1 },
    { policy: 'pinned', expectedRevision: 1, name: 'x' },
    { policy: 'candidate', expectedRevision: 1 },
  ]);
});

test('channel move accepts only manual and rollback; create, publish and policy are rejected (P3-R15)', () => {
  accepts(channelMoveBodySchema, [
    { toReleaseId: 'rel_12', reason: 'manual', expectedRevision: 3 },
    { toReleaseId: 'rel-11', reason: 'rollback', expectedRevision: 1 },
  ]);
  for (const reason of ['create', 'publish', 'policy', 'Manual', '']) {
    rejects(channelMoveBodySchema, [{ toReleaseId: 'rel_12', reason, expectedRevision: 3 }]);
  }
  rejects(channelMoveBodySchema, [
    { reason: 'manual', expectedRevision: 3 },
    { toReleaseId: 'rel_12', reason: 'manual' },
    { toReleaseId: '', reason: 'manual', expectedRevision: 3 },
    { toReleaseId: 'rel 12', reason: 'manual', expectedRevision: 3 },
    { toReleaseId: 'a'.repeat(65), reason: 'manual', expectedRevision: 3 },
    { toReleaseId: 'rel_12', reason: 'manual', expectedRevision: 0 },
    { toReleaseId: 'rel_12', reason: 'manual', expectedRevision: 3, channelName: 'x' },
  ]);
  rejects(moveRouteReasonSchema, ['create', 'publish', 'policy']);
  accepts(moveRouteReasonSchema, ['manual', 'rollback']);
});

test('move reason maps rollback to release.rollback and manual to channel.move (Part 3 §5)', () => {
  assert.equal(moveActionForReason('rollback'), 'release.rollback');
  assert.equal(moveActionForReason('manual'), 'channel.move');
  for (const reason of moveRouteReasonSchema.options) {
    assert.ok(STUDIO_ACTIONS.includes(moveActionForReason(reason)), reason);
  }
  assert.throws(() => moveActionForReason('publish' as never), /Unknown move reason/);
});
