import { getAuditIpRetentionDb } from '../../../src/server/db/capability-handles.ts';

export function leak() {
  return getAuditIpRetentionDb;
}