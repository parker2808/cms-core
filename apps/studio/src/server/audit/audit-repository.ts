import type { StudioDb, StudioTx } from '../db/index.ts';
import { writeStructuredLog } from '../structured-log.ts';
import { validateAuditMeta } from './audit-action-meta.ts';
import {
  type AuditIpPepperConfig,
  hmacIpNormalized,
  loadAuditIpPepperConfig,
} from './audit-pepper.ts';
import { normalizeIpForAudit } from './ip-normalize.ts';

export type AuditWriteHandle = Pick<StudioTx, 'auditLog' | 'auditIp'>;

export type AuditListDb = Pick<StudioDb, 'auditLog'>;

export type AuditAppendInput = {
  action: string;
  outcome: string;
  pepperConfig?: AuditIpPepperConfig;
  actorId?: string | null;
  actorLogin?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  projectId?: string | null;
  requestId?: string | null;
  meta?: unknown;
  at?: Date;
  /** Normalized IP from getClientIp; never raw untrusted input. */
  clientIp?: string | null;
};

export type AuditListFilter = {
  action?: string;
  actorId?: string;
  projectId?: string;
  from?: Date;
  to?: Date;
};

export type AuditListPage = {
  rows: Array<{
    id: string;
    at: Date;
    actorId: string | null;
    actorLogin: string | null;
    action: string;
    targetType: string | null;
    targetId: string | null;
    projectId: string | null;
    outcome: string;
    requestId: string | null;
    meta: unknown;
  }>;
  nextCursor: string | null;
};

export const AUDIT_LIST_PAGE_SIZE = 50;

/**
 * Append-only audit write (P2-R46). Optional transaction handle keeps the row with the change (P2-R48).
 * Owner-only list filtering is enforced by callers via can() (P2-R49).
 */
export async function appendAuditLog(
  db: AuditWriteHandle,
  input: AuditAppendInput,
  tx?: AuditWriteHandle,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ id: string }> {
  const meta = validateAuditMeta(input.action, input.meta);
  const client = tx ?? db;
  const created = await client.auditLog.create({
    data: {
      action: input.action,
      outcome: input.outcome,
      actorId: input.actorId ?? null,
      actorLogin: input.actorLogin ?? null,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      projectId: input.projectId ?? null,
      requestId: input.requestId ?? null,
      meta: meta == null ? undefined : JSON.parse(JSON.stringify(meta)),
      at: input.at,
    },
    select: { id: true },
  });

  const normalized = input.clientIp ? normalizeIpForAudit(input.clientIp) : null;
  if (normalized) {
    let hmac: { ipHmac: string; keyVer: number };
    try {
      const config = input.pepperConfig ?? loadAuditIpPepperConfig(env);
      hmac = hmacIpNormalized(normalized, config);
    } catch {
      // Spec silent (design choice): missing or invalid pepper skips AuditIp only.
      // The AuditLog row above is kept. The IP and the error message are never logged.
      writeStructuredLog({ level: 'warn', event: 'audit.ip.skipped', code: 'pepper_unavailable' });
      return created;
    }
    // A database failure here is not caught (P2-R48).
    await client.auditIp.create({
      data: {
        auditId: created.id,
        ipHmac: hmac.ipHmac,
        keyVer: hmac.keyVer,
        at: input.at ?? new Date(),
      },
    });
  }

  return created;
}

export async function listAuditLogs(
  db: AuditListDb,
  filter: AuditListFilter,
  cursor: string | null = null,
  pageSize: number = AUDIT_LIST_PAGE_SIZE,
): Promise<AuditListPage> {
  const take = Math.min(Math.max(1, pageSize), AUDIT_LIST_PAGE_SIZE);
  const where: Record<string, unknown> = {};
  if (filter.action) where.action = filter.action;
  if (filter.actorId) where.actorId = filter.actorId;
  if (filter.projectId) where.projectId = filter.projectId;
  if (filter.from || filter.to) {
    where.at = {
      ...(filter.from ? { gte: filter.from } : {}),
      ...(filter.to ? { lte: filter.to } : {}),
    };
  }

  const rows = await db.auditLog.findMany({
    where,
    orderBy: [{ at: 'desc' }, { id: 'desc' }],
    take: take + 1,
    ...(cursor
      ? {
          cursor: { id: cursor },
          skip: 1,
        }
      : {}),
    select: {
      id: true,
      at: true,
      actorId: true,
      actorLogin: true,
      action: true,
      targetType: true,
      targetId: true,
      projectId: true,
      outcome: true,
      requestId: true,
      meta: true,
    },
  });

  const page = rows.slice(0, take);
  const nextCursor = rows.length > take ? page[page.length - 1]!.id : null;
  return { rows: page, nextCursor };
}