import { PROSE_MARKDOWN_MAX_DEPTH, ProseRenderError } from './constants';

const MARKER_RUN_CHAR_LIMIT = 2001;
const LIST_BLOCKQUOTE_PAIR = /^(?:[-*+]\s+>\s+|\d+[.)]\s+>\s+)/;
const BLOCKQUOTE_LIST_PAIR = /^>\s+(?:[-*+]\s+|\d+[.)]\s+)/;
const LIST_ITEM_PREFIX = /^(?:-\s+|\*\s+|\+\s+|\d+[.)]\s+)/;

function blockquoteDepth(line: string): number {
  const prefix = /^(?:>\s*)+/.exec(line.trimStart());
  if (!prefix) return 0;
  return prefix[0].match(/>/g)?.length ?? 0;
}

function listBlockquoteChainDepth(line: string): number {
  let rest = line.trimStart();
  let pairs = 0;
  while (LIST_BLOCKQUOTE_PAIR.test(rest) || BLOCKQUOTE_LIST_PAIR.test(rest)) {
    pairs += 1;
    if (LIST_BLOCKQUOTE_PAIR.test(rest)) {
      rest = rest.replace(LIST_BLOCKQUOTE_PAIR, '');
    } else {
      rest = rest.replace(BLOCKQUOTE_LIST_PAIR, '');
    }
  }
  return pairs * 2;
}

function consecutiveListMarkerDepth(line: string): number {
  let rest = line.trimStart();
  let markers = 0;
  let markerChars = 0;
  while (LIST_ITEM_PREFIX.test(rest)) {
    const match = LIST_ITEM_PREFIX.exec(rest);
    if (!match) break;
    markers += 1;
    markerChars += match[0].length;
    rest = rest.slice(match[0].length);
  }
  if (markers > 0 && markerChars > MARKER_RUN_CHAR_LIMIT) {
    return PROSE_MARKDOWN_MAX_DEPTH + 1;
  }
  return markers;
}

function indentListDepth(line: string): number {
  const match = /^(\s*)[-*+]\s/.exec(line);
  if (!match?.[1]) {
    const ordered = /^(\s*)\d+[.)]\s/.exec(line);
    if (!ordered?.[1]) return 0;
    const spaces = ordered[1].replace(/\t/g, '    ').length;
    return Math.floor(spaces / 2) + 1;
  }
  const spaces = match[1].replace(/\t/g, '    ').length;
  return Math.floor(spaces / 2) + 1;
}

export function assertMarkdownDepthWithinLimit(
  markdown: string,
  maxDepth = PROSE_MARKDOWN_MAX_DEPTH,
): void {
  let maxSeen = 0;
  for (const line of markdown.split('\n')) {
    const depth = Math.max(
      blockquoteDepth(line),
      listBlockquoteChainDepth(line),
      consecutiveListMarkerDepth(line),
      indentListDepth(line),
    );
    if (depth > maxSeen) maxSeen = depth;
    if (maxSeen > maxDepth) {
      throw new ProseRenderError(
        'PROSE_MARKDOWN_TOO_DEEP',
        `Markdown exceeds nesting depth ${maxDepth}`,
      );
    }
  }
}