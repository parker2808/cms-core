import type { TreeNode } from '@parker2808/cms-core/tree';

import type { BlockCatalog } from '../ports';

export type BuiltinPaletteKind =
  | 'section'
  | 'row'
  | 'grid'
  | 'heading'
  | 'paragraph'
  | 'image'
  | 'button'
  | 'divider'
  | 'spacer';

export type PaletteKind = BuiltinPaletteKind | string;

const BUILTIN_KINDS: BuiltinPaletteKind[] = [
  'section',
  'row',
  'grid',
  'heading',
  'paragraph',
  'image',
  'button',
  'divider',
  'spacer',
];

export function paletteKinds(catalog: BlockCatalog): PaletteKind[] {
  return [...BUILTIN_KINDS, ...catalog.hostComponentKinds];
}

export function newNode(
  kind: PaletteKind,
  id: () => string,
  catalog: BlockCatalog,
  locale: 'en' | 'vi' = 'en',
): TreeNode {
  const nodeId = id();
  const responsive = (base: Record<string, string | number>) => ({ base });
  switch (kind) {
    case 'section':
      return { id: nodeId, type: 'section', responsive: responsive({}), content: [] };
    case 'row':
      return {
        id: nodeId,
        type: 'row',
        responsive: responsive({}),
        columns: [
          { id: id(), type: 'column', responsive: responsive({ span: 1 }), content: [] },
          { id: id(), type: 'column', responsive: responsive({ span: 1 }), content: [] },
        ],
      };
    case 'grid':
      return { id: nodeId, type: 'grid', responsive: responsive({ columns: 2 }), items: [] };
    case 'heading':
      return {
        id: nodeId,
        type: 'component',
        componentType: kind,
        responsive: responsive({ text: locale === 'vi' ? 'Tiêu đề' : 'Heading', level: 2 }),
      };
    case 'paragraph':
      return {
        id: nodeId,
        type: 'component',
        componentType: kind,
        responsive: responsive({
          text: locale === 'vi' ? 'Viết nội dung tại đây.' : 'Write something meaningful here.',
        }),
      };
    case 'image':
      return {
        id: nodeId,
        type: 'component',
        componentType: kind,
        responsive: responsive({
          src: '/placeholder.svg',
          alt: locale === 'vi' ? 'Hình giữ chỗ' : 'Placeholder image',
        }),
      };
    case 'button':
      return {
        id: nodeId,
        type: 'component',
        componentType: kind,
        responsive: responsive({ label: locale === 'vi' ? 'Khám phá' : 'Explore', href: '/' }),
      };
    case 'divider':
      return { id: nodeId, type: 'component', componentType: kind, responsive: responsive({}) };
    case 'spacer':
      return {
        id: nodeId,
        type: 'component',
        componentType: kind,
        responsive: responsive({ size: 'md' }),
      };
    default: {
      const defaults = catalog.hostDefaults(kind);
      if (!defaults) {
        throw new Error(`Unknown palette kind: ${kind}`);
      }
      return {
        id: nodeId,
        type: 'component',
        componentType: kind,
        responsive: {
          base: structuredClone(defaults) as Record<string, string | number | boolean>,
        },
      };
    }
  }
}