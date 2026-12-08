import { PROSE_MARKDOWN_MAX_DEPTH, ProseRenderError } from './constants';

export function assertMarkdownDepthWithinLimit(markdown: string, maxDepth = PROSE_MARKDOWN_MAX_DEPTH): void {
  let maxSeen = 0;
  for (const line of markdown.split('\n')) {
    const prefix = /^(?:>\s*)+/.exec(line.trimStart());
    if (!prefix) continue;
    const depth = prefix[0].match(/>/g)?.length ?? 0;
    if (depth > maxSeen) maxSeen = depth;
    if (maxSeen > maxDepth) {
      throw new ProseRenderError(
        'PROSE_MARKDOWN_TOO_DEEP',
        `Markdown exceeds nesting depth ${maxDepth}`,
      );
    }
  }
}