export const STUDIO_COMPONENTS = [
  'heading',
  'paragraph',
  'rich-text',
  'image',
  'button',
  'divider',
  'spacer',
  'page-header',
  'prose',
  'cta-band',
] as const;

export type StudioComponentType = (typeof STUDIO_COMPONENTS)[number];