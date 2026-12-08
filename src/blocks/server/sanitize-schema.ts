import { defaultSchema } from 'rehype-sanitize';

type SanitizeSchema = {
  tagNames: string[];
  attributes: Record<string, string[]>;
  protocols: Record<string, string[]>;
  clobber: string[];
  clobberPrefix: string;
  strip: string[];
};

/** P5-R5 allowlist: no raw HTML tags beyond this set; no images unless callers pass hosts. */
export function buildProseSanitizeSchema(includeImages: boolean): SanitizeSchema {
  const tagNames = [
    'p',
    'h2',
    'h3',
    'h4',
    'ul',
    'ol',
    'li',
    'strong',
    'em',
    'code',
    'pre',
    'a',
    'blockquote',
  ];
  if (includeImages) tagNames.push('img');
  return {
    ...defaultSchema,
    tagNames,
    attributes: {
      a: ['href'],
      ...(includeImages ? { img: ['src', 'alt'] } : {}),
    },
    protocols: {
      href: ['https'],
      ...(includeImages ? { src: ['https'] } : {}),
    },
    clobber: defaultSchema.clobber ?? [],
    clobberPrefix: defaultSchema.clobberPrefix ?? '',
    strip: defaultSchema.strip ?? ['script'],
  };
}