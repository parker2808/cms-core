import type { ReviewActionsView, ReviewRevertView, ReviewScreenView } from '../../client/review-view.ts';
import { SHARED_SCOPE } from '../tokens/read-tokens.ts';
import { ratioText } from '../tokens/tokens-screen.ts';
import type { ReleaseCheckIssue } from './release-checks.ts';
import type { ReleaseReview, ReviewSampleSource } from './review.ts';
import { buildReviewSample } from './review-sample.ts';

// S5 U1: the text of the owner's review (ReleaseReview from review.ts) for the Review and publish page.
// Pure: no DB, route or React import. Every string the page shows is built here, so the client module
// only lays it out. Blocking issues are named as blocking, warnings as warnings, and nothing is shown by
// colour alone. The screen shows no notes, checksums or creator, which the review does not return either.
// S5 U1b: the before and after sample comes from the same transaction (ReviewSampleSource), see review-sample.ts.

type Head = ReleaseReview['head'];
type Channel = ReleaseReview['channels'][number];

const CHANGE_LABEL = { added: 'Added', changed: 'Changed', removed: 'Removed' } as const;
const MODE_LABEL = { light: 'Light', dark: 'Dark' } as const;
const MIB = 1024 * 1024;

/** Size as text in KiB, or MiB from one mebibyte. Used for document, release and limit sizes. */
export function sizeText(bytes: number): string {
  return bytes >= MIB ? `${(bytes / MIB).toFixed(2)} MiB` : `${(bytes / 1024).toFixed(1)} KiB`;
}

/** "1 item" or "N items". */
export function itemsText(count: number): string {
  return count === 1 ? '1 item' : `${count} items`;
}

/** "Shared" for the shared layer, otherwise the project key as stored. */
export function scopeLabel(scope: string): string {
  return scope === SHARED_SCOPE ? 'Shared' : scope;
}

function releaseText(head: Head): string {
  return head.releaseId === null ? 'No release yet.' : `Latest release r${head.seq}.`;
}

function channelNow(channel: Channel, head: Head): string {
  if (channel.releaseId === null) return 'No release';
  return channel.releaseId === head.releaseId ? `r${head.seq}` : 'An earlier release';
}

/**
 * The notice for a review with no changed draft. When other blocking issues exist (a held draft, for
 * example), no draft is "unchanged": the notice says the publishable change is missing and points at Checks.
 * Otherwise the nothing-to-publish wording applies, with the first-release case named.
 */
function nothingText(head: Head, othersBlocking: boolean): string {
  if (othersBlocking) return 'No publishable change. Fix the blocking issues in Checks first.';
  return head.releaseId === null
    ? 'Nothing to publish yet: there is no token value to release.'
    : `Nothing to publish: no draft differs from r${head.seq}.`;
}

/**
 * The notice that replaces the value diff when it is empty. With other blocking issues (a held draft, for
 * example) "no value differs" would be untrue for the held draft, so the notice points at Checks instead.
 */
function diffEmptyText(head: Head, othersBlocking: boolean): string {
  if (othersBlocking) return 'No publishable value change. See Checks.';
  return head.releaseId === null ? 'No token values to release yet.' : 'No token value differs from the latest release.';
}

/** One check as a sentence. Every field is text the page renders, never a value that is not shown elsewhere. */
export function checkText(issue: ReleaseCheckIssue, head: Head): string {
  switch (issue.code) {
    case 'unknown_item':
      return `Unknown item ${issue.kind}/${issue.key} in ${scopeLabel(issue.scope)}.`;
    case 'unparseable_doc':
      return `${scopeLabel(issue.scope)}: the ${issue.key} document cannot be read.`;
    case 'invalid_value':
      return `${scopeLabel(issue.scope)}: invalid values: ${issue.names.join(', ')}.`;
    case 'render_failed':
      return `${scopeLabel(issue.scope)}: the tokens cannot be turned into CSS.`;
    case 'contrast_text':
      return `${scopeLabel(issue.scope)}, ${MODE_LABEL[issue.mode]}: ${issue.pair.fg} on ${issue.pair.bg} is ${ratioText(issue.ratio)}:1, under the 4.5:1 text minimum.`;
    case 'size_doc':
      return `${scopeLabel(issue.scope)} ${issue.key}: the document is ${sizeText(issue.sizeBytes)}, over the ${sizeText(issue.limit)} limit.`;
    case 'size_release':
      return `The release is ${sizeText(issue.sizeBytes)}, over the ${sizeText(issue.limit)} limit. Largest: ${issue.largest
        .map((item) => `${item.kind}/${item.key} in ${scopeLabel(item.scope)}`)
        .join('; ')}.`;
    case 'no_changes':
      return nothingText(head, false);
    case 'orphan_names':
      return `${scopeLabel(issue.scope)}: names not in this package, so they are not released: ${issue.names.join(', ')}.`;
    case 'contrast_ui':
      return `${scopeLabel(issue.scope)}, ${MODE_LABEL[issue.mode]}: ${issue.pair.fg} on ${issue.pair.bg} is ${ratioText(issue.ratio)}:1, under the 3:1 UI minimum.`;
    case 'min_package':
      return `${issue.projectKey} declares ${issue.declared ?? 'no'} package version; this release needs ${issue.minPackage} or later.`;
  }
}

/** Whether publish is blocked, as text. Other blocking issues win over the nothing-to-publish reason. */
function publishNote(othersBlocking: boolean, nothingToPublish: boolean): string {
  if (othersBlocking) return 'Publishing is blocked until the blocking issues are fixed.';
  if (nothingToPublish) return 'Publishing is blocked: there is nothing to publish.';
  return 'No blocking issues. Publish is available below.';
}

/**
 * The release notes the Publish dialog starts with (S5 U2, WF-8.1 "optional release notes"). They name the changed
 * scopes from the diff, so the owner can keep or edit them. Empty when nothing changed; bounded when many scopes
 * changed, so a long list stays a short note.
 */
export function suggestedNotes(changes: ReleaseReview['changes']): string {
  if (changes.length === 0) return '';
  const labels = [...new Set(changes.map((change) => scopeLabel(change.scope)))];
  const text = `Token changes in ${labels.join(', ')}.`;
  return text.length <= 500 ? text : `Token changes in ${labels.length} scopes.`;
}

/**
 * The Revert control of one changed row (S5 U2). Revert needs a release to restore from, so with none the row has no
 * control (the service answers no_release). An item missing from the latest release is emptied by revert, and the text
 * says so before the owner confirms; an item that is in the release gets that release's values. The draft revision is
 * the one the review read, so a draft saved since then is refused as stale.
 */
function revertFor(change: ReleaseReview['changes'][number], head: Head): ReviewRevertView | null {
  if (head.releaseId === null) return null;
  const effect =
    change.type === 'added'
      ? `This item is not in r${head.seq}, so reverting empties its draft. Nothing is published.`
      : `The draft takes the values of r${head.seq}. Nothing is published.`;
  return { scopeKey: change.scope === SHARED_SCOPE ? null : change.scope, expectedRevision: change.revision, effect };
}

/** The owner's publish controls: the next release number, the checksum the review computed, and why publish is off. */
function actionsFor(review: ReleaseReview, disabled: string | null): ReviewActionsView {
  return {
    nextSeq: review.head.seq + 1,
    draftSetChecksum: review.draftSetChecksum,
    suggestedNotes: suggestedNotes(review.changes),
    disabledReason: disabled,
  };
}

/**
 * The page's view of a review. Pure: the same review and sample source always give the same view. `sample` is
 * the S5 U1b input (the documents from the review's transaction and the page's scope query); without it the view
 * carries no sample.
 */
export function buildReviewScreenView(
  review: ReleaseReview,
  sample?: { source: ReviewSampleSource; requested: string | undefined },
  options: { actions: boolean } = { actions: false },
): ReviewScreenView {
  const { head } = review;
  const nothingToPublish = review.checks.blocking.some((issue) => issue.code === 'no_changes');
  const blocking = review.checks.blocking.filter((issue) => issue.code !== 'no_changes');
  const othersBlocking = blocking.length > 0;
  // A channel does not move while publish is blocked, for any reason, so the table must not say it will.
  const blocked = othersBlocking || nothingToPublish;
  const changesEmpty = review.changes.length === 0;
  // The Blocking list must not read "No blocking issues." while publish is blocked. With other issues, those
  // are the reasons; with only the nothing-to-publish case, that sentence is the reason.
  const blockingText = othersBlocking
    ? blocking.map((issue) => checkText(issue, head))
    : nothingToPublish
      ? [nothingText(head, false)]
      : [];
  return {
    latest: releaseText(head),
    next: `The next release would be r${head.seq + 1}.`,
    size: `The next release would hold ${itemsText(review.itemCount)}, ${sizeText(review.sizeBytes)}.`,
    noChanges: changesEmpty ? nothingText(head, othersBlocking) : null,
    changes: review.changes.map((change) => ({
      item: `${change.kind}/${change.key}`,
      scope: scopeLabel(change.scope),
      change: CHANGE_LABEL[change.type],
      revision: `revision ${change.revision}`,
      revert: options.actions ? revertFor(change, head) : null,
    })),
    actions: options.actions ? actionsFor(review, review.canPublish ? null : publishNote(othersBlocking, nothingToPublish)) : null,
    diffEmpty: diffEmptyText(head, othersBlocking),
    diff: review.diff.map((row) => ({
      scope: scopeLabel(row.scope),
      token: row.name,
      mode: MODE_LABEL[row.mode],
      before: row.before ?? 'Not set',
      after: row.after ?? 'Removed',
    })),
    blocking: blockingText,
    warnings: review.checks.warnings.map((issue) => checkText(issue, head)),
    publishNote: publishNote(othersBlocking, nothingToPublish),
    channels: review.channels.map((channel) => ({
      channel: `${channel.projectKey} ${channel.channelName}`,
      now: channelNow(channel, head),
      moves: blocked ? 'Does not move: publish is blocked' : `r${head.seq + 1}`,
    })),
    sample: sample === undefined ? null : buildReviewSample({ review, source: sample.source, requested: sample.requested }),
  };
}
