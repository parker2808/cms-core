import type { DeliveryChooserItem, DeliveryScreenView, DeliveryTokenRow } from '../../client/delivery-view.ts';
import { ROTATE_HINT_DAYS } from '../../client/delivery-view.ts';
import { type Actor, type AuthenticatedActor, can } from '../auth/policy.ts';
import { DELIVERY_TOKEN_ACTIVE_LIMIT, type DeliveryTokenView } from './delivery-tokens.ts';
import { projectKeySchema } from './project-validation.ts';
import type { ProjectDetail, ProjectListPage } from './read-projects.ts';

// S6 U1 (WF-9.1): the server side of the delivery token screen. It decides what a request may see (before any read)
// and builds the view the client renders. The project is chosen by query string (`?project=<key>`), the way the tokens
// screen chooses its scope; the WF path `/projects/<key>/delivery` is not used because no project pages exist yet.
// The builder copies named fields only, so a stored hash or a token value cannot reach the view.

const DAY_MS = 86_400_000;
const UTC_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export type DeliveryRequest =
  | { kind: 'redirect'; to: string }
  | { kind: 'not-available' }
  | { kind: 'invalid' }
  | { kind: 'chooser'; actor: AuthenticatedActor; after: string | null }
  | { kind: 'project'; key: string; actor: AuthenticatedActor };

/**
 * Gate for the screen. Anonymous callers are sent to sign-in. Only `delivery.manage` (the workspace owner) sees the
 * screen; an editor or viewer gets the not-available state and no read happens. A missing `project` shows the chooser;
 * a malformed one is not found.
 */
export function decideDeliveryRequest(input: {
  actor: Actor;
  hasSessionCookie: boolean;
  project: unknown;
  /** The last project key of the previous chooser page (`?after=`); absent on the first page. */
  after?: unknown;
}): DeliveryRequest {
  const { actor } = input;
  if (actor === null) {
    return { kind: 'redirect', to: input.hasSessionCookie ? '/login?reason=expired' : '/login' };
  }
  if (!can(actor, 'delivery.manage', { scope: 'project' })) return { kind: 'not-available' };
  if (input.project === undefined) {
    if (input.after === undefined) return { kind: 'chooser', actor, after: null };
    if (typeof input.after !== 'string') return { kind: 'invalid' };
    const after = projectKeySchema.safeParse(input.after);
    if (!after.success) return { kind: 'invalid' };
    return { kind: 'chooser', actor, after: after.data };
  }
  if (typeof input.project !== 'string') return { kind: 'invalid' };
  const key = projectKeySchema.safeParse(input.project);
  if (!key.success) return { kind: 'invalid' };
  return { kind: 'project', key: key.data, actor };
}

export function formatUtc(value: Date): string {
  return `${UTC_DATE.format(value)} UTC`;
}

export function buildDeliveryMessageView(state: 'not-available' | 'not-found'): DeliveryScreenView {
  if (state === 'not-available') {
    return {
      kind: 'message',
      state,
      message: 'Only the workspace owner can manage delivery tokens.',
      backHref: '/',
      backLabel: 'Back to Studio home',
    };
  }
  return {
    kind: 'message',
    state,
    message: 'No project has that key.',
    backHref: '/delivery',
    backLabel: 'Choose another project',
  };
}

/**
 * One page of the chooser. When more projects exist, the view links to the next page and names the last project it
 * shows, so the projects after it are reachable and the link says where it starts. `onFirstPage` is false after an
 * `?after=` page, which gets a link back to the first page.
 */
export function buildDeliveryChooserView(page: ProjectListPage, options: { onFirstPage: boolean }): DeliveryScreenView {
  const projects: DeliveryChooserItem[] = page.projects.map((project) => ({
    key: project.key,
    name: project.name,
    archived: project.archivedAt !== null,
    href: `/delivery?project=${encodeURIComponent(project.key)}`,
  }));
  const last = page.projects.at(-1);
  const next =
    page.nextCursor !== null && last !== undefined
      ? {
          href: `/delivery?after=${encodeURIComponent(last.key)}`,
          label: `Show the projects after ${last.key}`,
        }
      : null;
  return { kind: 'chooser', projects, next, firstPageHref: options.onFirstPage ? null : '/delivery' };
}

function tokenRow(token: DeliveryTokenView, now: Date): DeliveryTokenRow {
  const active = token.revokedAt === null;
  return {
    id: token.id,
    label: token.label,
    prefix: token.prefix,
    channel: token.channelName ?? 'All channels',
    created: formatUtc(token.createdAt),
    lastUsed: token.lastUsedAt === null ? 'Never' : formatUtc(token.lastUsedAt),
    packageVersion: token.lastPackage ?? 'Not reported',
    active,
    revoked: token.revokedAt === null ? null : formatUtc(token.revokedAt),
    rotateHint: active && now.getTime() - token.createdAt.getTime() >= ROTATE_HINT_DAYS * DAY_MS,
  };
}

/**
 * The project's screen: its tokens (newest first, as listed), the read address for each channel, and the channel
 * names the create dialog offers. Revoked tokens stay in the list with their revoke time, as the service returns them.
 */
export function buildDeliveryProjectView(input: {
  detail: Pick<ProjectDetail, 'key' | 'name' | 'archivedAt'>;
  tokens: DeliveryTokenView[];
  channels: string[];
  now: Date;
}): DeliveryScreenView {
  const { detail, tokens, channels, now } = input;
  const rows = tokens.map((token) => tokenRow(token, now));
  const key = detail.key;
  return {
    kind: 'project',
    key,
    name: detail.name,
    archived: detail.archivedAt !== null,
    limit: DELIVERY_TOKEN_ACTIVE_LIMIT,
    activeCount: rows.filter((row) => row.active).length,
    channels,
    addresses: channels.map((channel) => ({
      channel,
      path: `/api/delivery/v1/${encodeURIComponent(key)}/${encodeURIComponent(channel)}`,
    })),
    tokens: rows,
  };
}
