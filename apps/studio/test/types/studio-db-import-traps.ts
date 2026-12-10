/**
 * Type trap: db/index.ts must not export integration cleanup handles.
 */
// @ts-expect-error getAuditIntegrationCleanupDb is test-only (not on db/index.ts)
export { getAuditIntegrationCleanupDb } from '../../src/server/db/index.ts';