import type {
  ReleaseCompareRowView,
  ReleaseListRowView,
  ReleasesMessageView,
  ReleasesOptionView,
  ReleasesScreenView,
} from '../../client/releases-view.ts';
import type { ReleaseChannelRef, ReleaseDetail, ReleaseDiff, ReleaseListPage, ReleaseSummary } from './read-releases.ts';
import { RELEASES_ROUTE } from './releases-page.ts';
import { itemsText, scopeLabel, sizeText } from './review-screen.ts';

// S5 U3: the text of the Release history screen, built from the P10 reads (read-releases.ts). Pure: no DB, route or
// React import. Every string the page shows is built here, so the client module only lays it out. Non-owners never
// get notes, checksums or creators: the reads leave those fields out, and this file never invents them.

const MODE_LABEL = { light: 'Light', dark: 'Dark' } as const;
const ICT = 'Asia/Ho_Chi_Minh';
const WHEN_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: ICT,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The created time in ICT, as text (the list and detail show ICT and say so). */
export function whenText(date: Date): string {
  return WHEN_FORMAT.format(date);
}

/** "r12" for a release seq. */
export function releaseLabel(seq: number): string {
  return `r${seq}`;
}

/** A link to this screen with the given view. Parameters are encoded; an absent one is left out. */
export function releasesHref(params: { cursor?: number; release?: string; compare?: string } = {}): string {
  const search = new URLSearchParams();
  if (params.release !== undefined) search.set('release', params.release);
  if (params.compare !== undefined) search.set('compare', params.compare);
  if (params.cursor !== undefined) search.set('cursor', String(params.cursor));
  const query = search.toString();
  return query === '' ? RELEASES_ROUTE : `${RELEASES_ROUTE}?${query}`;
}

/** The channels pointing at a release, as text. Empty is "None". */
export function channelsText(channels: readonly ReleaseChannelRef[]): string {
  if (channels.length === 0) return 'None';
  return channels.map((channel) => `${channel.projectKey} ${channel.name} (${channel.policy})`).join('; ');
}

/** The option list for the compare selects: one per release on the page, newest first. */
export function optionsOf(releases: readonly ReleaseSummary[]): ReleasesOptionView[] {
  return releases.map((release) => ({ value: release.id, label: releaseLabel(release.seq) }));
}

/** The token names a stored doc carries, as text. A doc without a values object is not counted as zero. */
function valuesText(doc: unknown): string {
  if (typeof doc !== 'object' || doc === null || !('values' in doc)) return 'Unreadable';
  const values = (doc as { values: unknown }).values;
  if (typeof values !== 'object' || values === null) return 'Unreadable';
  const count = Object.keys(values).length;
  return count === 1 ? '1 token name' : `${count} token names`;
}

/** The list view of one page. `cursor` is the page's own cursor (null on the first page). */
export function buildReleasesListView(
  page: ReleaseListPage,
  opts: { owner: boolean; cursor: number | null },
): Extract<ReleasesScreenView, { kind: 'list' }> {
  const rows: ReleaseListRowView[] = page.releases.map((release) => ({
    label: releaseLabel(release.seq),
    when: whenText(release.createdAt),
    whenIso: release.createdAt.toISOString(),
    items: itemsText(release.itemCount),
    channels: channelsText(release.channels),
    notes: opts.owner ? (release.notes ?? null) : null,
    openHref: releasesHref({ release: release.id }),
  }));
  return {
    kind: 'list',
    focusKey: `list:${opts.cursor ?? 'first'}`,
    owner: opts.owner,
    rows,
    emptyText: page.releases.length === 0 && opts.cursor === null ? 'No releases yet. Nothing has been published.' : null,
    olderHref: page.nextCursor === null ? null : releasesHref({ cursor: page.nextCursor }),
    newestHref: opts.cursor === null ? null : releasesHref(),
    options: optionsOf(page.releases),
  };
}

/** One release. The checksum, notes and creator are the owner's only: they are not set for anyone else. */
export function buildReleaseDetailView(
  detail: ReleaseDetail,
  opts: { owner: boolean; options: readonly ReleasesOptionView[] },
): Extract<ReleasesScreenView, { kind: 'detail' }> {
  const label = releaseLabel(detail.seq);
  const chips = [
    { label: 'Items', value: itemsText(detail.itemCount) },
    { label: 'Size', value: sizeText(detail.sizeBytes) },
    { label: 'Needs package', value: detail.minPackage },
    ...(opts.owner && detail.checksum !== undefined ? [{ label: 'Checksum', value: detail.checksum }] : []),
  ];
  return {
    kind: 'detail',
    focusKey: `detail:${detail.id}`,
    heading: `Release ${label}`,
    owner: opts.owner,
    when: whenText(detail.createdAt),
    whenIso: detail.createdAt.toISOString(),
    chips,
    channels: channelsText(detail.channels),
    notes: opts.owner ? (detail.notes ?? null) : null,
    items: detail.items.map((item) => ({
      item: `${item.kind}/${item.key}`,
      scope: scopeLabel(item.scope),
      values: valuesText(item.doc),
    })),
    itemsEmptyText: detail.items.length === 0 ? 'No items in this release that you can see.' : null,
    release: detail.id,
    options: opts.options,
    backHref: releasesHref(),
  };
}

/**
 * The comparison of two releases, from the one in the path to the other. Counts and rows cover only the items the
 * viewer can see (the read filters first). A comparison with no differing value says so.
 */
export function buildReleaseCompareView(
  diff: ReleaseDiff,
  opts: { owner: boolean; options: readonly ReleasesOptionView[] },
): Extract<ReleasesScreenView, { kind: 'compare' }> {
  const from = releaseLabel(diff.before.seq);
  const to = releaseLabel(diff.after.seq);
  const visibility = opts.owner ? '' : ' Only the items you can see are counted.';
  const count = diff.changedItems === 1 ? '1 item changed' : `${diff.changedItems} items changed`;
  const rows: ReleaseCompareRowView[] = diff.rows.map((row) => ({
    item: row.key,
    scope: scopeLabel(row.scope),
    token: row.name,
    mode: MODE_LABEL[row.mode],
    before: row.before ?? 'Not set',
    after: row.after ?? 'Removed',
  }));
  const none = opts.owner
    ? `No token value differs between ${from} and ${to}.`
    : `No token value you can see differs between ${from} and ${to}.`;
  return {
    kind: 'compare',
    focusKey: `compare:${diff.before.id}:${diff.after.id}`,
    heading: 'Compare releases',
    summary: `From ${from} to ${to}: ${count}.${visibility}`,
    rows,
    emptyText: rows.length === 0 ? none : null,
    options: opts.options,
    from: diff.before.id,
    to: diff.after.id,
    backHref: releasesHref(),
  };
}

/** The not-found and not-available states. Same heading and back link on each; the text names no cause. */
export function buildReleasesMessageView(kind: ReleasesMessageView['kind']): ReleasesMessageView {
  return kind === 'not-found'
    ? {
        kind,
        focusKey: 'not-found',
        message: 'That release, or one of the releases in this comparison, was not found.',
        backHref: releasesHref(),
      }
    : {
        kind,
        focusKey: 'not-available',
        message: 'Release history is shown to members assigned to a project.',
        backHref: releasesHref(),
      };
}
