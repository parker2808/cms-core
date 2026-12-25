import type { OwnerActionsView } from '../../client/release-actions.ts';
import type {
  ReleaseCompareChoicesView,
  ReleaseCompareRowView,
  ReleaseListRowView,
  ReleasesMessageView,
  ReleasesOptionView,
  ReleasesScreenView,
} from '../../client/releases-view.ts';
import type { ReleaseChannelRef, ReleaseDetail, ReleaseDiff, ReleaseListPage } from './read-releases.ts';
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

/** Shown in place of the compare choices when the first page of releases could not be read. */
export const CHOICES_UNAVAILABLE_TEXT = 'The release choices could not load, so comparing is not available right now.';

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

/** The token names a stored doc carries, as text. A doc without a values object is not counted as zero. */
function valuesText(doc: unknown): string {
  if (typeof doc !== 'object' || doc === null || !('values' in doc)) return 'Unreadable';
  const values = (doc as { values: unknown }).values;
  if (typeof values !== 'object' || values === null) return 'Unreadable';
  const count = Object.keys(values).length;
  return count === 1 ? '1 token name' : `${count} token names`;
}

function releaseCountText(count: number): string {
  return count === 1 ? '1 release' : `${count} releases`;
}

/**
 * The compare choices for one view. `onPage` is the list view, whose choices are the releases on that page; the
 * detail and comparison views offer the newest page of releases. `exclude` is the release already chosen (not
 * offered again). A comparison needs one choice besides the chosen release, and two on the list. When there are
 * not enough choices, or the page could not be read, `unavailableText` replaces the form and says why.
 */
export function buildCompareChoices(
  page: ReleaseListPage | null,
  opts: { exclude: string | null; onPage: boolean },
): ReleaseCompareChoicesView {
  if (page === null) {
    return { options: [], note: CHOICES_UNAVAILABLE_TEXT, unavailableText: CHOICES_UNAVAILABLE_TEXT };
  }
  const count = page.releases.length;
  const olderNote = page.nextCursor === null ? '' : ' Older releases cannot be picked here.';
  let note: string;
  if (count === 0) {
    note = opts.onPage ? 'There are no releases on this page to choose from.' : 'There are no releases to choose from.';
  } else if (count === 1) {
    note = opts.onPage ? `There is one release on this page.${olderNote}` : 'There is one release to choose from.';
  } else if (opts.onPage) {
    note = `Choices are the ${releaseCountText(count)} on this page.${olderNote}`;
  } else if (page.nextCursor === null) {
    note = `Choices are all ${releaseCountText(count)}.`;
  } else {
    note = `Choices are the newest ${releaseCountText(count)}. Older releases cannot be picked here.`;
  }
  const options: ReleasesOptionView[] = page.releases
    .filter((release) => release.id !== opts.exclude)
    .map((release) => ({ value: release.id, label: releaseLabel(release.seq) }));
  const needed = opts.exclude === null ? 2 : 1;
  let unavailableText: string | null = null;
  if (options.length < needed) {
    unavailableText =
      opts.exclude === null
        ? 'Comparing needs at least two releases on this page.'
        : 'There is no other release to compare with.';
  }
  return { options, note, unavailableText };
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
  let emptyText: string | null = null;
  if (page.releases.length === 0) {
    emptyText =
      opts.cursor === null ? 'No releases yet. Nothing has been published.' : 'There are no older releases.';
  }
  return {
    kind: 'list',
    focusKey: `list:${opts.cursor ?? 'first'}`,
    owner: opts.owner,
    rows,
    emptyText,
    olderHref: page.nextCursor === null ? null : releasesHref({ cursor: page.nextCursor }),
    newestHref: opts.cursor === null ? null : releasesHref(),
    compare: buildCompareChoices(page, { exclude: null, onPage: true }),
  };
}

/**
 * One release. The checksum, notes and creator are the owner's only: they are not set for anyone else. `choices` is
 * the newest page of releases, or null when that page could not be read (the release still shows, without the form).
 * `compareEmpty` is true when the query had a compare key with nothing chosen.
 */
export function buildReleaseDetailView(
  detail: ReleaseDetail,
  opts: { owner: boolean; choices: ReleaseListPage | null; compareEmpty: boolean; actions?: OwnerActionsView | null },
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
    compare: buildCompareChoices(opts.choices, { exclude: detail.id, onPage: false }),
    compareNotice: opts.compareEmpty ? 'Choose a release to compare with.' : null,
    // Owner only: the actions are built for the owner and left out for anyone else.
    actions: opts.owner ? (opts.actions ?? null) : null,
    backHref: releasesHref(),
  };
}

/**
 * The comparison of two releases, always ordered oldest to newest by seq, whichever one the path named. The rows are
 * turned to match (a diff read the other way swaps before and after), and the columns are labelled with the release
 * numbers. Counts and rows cover only the items the viewer can see (the read filters first).
 */
export function buildReleaseCompareView(
  diff: ReleaseDiff,
  opts: { owner: boolean; choices: ReleaseListPage | null },
): Extract<ReleasesScreenView, { kind: 'compare' }> {
  const reversed = diff.before.seq > diff.after.seq;
  const older = reversed ? diff.after : diff.before;
  const newer = reversed ? diff.before : diff.after;
  const from = releaseLabel(older.seq);
  const to = releaseLabel(newer.seq);
  const visibility = opts.owner ? '' : ' Only the items you can see are counted.';
  const count = diff.changedItems === 1 ? '1 item changed' : `${diff.changedItems} items changed`;
  const rows: ReleaseCompareRowView[] = diff.rows.map((row) => {
    const before = reversed ? row.after : row.before;
    const after = reversed ? row.before : row.after;
    return {
      item: row.key,
      scope: scopeLabel(row.scope),
      token: row.name,
      mode: MODE_LABEL[row.mode],
      before: before ?? 'Not set',
      after: after ?? 'Removed',
    };
  });
  const none = opts.owner
    ? `No token value differs between ${from} and ${to}.`
    : `No token value you can see differs between ${from} and ${to}.`;
  return {
    kind: 'compare',
    focusKey: `compare:${older.id}:${newer.id}`,
    heading: 'Compare releases',
    summary: `From ${from} to ${to}: ${count}.${visibility}`,
    beforeLabel: from,
    afterLabel: to,
    rows,
    emptyText: rows.length === 0 ? none : null,
    compare: buildCompareChoices(opts.choices, { exclude: older.id, onPage: false }),
    from: older.id,
    to: newer.id,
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
