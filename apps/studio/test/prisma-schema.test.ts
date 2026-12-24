import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const EXPECTED_MODELS = [
  'Account',
  'AuditIp',
  'AuditLog',
  'Channel',
  'ChannelMove',
  'Draft',
  'Member',
  'OpsCounter',
  'OpsError',
  'Project',
  'ProjectMember',
  'RateLimitBucket',
  'Session',
  'User',
];

test('P2-R17 P2-R19 P2-R21 P2-R26 P2-R46 P2-R51 P10-R3: auth and ops schema shape', () => {
  const source = readFileSync(join(repoRoot, 'prisma', 'schema.prisma'), 'utf8');
  assert.doesNotMatch(source, /\benum\b/, 'Studio uses no DB enums (P2-R17)');
  const models = [...source.matchAll(/^model\s+(\w+)\s+\{/gm)].map((match) => match[1]);
  assert.deepEqual(
    [...models].sort(),
    [...EXPECTED_MODELS].sort(),
    'expected model set from Part 2 section 10 and Part 10 Ops tables',
  );
  assert.match(source, /tokenHash\s+String\s+@unique @db\.VarChar\(64\)/);
  assert.match(source, /csrfHash\s+String\s+@db\.VarChar\(64\)/);
  assert.match(source, /model AuditIp/);
  assert.match(source, /ipHmac\s+String\s+@db\.VarChar\(64\)/);
  assert.match(source, /model RateLimitBucket/);
  assert.match(source, /model OpsCounter/);
  assert.match(source, /model OpsError/);
  assert.doesNotMatch(source, /providerAccountId.*access_token/s);
  const sessionBlock = source.match(/model Session \{[\s\S]*?\n\}/)?.[0] ?? '';
  const rateLimitBlock = source.match(/model RateLimitBucket \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.doesNotMatch(sessionBlock, /\s+ip\w*\s+/, 'Session must not store IP (P2-R26)');
  assert.doesNotMatch(
    sessionBlock,
    /\s+token\s+/,
    'Session must not store raw token column (P2-R19)',
  );
  assert.doesNotMatch(
    rateLimitBlock,
    /\s+ip\w*\s+/,
    'RateLimitBucket must not store raw IP (P2-R51)',
  );
  assert.match(source, /keyVer\s+Int/);
  assert.match(source, /@@index\(\[userId\]\)/);
  assert.match(source, /@@index\(\[expires\]\)/);
  assert.match(source, /@@index\(\[at\]\)/);

  const projectBlock = source.match(/model Project \{[\s\S]*?\n\}/)?.[0] ?? '';
  const channelBlock = source.match(/model Channel \{[\s\S]*?\n\}/)?.[0] ?? '';
  const channelMoveBlock = source.match(/model ChannelMove \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(projectBlock, /key\s+String\s+@unique @db\.VarChar\(40\)/, 'Project.key is unique');
  assert.match(projectBlock, /@@index\(\[status\]\)/);
  assert.match(channelBlock, /@@unique\(\[projectId, name\]\)/, 'Channel name unique per project');
  assert.match(channelBlock, /@@index\(\[releaseId\]\)/);
  assert.match(channelBlock, /@@index\(\[policy\]\)/);
  assert.match(channelBlock, /updatedAt\s+DateTime\s+@updatedAt/);
  assert.match(channelMoveBlock, /@@index\(\[projectKey, channelName, at\]\)/);
  assert.match(channelMoveBlock, /@@index\(\[toRelease\]\)/);
  assert.doesNotMatch(channelMoveBlock, /@relation/, 'ChannelMove is a snapshot with no relations');
  assert.match(
    source,
    /member\s+Member\s+@relation\(fields: \[memberId\]/,
    'ProjectMember keeps its member relation',
  );
  const projectMemberBlock = source.match(/model ProjectMember \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(
    projectMemberBlock,
    /project\s+Project\s+@relation\(fields: \[projectId\], references: \[id\], onDelete: Restrict\)/,
    'ProjectMember.project relation (no SQL foreign key with relationMode prisma)',
  );

  const draftBlock = source.match(/model Draft \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(draftBlock, /@@unique\(\[kind, scope, key\]\)/, 'Draft unique per kind, scope and key');
  assert.match(draftBlock, /@@index\(\[scope\]\)/);
  assert.match(draftBlock, /revision\s+Int\s+@default\(0\)/, 'a missing draft row reads as revision 0');
  assert.match(draftBlock, /updatedAt\s+DateTime\s+@updatedAt/);
  assert.match(draftBlock, /doc\s+Json\s*\n/);
  assert.doesNotMatch(draftBlock, /@relation/, 'Draft has no relations (relationMode prisma)');
});