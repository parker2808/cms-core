import { PROSE_MARKDOWN_MAX_DEPTH, ProseRenderError } from './constants';

const LIST_BLOCKQUOTE_PAIR = /^-\s+>\s+/;

function blockquoteDepth(line: string): number {
  const prefix = /^(?:>\s*)+/.exec(line.trimStart());
  if (!prefix) return 0;
  return prefix[0].match(/>/g)?.length ?? 0;
}

function listBlockquoteChainDepth(line: string): number {
  let rest = line.trimStart();
  let pairs = 0;
  while (LIST_BLOCKQUOTE_PAIR.test(rest)) {
    pairs += 1;
    rest = rest.replace(LIST_BLOCKQUOTE_PAIR, '');
  }
  return pairs * 2;
}

function listMarkerRunDepth(line: string): number {
  const run = /^(?:-\s+)+/.exec(line.trimStart());
  if (!run) return 0;
  const markers = run[0].match(/-\s+/g)?.length ?? 0;
  if (run[0].length >= 2001) {
    return PROSE_MARKDOWN_MAX_DEPTH + 1;
  }
  return markers;
}

function indentListDepth(line: string): number {
  const match = /^(\s*)[-*+]\s/.exec(line);
  if (!match?.[1]) return 0;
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
      listMarkerRunDepth(line),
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