import type { OwnerActionsView, RestoreLineView, RollbackOptionView } from '../../client/release-actions.ts';
import { SHARED_SCOPE, TOKEN_DRAFT_KEY, TOKEN_DRAFT_KIND } from '../tokens/read-tokens.ts';
import { sanitizeStoredDoc } from '../tokens/token-doc.ts';
import type { OwnerActionsRead } from './release-actions-read.ts';
import { compareText } from './release-doc.ts';
import { scopeLabel } from './review-screen.ts';

// S5 U4: the text of the owner's move and restore dialogs, built from the read in release-actions-read.ts. Pure: no DB,
// route or React import. Every sentence a dialog shows is built here, so the client module only lays them out and the
// tests check the wording against the rules (a latest channel advances again; restore overwrites every non-archived
// draft; a scope the release lacks is emptied; names the restore drops are named). A channel move can point a channel
// forward or back, so the dialog says "move", never "roll back".

export const ROLLBACK_UNAVAILABLE_TEXT = 'The channels could not be read, so moving a channel is not available right now.';
export const RESTORE_UNAVAILABLE_TEXT = 'The drafts could not be read, so restoring is not available right now.';

export type OwnerActionsScreenInput = {
  release: { id: string; seq: number };
  /** The release's items as the detail shows them (the owner sees all of them). */
  items: ReadonlyArray<{ kind: string; scope: string; key: string; doc: unknown }>;
  /** The owner's read, or null when it could not be made (both dialogs then say they are unavailable). */
  read: OwnerActionsRead | null;
};

function fromText(channel: OwnerActionsRead['channels'][number]): string {
  if (channel.releaseId === null) return 'no release';
  if (channel.releaseSeq === null) return 'a release that cannot be read';
  return `r${channel.releaseSeq}`;
}

function rollbackSummary(channel: OwnerActionsRead['channels'][number], target: string, label: string): string {
  const move = `${label} moves from ${fromText(channel)} to ${target}.`;
  if (channel.policy === 'latest') {
    return `${move} This channel is latest, so the next publish advances it to the newest release again. Holding it at ${target} needs its policy changed to pinned, which is not available on this screen yet.`;
  }
  return `${move} This channel is pinned, so it stays at ${target} until it is moved again.`;
}

function rollbackOptions(read: OwnerActionsRead, release: { id: string; seq: number }): RollbackOptionView[] {
  const target = `r${release.seq}`;
  return read.channels
    .filter((channel) => channel.projectStatus === 'active' && channel.releaseId !== release.id)
    .sort((a, b) => compareText(a.projectKey, b.projectKey) || compareText(a.name, b.name))
    .map((channel) => {
      const label = `${channel.projectKey} ${channel.name}`;
      return {
        value: `${channel.projectKey}/${channel.name}`,
        label,
        summary: rollbackSummary(channel, target, label),
        revision: channel.revision,
      };
    });
}

function restoreLine(scope: string, item: OwnerActionsScreenInput['items'][number] | undefined, target: string): RestoreLineView {
  if (item === undefined) {
    return {
      scope: scopeLabel(scope),
      effect: `Emptied: ${target} holds no values for it.`,
      dropped: null,
    };
  }
  const { orphans, invalid } = sanitizeStoredDoc(item.doc);
  const named = [
    ...orphans.map((name) => `${name} (not in this package)`),
    ...invalid.map((name) => `${name} (invalid)`),
  ];
  return {
    scope: scopeLabel(scope),
    effect: `Overwritten with the ${target} values.`,
    dropped: named.length === 0 ? null : `Not carried over: ${named.join(', ')}.`,
  };
}

function restoreView(input: OwnerActionsScreenInput, read: OwnerActionsRead): OwnerActionsView['restore'] {
  const target = `r${input.release.seq}`;
  const activeKeys = read.projects
    .filter((project) => project.status === 'active')
    .map((project) => project.key)
    .sort(compareText);
  const archivedKeys = read.projects
    .filter((project) => project.status !== 'active')
    .map((project) => project.key)
    .sort(compareText);
  const itemFor = (scope: string) =>
    input.items.find((item) => item.kind === TOKEN_DRAFT_KIND && item.scope === scope && item.key === TOKEN_DRAFT_KEY);
  return {
    targetLabel: target,
    lines: [SHARED_SCOPE, ...activeKeys].map((scope) => restoreLine(scope, itemFor(scope), target)),
    archivedText:
      archivedKeys.length === 0 ? null : `Not restored, because archived: ${archivedKeys.join(', ')}.`,
    expectedDraftSetChecksum: read.draftSetChecksum,
    unavailableText: null,
  };
}

function unavailableRestore(target: string, text: string): OwnerActionsView['restore'] {
  return { targetLabel: target, lines: [], archivedText: null, expectedDraftSetChecksum: null, unavailableText: text };
}

/**
 * The owner's move and restore views for one release. Built only for the owner: the page never calls it otherwise.
 * The channels and the drafts are read apart: when the channels cannot be read, both dialogs are unavailable; when only
 * the drafts cannot be read, restore is unavailable and the move dialog still works.
 */
export function buildOwnerActionsView(input: OwnerActionsScreenInput): OwnerActionsView {
  const target = `r${input.release.seq}`;
  if (input.read === null) {
    return {
      rollback: { targetLabel: target, options: [], unavailableText: ROLLBACK_UNAVAILABLE_TEXT },
      restore: unavailableRestore(target, RESTORE_UNAVAILABLE_TEXT),
    };
  }
  const options = rollbackOptions(input.read, input.release);
  return {
    rollback: {
      targetLabel: target,
      options,
      unavailableText:
        options.length === 0
          ? `No channel in an active project points at another release, so none can be moved to ${target}.`
          : null,
    },
    restore:
      input.read.draftSetChecksum === null
        ? unavailableRestore(target, RESTORE_UNAVAILABLE_TEXT)
        : restoreView(input, input.read),
  };
}
