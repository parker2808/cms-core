import { BadRequestException } from '@nestjs/common';
import type { ComponentRegistry, TreeDocument, TreeNode } from '@parker2808/cms-core/tree';
import { z } from 'zod';

// The B2 publication subset of lil.p HOST_TREE_REGISTRY. Keep component keys in
// sync with tools/migrate/host-registry.mjs and fixtures/public-host-registry-keys.json.
const localized = (max?: number) => z.object({
  en: z.string().min(1).max(max ?? 10000), vi: z.string().max(max ?? 10000).optional(),
});
const route = z.enum(['/', '/about', '/projects', '/notes', '/contact']);
const cta = z.object({ label: localized(48), href: route });

export const hostTreeRegistry: ComponentRegistry = {
  hero: { role: 'h1', props: z.object({
    primaryCta: cta, secondaryCta: cta.optional(),
    showDiagram: z.boolean(), showAvailability: z.boolean(),
  }) },
  'page-header': { role: 'h1', props: z.object({
    eyebrow: localized(48), title: localized(120), intro: localized(400).optional(),
  }) },
  prose: { role: 'optional', props: z.object({
    heading: z.object({ title: localized(120) }).optional(),
    body: localized(), aside: localized().optional(),
  }) },
};

export function assertHostTreeComponents(tree: TreeDocument): void {
  const pending: TreeNode[] = [tree.root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'component' && !Object.hasOwn(hostTreeRegistry, node.componentType)) {
      throw new BadRequestException('Unsupported public host component');
    }
    if (node.type === 'legacy-component') {
      throw new BadRequestException('Unrenderable public host component');
    }
    if (node.type === 'page') pending.push(...node.sections);
    else if (node.type === 'section' || node.type === 'column') pending.push(...node.content);
    else if (node.type === 'row') pending.push(...node.columns);
    else if (node.type === 'grid') pending.push(...node.items);
  }
}
