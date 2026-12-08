/** Matches `localizedTextSchema` markdown field cap in `prose` props. */
export const PROSE_MARKDOWN_MAX_LENGTH = 5000;

/** Nesting guard for blockquote prefixes, list markers, and `- >` chains before remark runs. */
export const PROSE_MARKDOWN_MAX_DEPTH = 32;

export class ProseRenderError extends Error {
  readonly code: 'PROSE_RENDER_FAILED' | 'PROSE_MARKDOWN_TOO_LONG' | 'PROSE_MARKDOWN_TOO_DEEP';

  constructor(
    code: 'PROSE_RENDER_FAILED' | 'PROSE_MARKDOWN_TOO_LONG' | 'PROSE_MARKDOWN_TOO_DEEP',
    message: string,
  ) {
    super(message);
    this.name = 'ProseRenderError';
    this.code = code;
  }
}