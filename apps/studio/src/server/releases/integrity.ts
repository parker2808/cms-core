import { randomUUID } from 'node:crypto';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { getOpsErrorRecorderDb, type StudioDb } from '../db/index.ts';
import { writeStructuredLog } from '../structured-log.ts';
import { ReleaseDataError } from './release-doc.ts';
import { ReleaseReviewIntegrityError } from './release-snapshot.ts';

// S5 P7 (design R2.3, P8-E10): a stored release row that does not match its checksum. The failed
// transaction has rolled back before this runs, so the OpsError row and the audit row are written on
// their own, never inside it. P10 reuses this writer for the read paths.

export const OPS_ERROR_ROUTE = 'releases';
export const OPS_ERROR_CODE = 'RELEASE_INTEGRITY';
const OPS_ERROR_MESSAGE = 'release integrity check failed';
const ITEMS_MISMATCH_CODE = 'RELEASE_ITEMS_MISMATCH';

export type IntegrityRecord = {
  db: StudioDb;
  /** Null for the unauthenticated delivery read (S6 P6): no actor, the audit row keeps the IP only. */
  actorId: string | null;
  requestId: string;
  clientIp: string | null;
  at: Date;
};

/**
 * True for the integrity codes: a head or manifest mismatch, a missing blob row, and a blob whose doc does
 * not hash to its checksum (including a bad stored checksum found while building a snapshot). Other
 * ReleaseDataError codes describe a shape problem, not stored bytes gone wrong, so they are not recorded here.
 */
export function isReleaseIntegrityError(error: unknown): boolean {
  if (error instanceof ReleaseDataError) return error.code === 'BLOB_CHECKSUM';
  if (error instanceof ReleaseReviewIntegrityError) return true;
  return error instanceof Error && 'code' in error && error.code === ITEMS_MISMATCH_CODE;
}

/**
 * Records one integrity failure: an OpsError row, then a `release.integrity_failed` audit row whose meta is
 * `seq`, the seq the failed attempt was reading: the head seq for a publish, the release seq for a history read
 * (0 when it read none). The caller still answers 500. If these
 * writes fail, only the code is logged: a logging failure must not replace the 500 with another error.
 */
export async function recordReleaseIntegrityFailure(record: IntegrityRecord, seq: number): Promise<void> {
  try {
    await getOpsErrorRecorderDb(record.db).opsError.create({
      id: randomUUID(),
      route: OPS_ERROR_ROUTE,
      code: OPS_ERROR_CODE,
      message: OPS_ERROR_MESSAGE,
    });
    await appendAuditLog(record.db, {
      action: 'release.integrity_failed',
      outcome: 'error',
      actorId: record.actorId,
      requestId: record.requestId,
      clientIp: record.clientIp,
      meta: { seq },
      at: record.at,
    });
  } catch {
    writeStructuredLog({ level: 'error', event: 'release.integrity', code: 'record_failed' });
  }
}
