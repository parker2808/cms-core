import {
  BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable,
  NotFoundException, Param, Patch, Post, Put, Query, Req, UseGuards,
} from '@nestjs/common';
import { readTree, validateTreeForPublish } from '@parker2808/cms-core/tree';
import { z } from 'zod';

import type { AuthenticatedRequest } from './auth.js';
import { SessionGuard } from './auth.js';
import { parseCmsBlockTypes } from './cms-block-types.js';
import { Database } from './database.js';
import { BlockSurface, LayoutPreset, Prisma } from './generated/prisma/client.js';
import { assertHostTreeComponents, hostTreeRegistry } from './host-tree.js';
import { assertMediaReferences } from './media-policy.js';
import { enqueueRevalidateDelivery } from './revalidate/outbox.js';

const pageKey = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const revision = z.string().regex(/^(0|[1-9][0-9]*)$/).refine((value) => BigInt(value) <= 9223372036854775807n);
const locale = z.enum(['en', 'vi']);
const seo = z.strictObject({
  seoTitleEn: z.string().nullable(), seoTitleVi: z.string().nullable(),
  seoDescriptionEn: z.string().nullable(), seoDescriptionVi: z.string().nullable(),
});
const createPage = z.strictObject({ key: pageKey, title: z.string().max(120).nullable().optional(), locale });
const draftInput = z.strictObject({ expectedRevision: revision, tree: z.json() });
const metadataInput = seo.partial().extend({ expectedRevision: revision });
const blockInput = z.strictObject({
  id: z.number().int().positive().optional(), type: z.string().regex(/^[a-z][a-z0-9-]*$/).max(48),
  key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(48),
  schemaVersion: z.number().int().positive(), props: z.record(z.string(), z.json()),
  layout: z.enum(LayoutPreset), surface: z.enum(BlockSurface),
  sortOrder: z.number().int(), isVisible: z.boolean(),
});
const blocksInput = z.strictObject({ expectedRevision: revision, blocks: z.array(blockInput).max(500) });
const publishInput = z.strictObject({ expectedRevision: revision, note: z.string().max(200).optional() });
type Snapshot = { seo: z.infer<typeof seo>; blocks: z.infer<typeof blockInput>[] };
type TreeSnapshot = { format: 'tree'; snapshotVersion: 1; seo: z.infer<typeof seo>; tree: unknown };

function parse<Value>(schema: z.ZodType<Value>, value: unknown): Value {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException('Invalid CMS request');
  return result.data;
}

function keyOf(value: string): string {
  return parse(pageKey, value).toUpperCase();
}

function checkRevision(actual: bigint, expected: string): void {
  if (actual.toString() !== expected || actual === 9223372036854775807n) {
    throw new ConflictException({ code: 'CONFLICT', revision: actual.toString() });
  }
}

function seoOf(page: { seoTitleEn: string | null; seoTitleVi: string | null;
  seoDescriptionEn: string | null; seoDescriptionVi: string | null }) {
  return { seoTitleEn: page.seoTitleEn, seoTitleVi: page.seoTitleVi,
    seoDescriptionEn: page.seoDescriptionEn, seoDescriptionVi: page.seoDescriptionVi };
}

function localizedSeo(snapshot: Snapshot | TreeSnapshot, language: 'en' | 'vi') {
  const english = snapshot.seo.seoTitleEn?.trim();
  const vietnamese = snapshot.seo.seoTitleVi?.trim();
  const lang = language === 'vi' && vietnamese ? 'vi' : 'en';
  const title = lang === 'vi' ? vietnamese : english;
  const description = lang === 'vi' ? snapshot.seo.seoDescriptionVi : snapshot.seo.seoDescriptionEn;
  return { title: title ?? null, description: description ?? null, lang };
}

function localizedProps(value: unknown, language: 'en' | 'vi'): unknown {
  if (Array.isArray(value)) return value.map((item) => localizedProps(item, language));
  if (!value || typeof value !== 'object') return value;
  const fields = value as Record<string, unknown>;
  if (typeof fields.en === 'string' && (fields.vi === undefined || typeof fields.vi === 'string')) {
    return language === 'vi' && typeof fields.vi === 'string' && fields.vi.trim()
      ? fields.vi : fields.en;
  }
  return Object.fromEntries(Object.entries(fields).map(([key, child]) => [key, localizedProps(child, language)]));
}

@Injectable()
export class PagesService {
  constructor(@Inject(Database) private readonly database: Database) {}

  private async requirePage(key: string) {
    const page = await this.database.page.findUnique({ where: { key: keyOf(key) },
      include: { blocks: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }, publishedVersion: true } });
    if (!page) throw new NotFoundException();
    return page;
  }

  async create(input: unknown) {
    const body = parse(createPage, input);
    const key = keyOf(body.key);
    if (await this.database.page.findUnique({ where: { key } })) throw new ConflictException('Page exists');
    const page = await this.database.page.create({ data: {
      key, title: body.title ?? null, locale: body.locale,
    } });
    return { key: page.key.toLowerCase(), draftTreeRevision: page.draftTreeRevision.toString() };
  }

  async list() {
    const pages = await this.database.page.findMany({ orderBy: { id: 'asc' } });
    return pages.map((page) => ({ key: page.key.toLowerCase(),
      draftTreeRevision: page.draftTreeRevision.toString(), publishedAt: page.publishedAt?.toISOString() ?? null }));
  }

  async getDraft(key: string) {
    const page = await this.requirePage(key);
    return { key: page.key.toLowerCase(), title: page.title, locale: page.locale, ...seoOf(page),
      draftTree: page.draftTree, draftTreeRevision: page.draftTreeRevision.toString(),
      blocks: page.blocks, publishedVersion: page.publishedVersion?.version ?? null,
      publishedAt: page.publishedAt?.toISOString() ?? null };
  }

  async saveTree(key: string, input: unknown) {
    const body = parse(draftInput, input);
    const parsed = readTree(body.tree, hostTreeRegistry);
    if (!parsed.ok) throw new BadRequestException({ code: parsed.code });
    assertHostTreeComponents(parsed.value);
    await assertMediaReferences(parsed.value);
    const page = await this.requirePage(key);
    checkRevision(page.draftTreeRevision, body.expectedRevision);
    const changed = await this.database.page.updateMany({ where: {
      id: page.id, draftTreeRevision: page.draftTreeRevision,
    }, data: { draftTree: parsed.value as Prisma.InputJsonValue, draftTreeRevision: { increment: 1 } } });
    if (changed.count !== 1) throw new ConflictException('Draft changed');
    return { mode: 'tree', revision: (page.draftTreeRevision + 1n).toString(), tree: parsed.value };
  }

  async updateMetadata(key: string, input: unknown) {
    const body = parse(metadataInput, input);
    const page = await this.requirePage(key);
    checkRevision(page.draftTreeRevision, body.expectedRevision);
    const { expectedRevision, ...fields } = body;
    void expectedRevision;
    const changed = await this.database.page.updateMany({ where: { id: page.id,
      draftTreeRevision: page.draftTreeRevision }, data: { ...fields, draftTreeRevision: { increment: 1 } } });
    if (changed.count !== 1) throw new ConflictException('Draft changed');
    return this.getDraft(key);
  }

  async updateBlocks(key: string, input: unknown) {
    const body = parse(blocksInput, input);
    const ids = body.blocks.map((block) => block.id).filter((id): id is number => id !== undefined);
    if (new Set(ids).size !== ids.length ||
        new Set(body.blocks.map((block) => block.key)).size !== body.blocks.length) {
      throw new BadRequestException('Duplicate block identity');
    }
    const allowed = parseCmsBlockTypes(process.env.CMS_BLOCK_TYPES);
    if (body.blocks.some((block) => !allowed.has(block.type))) throw new BadRequestException('Unknown block type');
    await assertMediaReferences(body.blocks);
    await this.database.$transaction(async (tx) => {
      const page = await tx.page.findUnique({ where: { key: keyOf(key) }, include: { blocks: true } });
      if (!page) throw new NotFoundException();
      if (page.draftTree !== null) throw new ConflictException('Tree draft is active');
      checkRevision(page.draftTreeRevision, body.expectedRevision);
      if (ids.some((id) => !page.blocks.some((block) => block.id === id))) throw new BadRequestException('Foreign block');
      const claim = await tx.page.updateMany({ where: { id: page.id,
        draftTreeRevision: page.draftTreeRevision }, data: { draftTreeRevision: { increment: 1 } } });
      if (claim.count !== 1) throw new ConflictException('Draft changed');
      await tx.pageBlock.deleteMany({ where: { pageId: page.id, id: { notIn: ids } } });
      for (const block of body.blocks) {
        const { id, ...fields } = block;
        const data = { ...fields, props: fields.props as Prisma.InputJsonValue };
        if (id) await tx.pageBlock.update({ where: { id }, data });
        else await tx.pageBlock.create({ data: { ...data, pageId: page.id } });
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    return this.getDraft(key);
  }

  async publish(key: string, input: unknown, actorId: string) {
    const body = parse(publishInput, input);
    return this.database.$transaction(async (tx) => {
      const page = await tx.page.findUnique({ where: { key: keyOf(key) },
        include: { blocks: { orderBy: { sortOrder: 'asc' } } } });
      if (!page) throw new NotFoundException();
      checkRevision(page.draftTreeRevision, body.expectedRevision);
      const publishedSeo = seoOf(page);
      if (!publishedSeo.seoTitleEn?.trim() || !publishedSeo.seoTitleVi?.trim()) {
        throw new BadRequestException('Both locale titles are required');
      }
      let snapshot: Snapshot | TreeSnapshot;
      if (page.draftTree !== null) {
        const tree = validateTreeForPublish(page.draftTree, hostTreeRegistry);
        if (!tree.ok) throw new BadRequestException({ code: tree.code });
        assertHostTreeComponents(tree.value);
        snapshot = { format: 'tree', snapshotVersion: 1, seo: publishedSeo, tree: tree.value };
      } else {
        const allowed = parseCmsBlockTypes(process.env.CMS_BLOCK_TYPES);
        if (!page.blocks.length || page.blocks.some((block) => !allowed.has(block.type))) {
          throw new BadRequestException('Unvalidated draft blocks');
        }
        snapshot = { seo: publishedSeo, blocks: page.blocks.map((block) => ({
          type: block.type, key: block.key, schemaVersion: block.schemaVersion,
          props: block.props as z.infer<typeof blockInput>['props'], layout: block.layout,
          surface: block.surface, sortOrder: block.sortOrder, isVisible: block.isVisible,
        })) };
      }
      await assertMediaReferences(snapshot);
      const claim = await tx.page.updateMany({ where: { id: page.id,
        draftTreeRevision: page.draftTreeRevision }, data: { draftTreeRevision: { increment: 1 } } });
      if (claim.count !== 1) throw new ConflictException('Draft changed');
      const latest = await tx.pageVersion.aggregate({ where: { pageId: page.id }, _max: { version: true } });
      const created = await tx.pageVersion.create({ data: {
        pageId: page.id, version: (latest._max.version ?? 0) + 1,
        snapshot: snapshot as Prisma.InputJsonValue, note: body.note,
        actor: { create: { adminUserId: actorId } },
      } });
      await tx.page.update({ where: { id: page.id }, data: {
        publishedVersionId: created.id, publishedAt: new Date(),
      } });
      await enqueueRevalidateDelivery(tx, { pageKey: key.toLowerCase(), version: created.version });
      return { key: key.toLowerCase(), version: created.version,
        revision: (page.draftTreeRevision + 1n).toString() };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async versions(key: string) {
    const page = await this.requirePage(key);
    return this.database.pageVersion.findMany({ where: { pageId: page.id },
      orderBy: { version: 'desc' }, select: { version: true, createdAt: true, note: true } });
  }

  async restore(key: string, version: number, input: unknown) {
    const { expectedRevision } = parse(z.strictObject({ expectedRevision: revision }), input);
    return this.database.$transaction(async (tx) => {
      const page = await tx.page.findUnique({ where: { key: keyOf(key) } });
      if (!page) throw new NotFoundException();
      checkRevision(page.draftTreeRevision, expectedRevision);
      const record = await tx.pageVersion.findUnique({ where: {
        pageId_version: { pageId: page.id, version },
      } });
      if (!record) throw new NotFoundException();
      const treeSnapshot = z.strictObject({ format: z.literal('tree'), snapshotVersion: z.literal(1),
        seo, tree: z.json() }).safeParse(record.snapshot);
      const legacySnapshot = z.strictObject({ seo, blocks: z.array(blockInput.omit({ id: true })) }).safeParse(record.snapshot);
      if (!treeSnapshot.success && !legacySnapshot.success) throw new BadRequestException('Invalid snapshot');
      const snapshot = treeSnapshot.success ? treeSnapshot.data : legacySnapshot.data!;
      await assertMediaReferences(snapshot);
      const claim = await tx.page.updateMany({ where: { id: page.id,
        draftTreeRevision: page.draftTreeRevision }, data: {
        ...snapshot.seo, draftTree: treeSnapshot.success
          ? treeSnapshot.data.tree as Prisma.InputJsonValue : Prisma.DbNull,
        draftTreeRevision: { increment: 1 },
      } });
      if (claim.count !== 1) throw new ConflictException('Draft changed');
      if (legacySnapshot.success) {
        await tx.pageBlock.deleteMany({ where: { pageId: page.id } });
        for (const block of legacySnapshot.data.blocks) await tx.pageBlock.create({
          data: { ...block, pageId: page.id, props: block.props as Prisma.InputJsonValue },
        });
      }
      return { key, revision: (page.draftTreeRevision + 1n).toString(),
        restoredFrom: version, publishedVersionId: page.publishedVersionId };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async getPublic(key: string, language: unknown) {
    const lang = parse(locale, language ?? 'en');
    const page = await this.database.page.findUnique({ where: { key: keyOf(key) },
      include: { publishedVersion: true } });
    if (!page?.publishedVersion || page.publishedVersion.pageId !== page.id) throw new NotFoundException();
    const treeSnapshot = z.strictObject({ format: z.literal('tree'), snapshotVersion: z.literal(1),
      seo, tree: z.json() }).safeParse(page.publishedVersion.snapshot);
    if (treeSnapshot.success) {
      const parsed = readTree(treeSnapshot.data.tree, hostTreeRegistry);
      if (!parsed.ok) throw new NotFoundException();
      try { assertHostTreeComponents(parsed.value); } catch { throw new NotFoundException(); }
      return { contractVersion: 1, publishedVersion: page.publishedVersion.version,
        page: { key, seo: localizedSeo(treeSnapshot.data, lang), tree: parsed.value } };
    }
    const parsed = z.strictObject({ seo, blocks: z.array(blockInput.omit({ id: true })) })
      .safeParse(page.publishedVersion.snapshot);
    if (!parsed.success) throw new NotFoundException();
    const allowed = parseCmsBlockTypes(process.env.CMS_BLOCK_TYPES);
    return { contractVersion: 1, publishedVersion: page.publishedVersion.version,
      page: { key, seo: localizedSeo(parsed.data, lang),
      blocks: parsed.data.blocks.filter((block) => block.isVisible && allowed.has(block.type))
        .sort((left, right) => left.sortOrder - right.sortOrder)
        .map((block, index) => {
          const useVi = lang === 'vi' && JSON.stringify(block.props).includes('"vi"') &&
            !JSON.stringify(block.props).includes('"vi":""');
          const blockLang = useVi ? 'vi' : 'en';
          return { id: index + 1, type: block.type, key: block.key, layout: block.layout,
            surface: block.surface, props: localizedProps(block.props, blockLang), lang: blockLang };
        }) } };
  }
}

@Controller('admin/pages')
@UseGuards(SessionGuard)
export class PagesController {
  constructor(@Inject(PagesService) private readonly pages: PagesService) {}
  @Get() list() { return this.pages.list(); }
  @Post() create(@Body() body: unknown) { return this.pages.create(body); }
  @Get(':key') get(@Param('key') key: string) { return this.pages.getDraft(key); }
  @Patch(':key') metadata(@Param('key') key: string, @Body() body: unknown) { return this.pages.updateMetadata(key, body); }
  @Put(':key/draft')
  save(@Param('key') key: string, @Body() body: unknown) { return this.pages.saveTree(key, body); }
  @Patch(':key/draft')
  patchDraft(@Param('key') key: string, @Body() body: unknown) { return this.pages.saveTree(key, body); }
  @Put(':key/blocks') blocks(@Param('key') key: string, @Body() body: unknown) { return this.pages.updateBlocks(key, body); }
  @Post(':key/publish') publish(@Param('key') key: string, @Body() body: unknown,
    @Req() request: AuthenticatedRequest) { return this.pages.publish(key, body, request.cmsUser!.id); }
  @Get(':key/versions') versions(@Param('key') key: string) { return this.pages.versions(key); }
  @Post(':key/versions/:version/restore') restore(@Param('key') key: string,
    @Param('version') version: string, @Body() body: unknown) {
    const parsed = parse(z.coerce.number().int().positive(), version);
    return this.pages.restore(key, parsed, body);
  }
}

@Controller('api/public/pages')
export class PublicPagesController {
  constructor(@Inject(PagesService) private readonly pages: PagesService) {}
  @Get(':key') get(@Param('key') key: string, @Query('locale') language: string) {
    return this.pages.getPublic(key, language);
  }
}
