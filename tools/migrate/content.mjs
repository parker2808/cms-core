import process from 'node:process';

import { readTree, validateTreeForPublish } from '@parker2808/cms-core/tree';
import { z } from 'zod';

import { parseCmsBlockTypes } from './cms-block-types.mjs';
import { hostBlocks, hostRegistry } from './host-registry.mjs';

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
  const types = parseCmsBlockTypes(configured);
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