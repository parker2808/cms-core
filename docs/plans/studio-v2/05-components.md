# Part 5: Components

Status: PROPOSAL, not approved. Part 5 of 10. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Revision notes. 8 Dec 2026: round-1 review fixes (F1 to F14).

## 1. Summary and scope

- **P5-R1** Studio edits the **configuration layer** (defaults, variants, sizes, token bindings, enabled flag) of exactly **10 items**: 7 base components and 3 generic blocks of cms-core. Props shape (zod) lives in code and follows the package version; Studio cannot change it. Forms are generated from the schema by the existing `schemaToFields`; no manifest.
- **P5-R2** Variant keys are immutable after publish; deleting a variant in use is blocked using the usage index. Project overrides change values only. `prose` Markdown renders server-side with strict sanitizing.
- Principle: code decides what a component has; Studio decides its defaults and look; the project decides content and the final layer. Studio never changes props shape.

| Based on | Source | Consequence |
|---|---|---|
| Studio does not know project-specific blocks | decided U | No manifest, no lil.p blocks in the list |
| 3 clear generic blocks; `hero`, `contact-form` later | decided V | Fixed list of 10; 2 boundary blocks absent |
| Variant keys not renamed after publish | decided I | Key immutable; labels and values editable |
| Markdown plus preview, no WYSIWYG | decided J | `markdown` field of `prose`; pipeline P5.1 |
| Builder at `packages/builder` | decided T (replaces H) | Properties panel shares `editor-model` and `PropertiesPanel` |
| Editors cannot edit shared data | decided P2.4 | Shared config owner-only; project overrides editable by editors |
| Override = project-scoped item same (kind, key) | Part 3, D (default pending) | Component override = doc `component/<type>` at project scope |

| In scope | Out of scope |
|---|---|
| Config model, variants, sizes, token binding, merge order, usage index | Composing new components from primitives (question A, Part 6, phase 2) |
| New widgets: link, media, token, icon; Markdown pipeline | Project-specific blocks, `hero`, `contact-form` |
| Component list and edit screens | Placing components on pages (Part 7), publish (Part 8) |

## 2. Component configuration model

| Field | Meaning | Constraint |
|---|---|---|
| `defaults` | Values when added to a page; override package `defaults` | Through the component's `props.partial().safeParse` |
| `variants[]` | Key, EN and VI labels, prop overrides | Max 12 (P5.2); key immutable after publish (I); only props in the schema |
| `sizes`, `sizeProps` | Toggle `sm`, `md`, `lg`; props per size | Disabling a size in use is blocked |
| `tokenBindings` | Which prop takes which token | Token must exist in `TOKEN_SCHEMA` (Part 4) |
| `enabled` | Show in composer palette | Off only hides from the palette; existing pages still render |
| `componentVersion` | Definition version when saved | On package bump run the component `migrate` then revalidate |
| `minPackage` (derived) | Minimum package for the config to work | Computed from version and props used; compared with project version (P3.4, P9.3) |

| Field kind | Widget | Status |
|---|---|---|
| text, textarea, number, switch, select, localized-text, markdown, array, nested object | kinds exist in `schemaToFields`; need repeater and collapsible group widgets | existing |
| link (`href`) | Link input with internal-path suggestions | new; only `/...` or `https://...` |
| media (`src`, `alt`) | Image URL input; `alt` required 1 to 500 chars | new; host allowlist (P5.4); no upload |
| token | Token picker by group | new; uses `TOKEN_SCHEMA` |
| icon | Choose by key from the package list | new |
| ref (`statIds`, `projectIds`) | none | only in lil.p's own blocks (U) |

- **P5-R3** `schemaToFields` throws on missing labels, so every field of the 10 items needs EN and VI labels in the package; a package test enforces this (neutral i18n keys, per question P).

## 3. Merge order at render

Top wins: project code (outside Studio, unknown to it) > node props in the page (base, then mobile, tablet, desktop; Part 7) > chosen variant and size (from merged config) > project override config (scope = project key, P5.3) > shared config (owner edits) > package defaults (`defaults` in `BlockDefinition`).

- **P5-R4** Difference from Part 1: Part 1 flow D lists "project override" after node props; that is the override **in project code**, still topmost. A **Studio** override is a config layer and sits below node props: a concrete prop set by the page editor beats the config default.

## 4. Markdown, links, images (P5.1 and P5.4: default pending)

| Topic | Proposal |
|---|---|
| P5-R5 Pipeline | `remark-parse` -> `remark-rehype` -> `rehype-sanitize` (allowlist: paragraph, headings h2 to h4, lists, emphasis, code, link, blockquote) -> `rehype-stringify`. **No raw HTML** |
| P5-R6 Where it runs | Server-only entry `./react/server` or a new `./blocks/server`. `./blocks` stays schema-only, pure and React-free, under the 8 KiB gzip cap (P1-R15, P1-N3). The renderer is excluded from browser caps. Its own cap is set after S1 measurement. The browser does not load remark |
| P5-R7 Links | Only `https:` or a relative path that starts with `/` and whose next character is not `/` or `\`. `//host` and `/\host` are rejected. External links get `rel="noopener noreferrer"` |
| P5-R8 Images | Only `https` URLs whose host is on a per-project allowlist. The owner edits that list under `project.manage`. It is shipped in the delivery envelope and is the CSP `img-src` list (Part 10 P10-R16). Studio does not upload and does not fetch images server-side |
| P5-R9 `cta-band` | Email and social links are not stored in Studio; they come through project slots (G) |

## 5. Data and API sketch

Uses `Draft`, `ReleaseItem` and the derived index `ComponentUsage` of Part 1. Definitions are read straight from the workspace package.

```ts
// @parker2808/cms-core/release. Sketch, not runnable.
// Studio imports definitions directly from the package (workspace:*), no JSON manifest (ADR-23).
export const STUDIO_COMPONENTS = [
  'heading', 'paragraph', 'rich-text', 'image', 'button', 'divider', 'spacer',   // base (./tree, ./react)
  'page-header', 'prose', 'cta-band',                                            // generic blocks (./blocks)
] as const;

const VariantKey = z.string().regex(/^[a-z][a-z0-9-]{0,23}$/);      // immutable after publish (question I)
export const ComponentConfigDoc = z.object({
  schemaVersion: z.literal(1),
  componentType: z.enum(STUDIO_COMPONENTS),
  componentVersion: z.number().int(),          // BlockDefinition.version when saved
  defaults: z.record(z.string(), z.unknown()), // validated with the component's props.partial().safeParse
  variants: z.array(z.object({
    key: VariantKey,
    label: z.object({ en: z.string().max(40), vi: z.string().max(40) }),
    props: z.record(z.string(), z.unknown()),  // only props in the schema
  })).max(12),                                  // P5.2
  sizes: z.object({ sm: z.boolean(), md: z.boolean(), lg: z.boolean() }),
  sizeProps: z.object({ sm: Props, md: Props, lg: Props }).partial(),
  tokenBindings: z.record(PropPath, TokenName), // TokenName from TOKEN_SCHEMA (Part 4)
  enabled: z.boolean(),                         // hides from palette only, existing pages still render
}).strict();

// Project override (P5.3): same kind and key, scope = projectKey, values only
export const ComponentOverrideDoc = z.object({
  schemaVersion: z.literal(1),
  defaults: z.record(z.string(), z.unknown()).optional(),
  variants: z.record(VariantKey, z.record(z.string(), z.unknown())).optional(), // only keys that exist in shared
}).strict();

// Merge order for one node (section 3):
//   package defaults -> shared config -> project override -> variant -> size -> node props -> project code
export function resolveNodeProps(def, shared, override, node, breakpoint): Props;

// Derived index written when a page draft is saved and at publish (Part 1 ComponentUsage table)
// model ComponentUsage { scope, pageKey, nodeId, componentType, variant?, size?, source ('draft'|'release'), @@index([componentType, variant]) }

// GET  /api/studio/components                  -> [{ type, kind: 'base'|'generic', variants, usage, draftState, minPackage }]
// GET  /api/studio/components/:type?scope=      -> { definition (fields from schemaToFields), shared, override?, usage }
//   ?scope= is resolved to a project id, then can(), then 404 if not visible. Never from the body (P2-R63)
// GET  /api/studio/components/:type/usage       -> pages, nodes, variants, sizes (cursor pagination)
// PUT  /api/studio/drafts/component/:scope/:type   (shared draft route, with expectedRevision)
```

## 6. Permissions (mapped to Part 2)

| Operation | Part 2 action | owner | editor (project) | viewer (project) |
|---|---|---|---|---|
| View list, config, usage | `project.read` (usage filtered by assigned projects) | yes | yes | yes |
| Edit shared config, add or delete variants, toggle | `draft.edit.shared` | yes | no | no |
| Change project override values | `draft.edit` on that project | yes | yes | no |
| Publish | `release.publish` | yes | no | no |

- **P5-R10** The usage view lists only projects the viewer has `project.read` for; others collapse into "and N other places you cannot see" so names do not leak.

## 7. Edge cases

| ID | Situation | Proposed handling |
|---|---|---|
| P5-E1 | Rename a published variant key | Blocked (I); only label and values change |
| P5-E2 | Delete a variant or disable a size in use (including project page drafts) | Blocked; show the usage list |
| P5-E3 | Node uses a variant that no longer exists (old release, drifted override) | Render with defaults; warning in Review and on the project side |
| P5-E4 | New package changes props shape | Run the component `migrate` (`migrateSnapshot`), revalidate with zod; on error the draft enters a needs-fix state |
| P5-E5 | Package removes a component | Orphan config: hidden, excluded from release, warning |
| P5-E6 | Project override points at a shared variant whose label changed | Still matches by key; label irrelevant |
| P5-E7 | Disable a component in use | Only hides it from the palette |
| P5-E8 | 12 variants, long labels | Table scrolls in frame; labels ellipsised, full text in tooltip |

## 8. Threats

| ID | Threat | Level | Mitigation |
|---|---|---|---|
| P5-T1 | XSS via `prose` Markdown on every project site | high | No raw HTML, `rehype-sanitize` allowlist, attack-string tests; project renders with the same renderer |
| P5-T2 | `javascript:` or `data:` URL in `href` or `src` | high | Package's safe-URL check at form, server and the project's reader |
| P5-T3 | Over-posting: unknown prop or internal Studio field in config | mid | zod `.strict()`; only props in the component schema |
| P5-T4 | Images from foreign hosts used to track viewers | mid | Host allowlist (P5.4); Studio does not fetch images server-side so no SSRF |
| P5-T5 | Editor learns other project names via the usage view | low | Filter by `project.read`, collapse the rest into a count |

## 9. Wireframes (proposed, not human-approved)

**WF-5.1 Component list** (`/components`)
- Header "Components"; hidden button "Create component" (question A: phase 2); search; filter chips All (10), Edited (2), Unused (3), Needs newer package (1). Only 10 fixed items (7 base, 3 generic); lil.p's own blocks never appear and there is no add slot.
- Table: Name | Kind | Variants | Sizes | Used in | Min package | Status | Open. Rows: `button` base, 4, sm md lg, 18 nodes in 6 pages, 0.1.0, edited; `heading` base, 2, md lg, 22 nodes in 9 pages, 0.1.0, published; `prose` generic, 1, md, 7 nodes in 5 pages, 0.2.0, needs newer package; `cta-band` generic, 2, md, unused, 0.2.0, unused; `spacer` base, 0 variants, sm md lg, 31 nodes, 0.1.0, published.
- "Used in" counts come from `ComponentUsage` (draft and latest release). Min package derives from component version.
- States: fixed 10 items (no empty state; list comes from package code); loading (skeleton 5 rows); needs newer package (lil.p declares 0.1.0 and config needs 0.2.0: warning here and in Review).

**WF-5.2 Edit component** (`/components/button`)
- Scope tabs: Shared | "lil.p (override)" (project override changes default values and existing variants only, P5.3); back to list. Sub-tabs: Form, JSON (read-only, copyable), Used in (18).
- Left: form generated by `schemaToFields`. Section Configuration: Defaults label EN and VI (`Get in touch` / `Liên hệ`), `href` (`/contact`; `https://...` or a path that starts with `/` and is not followed by `/` or `\`), Variants (4 of max 12) table Key | Label | Prop overrides | action: `primary` / Primary / tone accent / Edit; `ghost` / Outline / tone neutral, outline / Delete blocked ("in use by 2 nodes", shows usage list); `danger` / Danger / tone danger / Delete; button "Add variant". Sizes toggles sm, md, lg. Token binding `background -> color.accent`. "Show in palette" toggle on.
- Right: preview card (Part 8 iframe), states forced by class (P5.5): default, focus, disabled; widths 390, 768, 1440; variant x size matrix. Chips: schema valid, contrast passes, needs package 0.1.0. Checks run here and repeat in Review.
- States: invalid value (error under field, not stored); unknown prop (not displayed, server rejects); orphan component (config kept, hidden, warning); editor (shared read-only; project tab only changes values, cannot add variants).
- Modal Used in (18 nodes): table Project | Page | Node | Variant | Size, e.g. `lil-p | home | n12 | primary | md`, `lil-p | contact | n3 | danger | sm`, `site-hai | home | n8 | ghost | md`. Button Close.
- Modal Add variant: Key (`subtle`; lowercase letters, digits, hyphen; immutable after publish), Label EN and VI (`Subtle` / `Nhẹ`); buttons Add, Cancel.

## 10. Tests, impact and order

| Test | Where |
|---|---|
| Every field of the 10 items has EN and VI labels | package test |
| `resolveNodeProps` by layer and breakpoint table | package test |
| Markdown: XSS strings, `javascript:` links, foreign-host images | package test (server renderer) |
| Key rename blocked; deleting a variant in use blocked | Studio service test with disposable DB |
| Permissions by role table; usage filtering | Studio route test |
| Edit screen at 430 px, keyboard, axe | Playwright on the build |

| Impact | Part |
|---|---|
| Server-only `prose` renderer in `./react/server` or `./blocks/server`. `./blocks` stays schema-only. `./release` gets `ComponentConfigDoc` and `resolveNodeProps` | Part 1 (v0.2.0) |
| Token picker uses `TOKEN_SCHEMA` | Part 4 |
| Composer palette reads `enabled`, variants, sizes | Part 7 |
| Review checks config, `minPackage`, usage | Part 8 |

Order: package part in S1; Components screen in S7, after publish and delivery work with tokens (S4 to S6).

## 11. ADRs (all proposed)

- **ADR-23 Studio imports definitions from the package; no JSON manifest.** Context: U dropped the project manifest; the 10 items are all in cms-core. Decision: Studio uses `workspace:*` and `schemaToFields` directly. Alternative: generate a JSON manifest (extra build step, drifts). Trade-off: Studio always uses the workspace package version; a project preview on an older package may differ.
- **ADR-24 Variants and sizes are configuration data on props; keys immutable.** Decision: a variant is a keyed set of prop overrides; key never changes after publish (I). Alternative: variant as zod enum (each new variant needs a package release). Trade-off: needs a usage index to block deletes.
- **ADR-25 Markdown renders server-side with strict sanitizing.** Decision: remark and rehype in a server-only entry (`./react/server` or `./blocks/server`), no raw HTML. `./blocks` stays schema-only. Relative links must start with `/` not followed by `/` or `\`. Alternatives: client rendering (extra JS, hard to verify); putting remark inside `./blocks` (breaks the 8 KiB browser cap); allow raw HTML (XSS). Trade-off: `prose` needs a server runtime in the project (lil.p uses Next so it has one). The renderer cap is set after S1 measurement.

## 12. Risks

| ID | Risk | Level | Mitigation |
|---|---|---|---|
| P5-K1 | Studio edits only 10 items; most lil.p pages are outside it (U) | mid | Stated in Part 1; owner confirms expectation |
| P5-K2 | Rewriting generic renderers with cms-core tokens is effortful | mid | Only 3 blocks (V); data flows through slots |
| P5-K3 | Markdown libraries bloat the bundle | low | Server-only entry, excluded from the `./blocks` 8 KiB cap. Measure that entry in S1 and set its cap then |

## 13. Open questions

P5.1 to P5.5 (default pending): [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). P5.1: Markdown pipeline default is remark and rehype with rehype-sanitize allowlist, no raw HTML, links only `https` or relative, server rendering. Wireframes WF-5.1 and WF-5.2 are proposed.

## 14. Part 5 acceptance checklist (for reviewers)

- [ ] P5-T1, P5-T2: no raw HTML path and no unsafe URL scheme reaches output.
- [ ] P5-E1, P5-E2: variant key immutability and in-use delete block are enforced server-side.
- [ ] P5-R4: merge order is consistent with Part 1 flow D and Part 7 breakpoints.
- [ ] P5-R10: usage view does not leak unassigned project names.
