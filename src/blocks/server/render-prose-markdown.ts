import rehypeSanitize from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

import {
  PROSE_MARKDOWN_MAX_LENGTH,
  ProseRenderError,
} from './constants';
import { assertMarkdownDepthWithinLimit } from './markdown-depth';
import { rehypeSecureResources } from './rehype-secure-resources';
import { buildProseSanitizeSchema } from './sanitize-schema';

export type RenderProseMarkdownOptions = {
  /** P5-R8: when set, `https` images from these hosts are kept; otherwise images are dropped. */
  imageAllowedHosts?: readonly string[];
};

export function renderProseMarkdown(
  markdown: string,
  options: RenderProseMarkdownOptions = {},
): string {
  if (typeof markdown !== 'string') {
    throw new ProseRenderError('PROSE_RENDER_FAILED', 'Markdown must be a string');
  }
  if (markdown.length > PROSE_MARKDOWN_MAX_LENGTH) {
    throw new ProseRenderError(
      'PROSE_MARKDOWN_TOO_LONG',
      `Markdown exceeds ${PROSE_MARKDOWN_MAX_LENGTH} characters`,
    );
  }
  assertMarkdownDepthWithinLimit(markdown);
  const hosts = options.imageAllowedHosts;
  const imageHosts =
    hosts && hosts.length > 0
      ? new Set(hosts.map((host) => host.trim().toLowerCase()).filter(Boolean))
      : undefined;
  const includeImages = Boolean(imageHosts && imageHosts.size > 0);
  try {
    const file = unified()
      .use(remarkParse)
      .use(remarkRehype, { allowDangerousHtml: false })
      .use(rehypeSanitize, buildProseSanitizeSchema(includeImages))
      .use(rehypeSecureResources, { imageAllowedHosts: imageHosts })
      .use(rehypeStringify)
      .processSync(markdown);
    return String(file).trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Prose render failed';
    throw new ProseRenderError('PROSE_RENDER_FAILED', message);
  }
}