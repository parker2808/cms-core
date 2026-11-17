import { readTree, validateTreeForPublish } from '@parker2808/cms-core/tree';
import { z } from 'zod';

const localized = (max) => z.object({
  en: z.string().min(1).max(max), vi: z.string().max(max).optional(),
});
const cta = z.object({
  label: localized(48), href: z.enum(['/', '/about', '/projects', '/notes', '/contact']),
});
const hostRegistry = {
  hero: { role: 'h1', props: z.object({ primaryCta: cta, secondaryCta: cta.optional(),
    showDiagram: z.boolean(), showAvailability: z.boolean() }) },
  'page-header': { role: 'h1', props: z.object({ eyebrow: localized(48),
    title: localized(120), intro: localized(400).optional() }) },
  prose: { role: 'optional', props: z.object({ heading: z.object({ title: localized(120) }).optional(),
    body: localized(10000), aside: localized(10000).optional() }) },
};
const hostTypes = new Set(['hero', 'page-header', 'cta-band', 'stat-band', 'tech-marquee',
  'featured-case', 'domain-grid', 'case-grid', 'process', 'skill-groups', 'post-list',
  'about-intro', 'timeline', 'principle-list', 'education-list', 'cv-download', 'prose',
  'projects-browser', 'notes-browser', 'contact-form']);
const seo = z.strictObject({ seoTitleEn: z.string().nullable(), seoTitleVi: z.string().nullable(),
  seoDescriptionEn: z.string().nullable(), seoDescriptionVi: z.string().nullable() });
const block = z.strictObject({ type: z.string(), key: z.string().min(1),
  schemaVersion: z.number().int().positive(), props: z.record(z.string(), z.json()),
  layout: z.enum(['ONE', 'TWO', 'THREE', 'FOUR', 'SPLIT_8_4', 'SPLIT_4_8', 'SPLIT_7_5']),
  surface: z.enum(['PLAIN', 'BAND']), sortOrder: z.number().int(), isVisible: z.boolean() });
const treeVersion = z.strictObject({ format: z.literal('tree'), snapshotVersion: z.literal(1),
  seo, tree: z.unknown() });
const legacyVersion = z.strictObject({ seo, blocks: z.array(block) });

function assertTree(tree, published) {
  const parsed = published ? validateTreeForPublish(tree, hostRegistry) : readTree(tree, hostRegistry);
  if (!parsed.ok) throw new TypeError('Tree is not valid for the public host');
  const pending = [parsed.value.root];
  while (pending.length) {
    const node = pending.pop();
    if (node.type === 'component' && !Object.hasOwn(hostRegistry, node.componentType)) {
      throw new TypeError('Unsupported public host component');
    }
    if (node.type === 'legacy-component') throw new TypeError('Unrenderable public host component');
    if (node.type === 'page') pending.push(...node.sections);
    else if (node.type === 'section' || node.type === 'column') pending.push(...node.content);
    else if (node.type === 'row') pending.push(...node.columns);
    else if (node.type === 'grid') pending.push(...node.items);
  }
}

function assertBlock(value) {
  if (!block.safeParse(value).success || !hostTypes.has(value.type)) {
    throw new TypeError('Legacy block is not valid for the public host');
  }
}

export function assertTargetContent(snapshot) {
  for (const page of snapshot.page) {
    if (page.draftTree !== null) assertTree(page.draftTree, false);
  }
  for (const version of snapshot.page_version) {
    const tree = treeVersion.safeParse(version.snapshot);
    if (tree.success) assertTree(tree.data.tree, true);
    else {
      const legacy = legacyVersion.safeParse(version.snapshot);
      if (!legacy.success) throw new TypeError('Unsupported Page version snapshot');
      legacy.data.blocks.forEach(assertBlock);
    }
  }
  for (const row of snapshot.page_block) {
    const { id, pageId, createdAt, updatedAt, ...content } = row;
    void id; void pageId; void createdAt; void updatedAt;
    assertBlock(content);
  }
  return snapshot;
}
