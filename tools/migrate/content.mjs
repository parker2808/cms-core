import process from 'node:process';

import { readTree, validateTreeForPublish } from '@parker2808/cms-core/tree';
import { z } from 'zod';

const localized = (max) => z.object({
  en: z.string().min(1).max(max), vi: z.string().max(max).optional(),
});
const localizedMarkdown = z.object({ en: z.string().min(1), vi: z.string().optional() });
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
// Mirror the public host's BLOCK_REGISTRY prop and layout contracts. Keep this
// explicit so a source block cannot be copied into a target that drops its body.
const heading = z.object({ eyebrow: localized(48).optional(), title: localized(120),
  intro: localized(400).optional(), iconKey: z.string().optional(),
  link: cta.optional() });
const withHeading = z.object({ heading: heading.optional() });
const hostBlocks = {
  hero: { props: hostRegistry.hero.props, layouts: ['SPLIT_7_5', 'ONE'] },
  'page-header': { props: hostRegistry['page-header'].props, layouts: ['ONE'] },
  'cta-band': { props: z.object({ title: localized(120), intro: localized(400).optional(),
    showEmail: z.boolean(), showSocial: z.boolean() }), layouts: ['ONE'] },
  'stat-band': { props: withHeading.extend({ variant: z.enum(['default', 'compact']),
    statIds: z.array(z.number().int()) }), layouts: ['ONE'] },
  'tech-marquee': { props: withHeading, layouts: ['ONE'] },
  'featured-case': { props: withHeading.extend({ projectId: z.number().int().nullable() }), layouts: ['ONE'] },
  'domain-grid': { props: withHeading, layouts: ['FOUR', 'TWO'] },
  'case-grid': { props: withHeading.extend({ source: z.enum(['latest', 'featured', 'manual']),
    projectIds: z.array(z.number().int()), domainSlug: z.string().optional(),
    limit: z.number().int().min(1).max(6) }), layouts: ['THREE', 'TWO', 'ONE'] },
  process: { props: withHeading.extend({ showPrinciples: z.boolean() }), layouts: ['TWO', 'ONE'] },
  'skill-groups': { props: withHeading, layouts: ['THREE', 'ONE'] },
  'post-list': { props: withHeading.extend({ limit: z.number().int().min(1).max(6),
    tag: z.string().optional() }), layouts: ['ONE', 'TWO', 'THREE'] },
  'about-intro': { props: z.object({ eyebrow: localized(48), showCity: z.boolean(),
    showAvailability: z.boolean() }), layouts: ['SPLIT_4_8', 'ONE'] },
  timeline: { props: withHeading, layouts: ['ONE'] },
  'principle-list': { props: withHeading, layouts: ['TWO', 'ONE'] },
  'education-list': { props: withHeading, layouts: ['ONE', 'TWO'] },
  'cv-download': { props: withHeading, layouts: ['ONE'] },
  prose: { props: z.object({ heading: heading.optional(), body: localizedMarkdown,
    aside: localizedMarkdown.optional() }), layouts: ['ONE', 'SPLIT_8_4'] },
  'projects-browser': { props: z.object({ showFeatured: z.boolean(),
    pageSize: z.number().int().min(1).max(24) }), layouts: ['TWO', 'THREE'] },
  'notes-browser': { props: z.object({ showFeatured: z.boolean(),
    pageSize: z.number().int().min(1).max(24) }), layouts: ['ONE'] },
  'contact-form': { props: z.object({ eyebrow: localized(48), title: localized(120),
    intro: localized(400).optional() }), layouts: ['TWO', 'ONE'] },
};
const seo = z.strictObject({ seoTitleEn: z.string().nullable(), seoTitleVi: z.string().nullable(),
  seoDescriptionEn: z.string().nullable(), seoDescriptionVi: z.string().nullable() });
const blockType = z.string().regex(/^[a-z][a-z0-9-]*$/).max(48);
const blockKey = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(48);
const block = z.strictObject({ type: blockType, key: blockKey,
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
  const definition = Object.hasOwn(hostBlocks, value?.type) ? hostBlocks[value.type] : null;
  if (!block.safeParse(value).success || !definition || value.schemaVersion !== 1 ||
    !definition.layouts.includes(value.layout) || !definition.props.safeParse(value.props).success) {
    throw new TypeError('Legacy block is not valid for the public host');
  }
}

export function assertRuntimeBlockTypes(snapshot, configured = process.env.CMS_BLOCK_TYPES) {
  const types = new Set(configured?.split(',').map((type) => type.trim()).filter(Boolean));
  const published = new Set(snapshot.page.map((page) => page.publishedVersionId).filter((id) => id !== null));
  for (const version of snapshot.page_version) {
    if (!published.has(version.id)) continue;
    const legacy = legacyVersion.safeParse(version.snapshot);
    if (legacy.success && legacy.data.blocks.some((value) => !types.has(value.type))) {
      throw new TypeError('Published legacy block is disabled by CMS_BLOCK_TYPES');
    }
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
