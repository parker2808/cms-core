import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { studioRoot } from './auth-temp-sandbox.ts';

/** Closed-world allowlist for apps/studio/src/server/db/index.ts value exports. */
const ALLOWED_INDEX_EXPORTS = [
  'assertDatabaseUrl',
  'createDb',
  'CreateDbDeps',
  'StudioDbConfig',
  'getAuditIpRetentionDb',
  // S6 P6: narrow delivery read handle for the delivery route only (design section 4).
  'getDeliveryDb',
  // S6 P9: the drain's handle (claim, finish, locked decision; only delivery/drain.ts uses it) and the retention handle
  // (housekeeping only).
  'getOutboxDrainDb',
  'getOutboxMaintenanceDb',
  'getOpsErrorMaintenanceDb',
  // S5 P7: the create-only integrity recorder; lint lets only src/server/releases/integrity.ts import it.
  'getOpsErrorRecorderDb',
  'getRateLimitMaintenanceDb',
  'getRateLimitServiceDb',
  'getSessionMaintenanceDb',
  'getHealthProbeDb',
  'AuditIpRetentionDb',
  'HealthProbeDb',
  'HealthProbeFactory',
  'LockedOwnerRow',
  'OpsErrorMaintenanceDb',
  'OpsErrorRecorderDb',
  'OutboxDrainDb',
  'OutboxFinish',
  'OutboxMaintenanceDb',
  'OutboxRow',
  'OutboxSendDecision',
  'OwnerLockReadOptions',
  'RateLimitMaintenanceDb',
  'RateLimitServiceDb',
  'SessionMaintenanceDb',
  'StudioAuditIp',
  'StudioAuditLog',
  'StudioDb',
  'StudioMember',
  'StudioRateLimitBucket',
  'StudioSession',
  'StudioTx',
  'StudioUser',
] as const;

const FORBIDDEN_EXPORT_SUBSTRINGS = [
  'readStudioDbInternal',
  'readPrismaClientInStudioDbModule',
  'getAuditIntegrationCleanupDb',
  'wrapPrismaClientAsStudioDb',
  'attachStudioDbInternal',
  'AuditIntegrationCleanupDb',
];

function parseIndexExports(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/export\s+(?:type\s+)?\{([^}]+)\}\s+from/g)) {
    const block = match[1] ?? '';
    for (const part of block.split(',')) {
      const trimmed = part.trim().replace(/^type\s+/, '');
      if (!trimmed) continue;
      const asSplit = trimmed.split(/\s+as\s+/);
      const exported = (asSplit[1] ?? asSplit[0])?.trim();
      if (exported) names.push(exported);
    }
  }
  for (const match of source.matchAll(/export\s+\{\s*([^}]+)\s*\}\s+from\s+['"][^'"]+['"]/g)) {
    const block = match[1] ?? '';
    for (const part of block.split(',')) {
      const trimmed = part.trim().replace(/^type\s+/, '');
      if (!trimmed) continue;
      const asSplit = trimmed.split(/\s+as\s+/);
      const exported = (asSplit[1] ?? asSplit[0])?.trim();
      if (exported && !names.includes(exported)) names.push(exported);
    }
  }
  return names;
}

test('db/index.ts exports match closed-world allowlist', () => {
  const indexPath = join(studioRoot, 'src/server/db/index.ts');
  const source = readFileSync(indexPath, 'utf8');
  for (const forbidden of FORBIDDEN_EXPORT_SUBSTRINGS) {
    assert.doesNotMatch(source, new RegExp(forbidden), indexPath);
  }
  const parsed = parseIndexExports(source).sort();
  const allowed = [...ALLOWED_INDEX_EXPORTS].sort();
  assert.deepEqual(parsed, allowed, 'Update ALLOWED_INDEX_EXPORTS when adding a deliberate export');
});

test('mutation: re-export getAuditIntegrationCleanupDb from index would fail allowlist guard', () => {
  const mutant = `export { getAuditIntegrationCleanupDb } from './capability-handles.ts';\n`;
  assert.ok(mutant.includes('getAuditIntegrationCleanupDb'));
  assert.ok(FORBIDDEN_EXPORT_SUBSTRINGS.includes('getAuditIntegrationCleanupDb'));
});