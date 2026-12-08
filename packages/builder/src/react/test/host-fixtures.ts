import type { ComponentRegistry } from '@parker2808/cms-core/tree';

import { BLOCK_REGISTRY } from '../../../test/fixtures/host-blocks/block-registry.constant';
import type { BlockCatalog } from '../../core/ports';

export { BLOCK_REGISTRY };

export const testHostCatalog: BlockCatalog = {
  hostComponentKinds: Object.keys(BLOCK_REGISTRY),
  hostDefaults(componentType: string) {
    const entry = BLOCK_REGISTRY[componentType as keyof typeof BLOCK_REGISTRY];
    return entry?.defaults as Record<string, unknown> | undefined;
  },
};

export function testHostRegistry(): ComponentRegistry {
  return Object.fromEntries(
    Object.values(BLOCK_REGISTRY).map((definition) => [
      definition.type,
      { props: definition.props },
    ]),
  );
}

/** Host field-key labels used in tests (not locale-specific; mirrors lil.p next-intl stub). */
export const testHostFieldLabelsStub: Record<string, string> = {
  'admin.blocks.hero.ctaLabel': 'CTA label',
  'admin.blocks.field.href': 'URL liên kết',
  'admin.blocks.heading.title': 'Tiêu đề',
};