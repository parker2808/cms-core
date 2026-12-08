# Part 7: Pages

Status: PROPOSAL, not approved. Part 7 of 10. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Revision notes. 8 Dec 2026: round-2 review fixes (R1 to R6). 8 Dec 2026: round-1 review fixes (F1 to F14).

## 1. Summary and scope

- **P7-R1** A Studio page is a **per-project layout template**: a package tree of base components, generic blocks and **named slots**. Real content and project-specific blocks enter slots on the project side at render; Studio sees only slot name, flags and sample data (stripped at publish).
- **P7-R2** The slot is a new base component of the package, so the tree version is not bumped. The composer is the shared `packages/builder`. SEO v1 is title and description in EN and VI only.
- Principle: Studio owns layout, the project owns content. The slot is the smallest contract between them: a name and a few flags.

| Based on | Source | Consequence |
|---|---|---|
| Page = template plus slots with sample data | decided G | Slot is the key element; sample data never leaves Studio |
| Studio does not know project-specific blocks | decided U | Where a project block is needed use a slot; palette has no lil.p blocks |
| Builder at `packages/builder`; HTML5 drag-drop plus keyboard | decided T, K | Studio writes adapters for storage, i18n, UI kit |
| Tree v1, limits, `validateTreeForPublish`, `applyTreeOperation` | existing in repo | Reuse, do not rewrite |
| Editors edit project-scoped items | decided P2.4 | Pages are per-project so editors may edit |

| In scope | Out of scope |
|---|---|
| Page model, slot, sample data, SEO v1, page lifecycle | Routes and content of the project site |
| Composer, palette, per-breakpoint editing, rejection reasons | Publish and shared preview (Part 8) |
| List, composer, settings screens | Extended SEO (P7.2), shared page templates (P7.1) |

## 2. Page and slot model

Data flow (proposed): Draft page -> publish -> Release page -> delivery -> project `renderTree`; project content and its own blocks fill `slots`. Sample data exists only in Studio.

| ID | Rule | Proposal | Reason |
|---|---|---|---|
| P7-R3 | What a slot is | New base component `slot` in cms-core `./blocks`; render takes a `slots` map (ADR-29) | No tree version bump; projects read releases with the existing reader |
| P7-R4 | Slot name | Unique in the page, kebab-case, max 32. `name`, `required`, and `providesH1` are **base-only** and cannot be overridden per breakpoint | Project maps by name |
| P7-R5 | What a slot accepts | Studio does not restrict; the project decides (P7.5) | Studio does not know project blocks (U) |
| P7-R6 | Required | Flag `required`; if the project fills nothing, the project side warns; Studio cannot check | Check where the data is |
| P7-R7 | h1 | Flag `providesH1`: Studio counts it as one h1 in `validateTreeForPublish` (P7.3) | Keeps "exactly one h1" when the h1 is in project content |
| P7-R8 | Reserved space | `minHeight` so layout does not jump when the project fills slowly | `layout-shift-fix` |
| P7-R9 | Sample data | Draft only; publish strips `sample` (ADR-30) | Studio holds no real content (G); samples never reach the site |
| P7-R10 | Page ownership | Per project; shared templates later (P7.1, ADR-31) | Routes and content are always per-project |
| P7-R11 | Route | `routeHint` for preview only; the project maps `pageKey` to a URL | Studio does not manage site URLs |

## 3. Composer, SEO, lifecycle

- **P7-R12 Composer**: `packages/builder`; tree left, canvas center, properties right; operations via `applyTreeOperation` (insert, move, delete, duplicate, property, clear-override); undo and redo exist.
- **P7-R13 Palette**: section, row, grid, column, 7 enabled base components, 3 generic blocks, slot. Phase 2 adds Fragments (Part 6).
- **P7-R14 Breakpoints**: edit at base, override at mobile, tablet, desktop; canvas widths 390, 768, 1440.
- **P7-R15 Rejection reasons** always text: `INVALID_SLOT`, h1 lock, required lock, over `maxPerPage`, tree limit exceeded.
- **P7-R16 SEO v1** (P7.2): title and description in EN and VI with character counters and preview; a missing language blocks publish. Extending needs a snapshot version bump and a `migrate`.
- **P7-R17 Lifecycle** (P7.4): `active` then `archived`; a page never published can be deleted; a published page can only be archived. Archived pages are excluded from new releases; old releases still contain them.
- **P7-R18 Autosave** through `DraftAutosave` (500 ms, P8.5); states saved, dirty, saving, conflict always visible.

## 4. Data and API sketch

Package: add `slot` to `./blocks` and a `slots` parameter to `renderTree` (public contract change, v0.2.0, owner approval). Studio: shared `Draft`, no new tables.

```ts
// 1) Package (./blocks, ./react): new base component `slot` (ADR-29). TREE_VERSION unchanged.
export const slotBlock = defineBlock({
  type: 'slot', version: 1,
  props: z.object({
    name: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),     // unique in the page
    required: z.boolean().default(false),
    providesH1: z.boolean().default(false),               // P7.3: Studio counts it as one h1
    minHeight: z.enum(['none', 'sm', 'md', 'lg']).default('md'),   // reserved space, avoids layout shift
    sample: LocalizedText.optional(),                     // preview only; stripped at publish (ADR-30)
  }).strict(),
  role: 'optional', refs: [],
});
// renderTree(tree, { registry, slots: { [name]: ReactNode } })
//   slot present in `slots` -> render project content; absent -> empty (production) or sample frame (preview)

// 2) Studio: Draft(kind='page', scope=projectKey, key=pageKey)   (P7.1: pages are per project)
export const PageDoc = z.object({
  schemaVersion: z.literal(1),
  pageKey: pageKeySchema,                 // kebab-case, max 64 (existing)
  title: z.object({ en: z.string().max(80), vi: z.string().max(80) }),   // name in Studio
  routeHint: z.string().max(200).optional(),  // preview only; the project decides the real route
  tree: TreeDocumentV1,                   // package readTree
  seo: z.object({                          // P7.2: v1 only title and description EN, VI (matches current snapshot)
    title: z.object({ en: z.string().max(70), vi: z.string().max(70) }),
    description: z.object({ en: z.string().max(160), vi: z.string().max(160) }),
  }).strict(),
  status: z.enum(['active', 'archived']),
}).strict();

// GET    /api/studio/projects/:project/pages?cursor=&status=
// POST   /api/studio/projects/:project/pages            { pageKey, title, from?: 'blank' | { duplicate: pageKey } }
// GET    /api/studio/projects/:project/pages/:page
// PUT    /api/studio/drafts/page/:project/:page          (shared draft route, expectedRevision)
// POST   /api/studio/projects/:project/pages/:page/archive | /restore
// DELETE /api/studio/projects/:project/pages/:page       (only if never published, P7.4)
// Tree operation errors (from applyTreeOperation): INVALID_SLOT, LOCKED_H1, LOCKED_REQUIRED, MAX_PER_PAGE, TREE_LIMIT
```

## 5. Permissions (mapped to Part 2)

| Operation | Part 2 action | owner | editor (project) | viewer (project) |
|---|---|---|---|---|
| View list, composer, settings | `project.read` | yes | yes | yes |
| Create, edit, duplicate, archive, restore, delete unpublished page | `draft.edit` on project | yes | yes | no |
| Publish | `release.publish` | yes | no | no |

- **P7-R19** Every route has `:project` in the path; the service always finds a page by the pair (project, pageKey) so cross-project reads are impossible (IDOR). No permission means 404.

## 6. Edge cases

| ID | Situation | Proposed handling |
|---|---|---|
| P7-E1 | Two h1 (a heading and a slot with `providesH1`) | Block publish, point at the two nodes |
| P7-E2 | No h1 | Block publish (existing rule) |
| P7-E3 | Duplicate slot name in a page | Block at save in Studio (S2 calls the same package check); `validateTreeForPublish` rejects again at publish as a second guard |
| P7-E4 | Project fills no required slot | Studio cannot know; the project reader warns; Studio preview shows a sample frame |
| P7-E5 | Generic block exceeds `maxPerPage` | Operation rejected with a reason |
| P7-E6 | Page over 500 nodes or 256 KiB | Blocked locally; server re-checks |
| P7-E7 | Missing VI SEO or label | Block publish |
| P7-E8 | pageKey equals an archived page's key | Cannot reuse a pageKey within a project |
| P7-E9 | Duplicate a page with slots | Slot names kept; sample data copied |
| P7-E10 | Archived project | Pages read-only |

## 7. Threats

| ID | Threat | Level | Mitigation |
|---|---|---|---|
| P7-T1 | Read or edit another project's page by changing `:project` (IDOR) | high | Query by (project, pageKey) after `can()`; role-table tests |
| P7-T2 | Sample data treated as content and shipped to the site | mid | Publish strips `sample`; test that the envelope contains no `sample` |
| P7-T3 | Huge tree slows editor and publish | mid | Existing limits checked on both sides |
| P7-T4 | XSS through node text or SEO | mid | Renderer escapes by default; Markdown per Part 5 |

## 8. Wireframes (proposed, not human-approved)

**WF-7.1 Page list** (`/projects/lil-p/pages`)
- Header "Pages · lil.p" with project select (lil.p, site-hai) and "Create page"; chips Active (6), Archived (1). Page is a per-project layout template (G, P7.1); real content comes from the project through slots.
- Table: pageKey | Name | Nodes | Slots | Release | Draft | Updated | Open. Rows: `home` "Home" 41 nodes, 3 slots, r12, edited, yesterday; `contact` "Contact" 18, 2, r12, unchanged, 3 Dec; `about` "About" 9, 5, not published, new, today. Slots = regions the project fills; Release = version on the production channel.
- States: 0 pages ("No pages. Create a blank page or duplicate"); archived project (all read-only); viewer (view only, Create hidden).
- Modal Create page: pageKey (`pricing`; kebab-case, max 64, immutable), Start from chips "Blank page" or "Duplicate: home"; buttons Create, Cancel.

**WF-7.2 Page composer** (`/projects/lil-p/pages/home`)
- Header "home · lil.p"; width toggles 390, 768, 1440; buttons Settings and "Review & publish" (Part 8, owner only; disabled for an editor or a viewer with chip "owner only"). `packages/builder` composer with a Studio adapter; HTML5 drag-drop plus keyboard (K).
- Tree: page > section(page-header) > section > slot `projects-list` (required) > section(prose) > section > slot `contact` > section(cta-band). Palette: section, row, heading, button, slot, prose (enabled base components, enabled generic blocks, slot; Fragments in phase 2). No lil.p project blocks (U).
- Canvas: slots render as dotted frames with sample text (e.g. "Projects list from lil.p"); Studio does not know real content.
- Properties for a slot: base row shows `name` (`projects-list`), Required (yes), Provides h1 (no); per-breakpoint overrides apply only to `minHeight` and sample text, not to `name`, `required`, or `providesH1` (P7-R4). Reserved height (md), Sample EN, VI.
- States: rejected operation (text reason: INVALID_SLOT, h1 lock, over maxPerPage, over 500 nodes); h1 (exactly one h1 per breakpoint; a slot with providesH1 counts); 409 (page changed in another tab: keep mine, reload, export file); autosave (saved, saving, local state; offline kept locally).

**WF-7.3 Page settings and SEO** (`/projects/lil-p/pages/home/settings`)
- v1 SEO is title and description in EN and VI only (P7.2); canonical, OG image, robots later because they need a snapshot bump.
- Card SEO EN: Title (42 of 70) `Parker · Frontend engineer`; Description (118 of 160) `Projects and notes.`; search result preview. Card SEO VI: Title empty shows "Missing VI title: blocks publish"; description. Card General: Studio name EN, VI (`Home` / `Trang chủ`); route hint `/` (preview only); "Archive page" disabled with "Already published, can only archive (P7.4)".
- States: never-published page shows a Delete button (P7.4); editor can edit SEO for pages in own projects.

## 9. Tests, impact and order

| Test | Where |
|---|---|
| `slot` renders with and without content; reserved height | package test (renderer) |
| `validateTreeForPublish` counts `providesH1` | package test |
| Publish strips `sample` | Studio service test |
| IDOR by project; 404 when unauthorized | route test |
| Composer: drag-drop, keyboard, 430 px, axe | Playwright on the build |

| Impact | Part |
|---|---|
| `slot` and `slots` in the package; lil.p passes content through `slots` | Part 1 (v0.2.0); lil.p at step S10 |
| Publish validates pages, strips samples, calls `expandFragments` | Parts 8, 6 |
| Builder B1 to B5 | Part 1 (builder section) |

Order: `slot` in S1; builder B1, B2 in parallel with S2 to S3; Pages screens in S8 with B5.

## 10. ADRs (all proposed)

- **ADR-29 Slot is a base component of the package, not a new node type.** Decision: `slot` in `./blocks`; `renderTree` accepts `slots`. Alternative: new tree node type (bump `TREE_VERSION`, write migrate, change reader). Trade-off: slot follows component rules (role, maxPerPage).
- **ADR-30 Sample data never enters a release.** Decision: publish strips `sample`. Alternative: ship samples as fallback content (Studio becomes a content holder, against G). Trade-off: the project must provide its own empty state for each slot.
- **ADR-31 Pages are per-project; the composer is shared.** Decision: page scope = project key; composer = `packages/builder`. Alternative: shared pages across projects (routes and content differ, confusing). Trade-off: reuse of layouts across projects goes through fragments (Part 6) or duplication.

## 11. Risks

| ID | Risk | Level | Mitigation |
|---|---|---|---|
| P7-K1 | lil.p pages are mostly project-specific blocks so Studio pages become mostly slots | mid | Stated in Part 1 (U); owner confirms expectation |
| P7-K2 | Extracting the builder from lil.p costs more than estimated | mid | B1 to B5 feature-flagged and parallel (Part 1) |
| P7-K3 | SEO limited to title and description | low | P7.2; bump snapshot later |

## 12. Open questions

P7.1 (page templates per project; shared later), P7.2 (SEO v1 minimal), P7.3 (`providesH1`), P7.4 (delete only unpublished), P7.5 (slot accepts anything): all default pending; see [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). WF-7.1 to WF-7.3 are proposed.

## 13. Part 7 acceptance checklist (for reviewers)

- [ ] ADR-29, P7-R7: slot as a component and the h1 rule with `providesH1` are consistent with `validateTreeForPublish`.
- [ ] ADR-30, P7-T2: `sample` never appears in a release or delivery envelope.
- [ ] P7-R19, P7-T1: no route resolves a page without the project in the lookup.
- [ ] Package changes (`slot`, `slots`) are additive and keep lil.p compatible.
