import { can, isWorkspaceOwner } from '../auth/policy.ts';
import type { ServiceCtx } from './create-project.ts';
import { StudioHandlerError } from './service-error.ts';

/** Projects per list page (S3 P9). Pages are keyed by `key`, never by a Prisma cursor. */
export const PROJECT_PAGE_SIZE = 25;

/** Moves shown per project in the channel view (S3 P9; DP: last 20). */
export const MOVE_HISTORY_LIMIT = 20;

export type ProjectStatusFilter = 'active' | 'archived';

export type ProjectListInput = {
  /** Key of the last project on the previous page; the next page starts after it. */
  cursor?: string;
  status?: ProjectStatusFilter;
};

export type ProjectSummary = {
  key: string;
  name: string;
  note: string | null;
  packageVersion: string | null;
  status: string;
  archivedAt: Date | null;
};

export type ProjectListPage = {
  projects: ProjectSummary[];
  nextCursor: string | null;
};

export type ProjectDetail = ProjectSummary & {
  imageHosts: string[];
};

export type ChannelView = {
  name: string;
  policy: string;
  releaseId: string | null;
  revision: number;
};

export type MoveView = {
  channelName: string;
  fromRelease: string | null;
  toRelease: string | null;
  reason: string;
  at: Date;
};

export type ChannelListView = {
  key: string;
  channels: ChannelView[];
  moves: MoveView[];
};

const SUMMARY_SELECT = {
  key: true,
  name: true,
  note: true,
  packageVersion: true,
  status: true,
  archivedAt: true,
} as const;

const DETAIL_SELECT = { ...SUMMARY_SELECT, imageHosts: true } as const;

const CHANNEL_SELECT = { name: true, policy: true, releaseId: true, revision: true } as const;

const MOVE_SELECT = {
  channelName: true,
  fromRelease: true,
  toRelease: true,
  reason: true,
  at: true,
} as const;

/**
 * Resolves a key to a project id the actor may read. Only the id is selected first; then `can()`
 * decides. An unknown key and a denied key both throw NOT_FOUND before any other read (S3 Revision 1, item 1).
 */
async function readableProjectId(ctx: ServiceCtx, key: string): Promise<string> {
  const row = await ctx.db.project.findUnique({ where: { key }, select: { id: true } });
  if (row === null || !can(ctx.actor, 'project.read', { projectId: row.id, scope: 'project' })) {
    throw new StudioHandlerError({ code: 'NOT_FOUND' });
  }
  return row.id;
}

// Image hosts are a Json column; only string entries are returned.
function imageHostList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((host): host is string => typeof host === 'string') : [];
}

/**
 * One page of projects the actor may read, ordered by key (S3 P9, G1 and G2). A non-owner's
 * assignment filter is part of the query, so a page is never filled from rows the actor cannot see.
 * Fetches one extra row to learn whether another page exists.
 */
export async function listProjects(ctx: ServiceCtx, input: ProjectListInput = {}): Promise<ProjectListPage> {
  const where: { key?: { gt: string }; status?: ProjectStatusFilter; id?: { in: string[] } } = {};
  if (input.cursor !== undefined) {
    where.key = { gt: input.cursor };
  }
  if (input.status !== undefined) {
    where.status = input.status;
  }
  if (!isWorkspaceOwner(ctx.actor)) {
    where.id = { in: Object.keys(ctx.actor.projects) };
  }

  const rows = await ctx.db.project.findMany({
    where,
    orderBy: { key: 'asc' },
    take: PROJECT_PAGE_SIZE + 1,
    select: SUMMARY_SELECT,
  });
  const page = rows.slice(0, PROJECT_PAGE_SIZE);
  const last = page.at(-1);
  return {
    projects: page,
    nextCursor: rows.length > PROJECT_PAGE_SIZE && last !== undefined ? last.key : null,
  };
}

/** One project the actor may read (S3 P9, G5). Unknown and unreadable keys are the same NOT_FOUND. */
export async function getProject(ctx: ServiceCtx, key: string): Promise<ProjectDetail> {
  const id = await readableProjectId(ctx, key);
  const row = await ctx.db.project.findUnique({ where: { id }, select: DETAIL_SELECT });
  if (row === null) {
    throw new StudioHandlerError({ code: 'NOT_FOUND' });
  }
  return {
    key: row.key,
    name: row.name,
    note: row.note,
    packageVersion: row.packageVersion,
    status: row.status,
    archivedAt: row.archivedAt,
    imageHosts: imageHostList(row.imageHosts),
  };
}

/**
 * Channels of one project and its last 20 moves, `at` desc (S3 P9, G4). Moves are read by
 * `projectKey` only, so another project's history never appears. Same NOT_FOUND gate as `getProject`.
 */
export async function listChannels(ctx: ServiceCtx, key: string): Promise<ChannelListView> {
  const id = await readableProjectId(ctx, key);
  const channels = await ctx.db.channel.findMany({
    where: { projectId: id },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: CHANNEL_SELECT,
  });
  const moves = await ctx.db.channelMove.findMany({
    where: { projectKey: key },
    orderBy: [{ at: 'desc' }, { id: 'desc' }],
    take: MOVE_HISTORY_LIMIT,
    select: MOVE_SELECT,
  });
  return { key, channels, moves };
}
