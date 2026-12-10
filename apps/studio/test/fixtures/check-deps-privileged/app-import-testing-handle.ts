import { getAuditIntegrationCleanupDb } from '../../../src/server/db/testing/integration-handles.ts';

export function leak() {
  return getAuditIntegrationCleanupDb;
}