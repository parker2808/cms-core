import { type ComponentRegistry, readTree, type TreeDocument, type TreeNode } from '@parker2808/cms-core/tree';
import { z } from 'zod';

// Match tools/migrate/host-registry.mjs and fixtures/public-host-registry-keys.json.
function localized(max = 10000) {
  return z.object({ en: z.string().min(1).max(max), vi: z.string().max(max).optional() });
}
const route = z.enum(['/', '/about', '/projects', '/notes', '/contact']);

export const hostBlocks = {
  hero: { role: 'h1', props: z.object({
    primaryCta: z.object({ label: localized(48), href: route }),
    secondaryCta: z.object({ label: localized(48), href: route }).optional(),
    showDiagram: z.boolean(), showAvailability: z.boolean(),
  }) },
  'page-header': { role: 'h1', props: z.object({
    eyebrow: localized(48), title: localized(120), intro: localized(400).optional(),
  }) },
  prose: { role: 'optional', props: z.object({
    heading: z.object({ title: localized(120) }).optional(),
    body: localized(), aside: localized().optional(),
  }) },
} satisfies ComponentRegistry;

export function validHostTree(value: unknown): value is TreeDocument {
  const parsed = readTree(value, hostBlocks);
  if (!parsed.ok) return false;
  const pending: TreeNode[] = [parsed.value.root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'component' && !Object.hasOwn(hostBlocks, node.componentType)) return false;
    if (node.type === 'legacy-component') return false;
    if (node.type === 'page') pending.push(...node.sections);
    else if (node.type === 'section' || node.type === 'column') pending.push(...node.content);
    else if (node.type === 'row') pending.push(...node.columns);
    else if (node.type === 'grid') pending.push(...node.items);
  }
  return true;
}

export function initialTree(): TreeDocument {
  return { schemaVersion: 1, root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [
    { id: 'section', type: 'section', responsive: { base: {} }, content: [
      { id: 'page-header', type: 'component', componentType: 'page-header', responsive: { base: {
        eyebrow: { en: 'Page', vi: 'Trang' }, title: { en: 'New page', vi: 'Trang mới' },
      } } },
    ] },
  ] } };
}
