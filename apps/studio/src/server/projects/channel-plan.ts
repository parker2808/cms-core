import { type ChannelPolicy, MAX_CHANNELS_PER_PROJECT, type MoveReason, type MoveRouteReason } from './project-validation.ts';

// Pure channel pointer planner for Part 3 (docs/plans/studio-v2/03-project-va-kenh.md §3, §5, §7).
// It says what a change would write and touches nothing else: no DB, route, Prisma or schema import.
// Publish moves are not planned here; one filtered UPDATE does them (P3-R13, P3-E15).
// Target existence and expectedRevision are checked by the service, not here.
// Inputs are never mutated.

export type ProjectStatus = 'active' | 'archived';

export type ChannelState = {
  name: string;
  policy: ChannelPolicy;
  releaseId: string | null;
  revision: number;
};

export type PlannedChange = {
  projectKey: string;
  channelName: string;
  policy: ChannelPolicy;
  fromRelease: string | null;
  toRelease: string | null;
  reason: MoveReason;
  fromRevision: number;
  toRevision: number;
};

export type ChangeResult = { ok: true; change: PlannedChange | null } | { ok: false; error: 'project_archived' };

export type ChannelAddResult = 'ok' | 'name_taken' | 'limit_reached';

const PRODUCTION_CHANNEL = 'production';
const ARCHIVED = { ok: false, error: 'project_archived' } as const;

function plannedChange(
  projectKey: string,
  channel: ChannelState,
  policy: ChannelPolicy,
  toRelease: string | null,
  reason: MoveReason,
): PlannedChange {
  return {
    projectKey,
    channelName: channel.name,
    policy,
    fromRelease: channel.releaseId,
    toRelease,
    reason,
    fromRevision: channel.revision,
    toRevision: channel.revision + 1,
  };
}

export function planManualMove(input: {
  projectKey: string;
  status: ProjectStatus;
  channel: ChannelState;
  toReleaseId: string;
  reason: MoveRouteReason;
}): ChangeResult {
  if (input.status === 'archived') return ARCHIVED;
  if (input.channel.releaseId === input.toReleaseId) return { ok: true, change: null };
  return {
    ok: true,
    change: plannedChange(input.projectKey, input.channel, input.channel.policy, input.toReleaseId, input.reason),
  };
}

export function planPolicyChange(input: {
  projectKey: string;
  status: ProjectStatus;
  channel: ChannelState;
  policy: ChannelPolicy;
  newestReleaseId: string | null;
}): ChangeResult {
  if (input.status === 'archived') return ARCHIVED;
  if (input.channel.policy === input.policy) return { ok: true, change: null };
  // P3.3: pinned to latest moves to the newest release now. A null newest keeps the pointer (P3-R17).
  const toRelease =
    input.policy === 'latest' ? (input.newestReleaseId ?? input.channel.releaseId) : input.channel.releaseId;
  return {
    ok: true,
    change: plannedChange(input.projectKey, input.channel, input.policy, toRelease, 'policy'),
  };
}

export function checkChannelAdd(existingNames: readonly string[], name: string): ChannelAddResult {
  if (existingNames.includes(name)) return 'name_taken';
  if (existingNames.length >= MAX_CHANNELS_PER_PROJECT) return 'limit_reached';
  return 'ok';
}

export function planProjectCreate(
  projectKey: string,
  newestReleaseId: string | null,
): {
  channel: ChannelState;
  history: { projectKey: string; channelName: string; fromRelease: null; toRelease: string; reason: 'create' } | null;
} {
  const channel: ChannelState = {
    name: PRODUCTION_CHANNEL,
    policy: 'latest',
    releaseId: newestReleaseId,
    revision: 1,
  };
  const history =
    newestReleaseId === null
      ? null
      : { projectKey, channelName: PRODUCTION_CHANNEL, fromRelease: null, toRelease: newestReleaseId, reason: 'create' as const };
  return { channel, history };
}
