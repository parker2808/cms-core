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
  'DeliveryToken',
  'Draft',
  'ItemBlob',
  'Member',
  'OpsCounter',
  'OpsError',
  'Outbox',
  'Project',
  'ProjectMember',
  'ProjectWebhook',
  'RateLimitBucket',
  'Release',
  'ReleaseHead',
  'ReleaseItem',
  'ReleaseProjectChecksum',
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

  // S5 P1 publish tables (Part 8 section 1): exact column attributes, no relations.
  const block = (model: string) => source.match(new RegExp(`model ${model} \\{[\\s\\S]*?\\n\\}`))?.[0] ?? '';
  const itemBlobBlock = block('ItemBlob');
  assert.match(itemBlobBlock, /checksum\s+String\s+@id @db\.VarChar\(64\)/);
  assert.match(itemBlobBlock, /doc\s+Json\s*\n/);
  assert.match(itemBlobBlock, /sizeBytes\s+Int\s*\n/);
  assert.match(itemBlobBlock, /createdAt\s+DateTime\s+@default\(now\(\)\)/);

  const releaseBlock = block('Release');
  assert.match(releaseBlock, /id\s+String\s+@id @default\(cuid\(\)\)/);
  assert.match(releaseBlock, /seq\s+Int\s+@unique/, 'Release.seq is unique');
  assert.match(releaseBlock, /checksum\s+String\s+@db\.VarChar\(64\)/);
  assert.match(releaseBlock, /notes\s+String\?\s+@db\.VarChar\(2000\)/);
  assert.match(releaseBlock, /minPackage\s+String\s+@db\.VarChar\(20\)/);
  assert.match(releaseBlock, /itemCount\s+Int\s*\n/);
  assert.match(releaseBlock, /sizeBytes\s+Int\s*\n/);
  assert.match(
    releaseBlock,
    /idempotencyKey\s+String\s+@unique @db\.VarChar\(64\)/,
    'Release.idempotencyKey is unique',
  );
  assert.match(releaseBlock, /bodyHash\s+String\s+@db\.VarChar\(64\)/);
  assert.match(releaseBlock, /createdById\s+String\s*\n/, 'createdById is required, no length');
  assert.match(releaseBlock, /createdAt\s+DateTime\s+@default\(now\(\)\)/);

  const releaseItemBlock = block('ReleaseItem');
  assert.match(releaseItemBlock, /releaseId\s+String\s*\n/, 'releaseId has no length (VARCHAR 191)');
  assert.match(releaseItemBlock, /kind\s+String\s+@db\.VarChar\(16\)/);
  assert.match(releaseItemBlock, /scope\s+String\s+@db\.VarChar\(40\)/);
  assert.match(releaseItemBlock, /key\s+String\s+@db\.VarChar\(64\)/);
  assert.match(releaseItemBlock, /blobChecksum\s+String\s+@db\.VarChar\(64\)/);
  assert.match(releaseItemBlock, /@@id\(\[releaseId, kind, scope, key\]\)/);
  assert.match(releaseItemBlock, /@@index\(\[blobChecksum\]\)/);

  const releaseProjectChecksumBlock = block('ReleaseProjectChecksum');
  assert.match(releaseProjectChecksumBlock, /releaseId\s+String\s*\n/);
  assert.match(releaseProjectChecksumBlock, /projectKey\s+String\s+@db\.VarChar\(40\)/);
  assert.match(releaseProjectChecksumBlock, /checksum\s+String\s+@db\.VarChar\(64\)/);
  assert.match(releaseProjectChecksumBlock, /@@id\(\[releaseId, projectKey\]\)/);

  const releaseHeadBlock = block('ReleaseHead');
  assert.match(releaseHeadBlock, /id\s+String\s+@id @db\.VarChar\(16\)/);
  assert.match(releaseHeadBlock, /releaseId\s+String\?\s*\n/);
  assert.match(releaseHeadBlock, /seq\s+Int\s+@default\(0\)/);

  const publishBlocks = [
    itemBlobBlock,
    releaseBlock,
    releaseItemBlock,
    releaseProjectChecksumBlock,
    releaseHeadBlock,
  ];
  for (const publishBlock of publishBlocks) {
    assert.notEqual(publishBlock, '', 'publish model present in schema');
    assert.doesNotMatch(
      publishBlock,
      /@relation/,
      'publish tables have no relations (relationMode prisma)',
    );
  }

  // S6 P2 delivery tables (S6 design section 2): exact column attributes, no relations.
  const deliveryTokenBlock = block('DeliveryToken');
  assert.match(deliveryTokenBlock, /id\s+String\s+@id @default\(cuid\(\)\)/);
  assert.match(deliveryTokenBlock, /projectId\s+String\s*\n/, 'projectId has no length (VARCHAR 191)');
  assert.match(
    deliveryTokenBlock,
    /prefix\s+String\s+@unique @db\.VarChar\(16\)/,
    'prefix is the unique lookup key',
  );
  assert.match(deliveryTokenBlock, /hash\s+String\s+@db\.VarChar\(64\)/, 'hash is sha256 hex');
  assert.match(deliveryTokenBlock, /label\s+String\s+@db\.VarChar\(60\)/);
  assert.match(
    deliveryTokenBlock,
    /channelName\s+String\?\s+@db\.VarChar\(30\)/,
    'null channelName means all channels',
  );
  assert.match(deliveryTokenBlock, /createdById\s+String\s*\n/);
  assert.match(deliveryTokenBlock, /createdAt\s+DateTime\s+@default\(now\(\)\)/);
  assert.match(deliveryTokenBlock, /lastUsedAt\s+DateTime\?/);
  assert.match(deliveryTokenBlock, /lastPackage\s+String\?\s+@db\.VarChar\(20\)/);
  assert.match(deliveryTokenBlock, /revokedAt\s+DateTime\?/);
  assert.match(deliveryTokenBlock, /@@index\(\[projectId\]\)/);
  assert.doesNotMatch(deliveryTokenBlock, /^\s+token\s/m, 'the whole token is never stored');

  const projectWebhookBlock = block('ProjectWebhook');
  assert.match(projectWebhookBlock, /projectId\s+String\s+@id\s*\n/);
  assert.match(projectWebhookBlock, /url\s+String\s+@db\.VarChar\(500\)/);
  assert.match(projectWebhookBlock, /secretCipher\s+String\s+@db\.VarChar\(200\)/);
  assert.match(projectWebhookBlock, /keyVer\s+Int\s*\n/);
  assert.match(projectWebhookBlock, /previousSecretCipher\s+String\?\s+@db\.VarChar\(200\)/);
  assert.match(projectWebhookBlock, /previousKeyVer\s+Int\?/, 'previousKeyVer decrypts the previous secret');
  assert.match(projectWebhookBlock, /previousExpiresAt\s+DateTime\?/, 'previousExpiresAt ends the overlap');
  assert.match(projectWebhookBlock, /enabled\s+Boolean\s+@default\(true\)/);
  assert.match(projectWebhookBlock, /updatedAt\s+DateTime\s+@updatedAt/);

  const outboxBlock = block('Outbox');
  assert.match(outboxBlock, /id\s+String\s+@id @db\.VarChar\(36\)/);
  assert.match(outboxBlock, /projectId\s+String\s*\n/);
  assert.match(outboxBlock, /channelName\s+String\s+@db\.VarChar\(30\)/);
  assert.match(outboxBlock, /releaseId\s+String\s*\n/);
  assert.match(outboxBlock, /channelRevision\s+Int\s*\n/);
  assert.match(outboxBlock, /event\s+String\s+@db\.VarChar\(30\)/);
  assert.match(outboxBlock, /status\s+String\s+@default\("pending"\) @db\.VarChar\(10\)/);
  assert.match(outboxBlock, /claimToken\s+String\?\s+@db\.VarChar\(36\)/);
  assert.match(outboxBlock, /lockedUntil\s+DateTime\?/);
  assert.match(outboxBlock, /attempts\s+Int\s+@default\(0\)/);
  assert.match(outboxBlock, /nextAttemptAt\s+DateTime\s*\n/);
  assert.match(outboxBlock, /lastError\s+String\?\s+@db\.VarChar\(300\)/);
  assert.match(outboxBlock, /createdAt\s+DateTime\s+@default\(now\(\)\)/);
  assert.match(outboxBlock, /sentAt\s+DateTime\?/);
  assert.match(outboxBlock, /@@index\(\[status, nextAttemptAt\]\)/);
  assert.match(outboxBlock, /@@index\(\[projectId, createdAt\]\)/);

  for (const deliveryBlock of [deliveryTokenBlock, projectWebhookBlock, outboxBlock]) {
    assert.notEqual(deliveryBlock, '', 'delivery model present in schema');
    assert.doesNotMatch(
      deliveryBlock,
      /@relation/,
      'delivery tables have no relations (relationMode prisma)',
    );
  }
});

test('S6 P2 expand-only migration: CREATE TABLE only, no foreign keys or enums', () => {
  const sql = readFileSync(
    join(repoRoot, 'prisma', 'migrations', '20261226000000_s6_delivery', 'migration.sql'),
    'utf8',
  );
  const statements = sql
    .split(';')
    .map((statement) => statement.replace(/--[^\n]*/g, '').trim())
    .filter((statement) => statement !== '');
  assert.equal(statements.length, 3, 'three statements, one per delivery table');
  for (const statement of statements) {
    assert.match(statement, /^CREATE TABLE `(DeliveryToken|ProjectWebhook|Outbox)` \(/);
  }
  assert.doesNotMatch(sql, /FOREIGN KEY|REFERENCES|\bALTER\b|\bDROP\b|\bENUM\b/i);
});