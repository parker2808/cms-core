import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CHANNEL_NAME_MAX_LENGTH,
  channelNameSchema,
  channelPolicySchema,
  IMAGE_HOSTS_MAX,
  imageHostSchema,
  imageHostsSchema,
  moveReasonSchema,
  PROJECT_KEY_MAX_LENGTH,
  PROJECT_KEY_MIN_LENGTH,
  projectKeySchema,
  RESERVED_PROJECT_KEYS,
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
