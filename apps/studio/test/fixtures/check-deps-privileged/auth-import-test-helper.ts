import { getAuditIntegrationCleanupDb } from '../../studio-db-test-handles.ts';

export function leak() {
  return getAuditIntegrationCleanupDb;
}