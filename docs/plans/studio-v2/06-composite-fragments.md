# Part 6: Composite fragments

Status: PROPOSAL, not approved. Part 6 of 10. Phase 2 per default of question A (build step S11). Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Revision notes. 8 Dec 2026: round-1 review fixes (F1 to F14).

## 1. Summary and scope

- **P6-R1** A **composite fragment** is a reusable parameterized subtree (a `section` or `row` of base components, generic blocks and slots). It answers question A (compose new components from primitives) **without creating new component types**, because every `componentType` must have a zod schema in code.
- **P6-R2** The page draft holds *instances* pointing at a fragment. At publish, instances are **expanded** into plain nodes, so releases and projects are unchanged. Fragments live only in Studio.
- **P6-R3** No nesting in v1. Per default of A this part is built in phase 2 (S11); it is drawn now so Parts 7 and 8 leave room.

| Based on | Source | Consequence |
|---|---|---|
| Composing new components deferred to phase 2 | question A (default pending) | Part 6 is step S11; v1 has no Fragments screen |
| Fragment is a scoped JSON doc | Part 1 (module `fragments`) | Draft `kind=fragment`, scope shared or project |
| Package tree: page, section, row, grid, column, component; depth 5, 500 nodes | existing in repo | Limits re-checked after expand |
| Shared builder at `packages/builder` | decided T | Fragment edit screen is a reduced composer |
| Editors cannot edit shared | decided P2.4 | Shared fragments owner-only; editors can still insert them |

| In scope | Out of scope |
|---|---|
| Fragment model, params, instance, publish-time expand, detach, usage | New code-defined component types (need a package release) |
| List and edit screens | Nested fragments (P6.2: not in v1) |
| Permissions, edge cases, threats | How projects render (unchanged: release has no fragments) |

## 2. Fragment and instance model

| ID | Rule | Proposal | Reason |
|---|---|---|---|
| P6-R4 | Root | One `section` or `row` | Matches valid insertion points in the tree |
| P6-R5 | Content | Base components, generic blocks, slots; **no** other fragment (P6.2) | No cycles, predictable size |
| P6-R6 | Params | Max 12, each pointing at one scalar field of one node inside the fragment | Enough for text and choices; small API |
| P6-R7 | Instance | A `component` node with `componentType: studio.fragment` (ADR-27) | No tree contract change, no tree version bump |
| P6-R8 | Node ids after expand | `<instanceId>.<nodeId>` | Stable across releases; diffs not noisy |
| P6-R9 | Scope | Shared fragment usable in any project; project fragment only in that project (P6.4) | Matches Part 3 data layers |
| P6-R10 | Editing a fragment | All pages using it change at next publish; Review lists affected pages | Intended reuse semantics |
| P6-R11 | Detach | Replace the instance with its expansion in the draft; one-way (P6.3) | Allows one-off local edits |

## 3. Data and API sketch

Uses shared `Draft`; adds a derived index `FragmentUsage` (new table, pure expand per S). Nothing new in the package because the release has no fragments.

```ts
// apps/studio/modules/fragments. Sketch, not runnable.
// A fragment is a reusable subtree. Exists only in Studio drafts; releases contain no fragments (ADR-26).
export const FragmentDoc = z.object({
  schemaVersion: z.literal(1),
  key: z.string().regex(/^[a-z][a-z0-9-]{2,39}$/),
  name: z.object({ en: z.string().max(60), vi: z.string().max(60) }),
  root: TreeNode,                         // section or row; only base components, generic blocks, slots (Part 7)
  params: z.array(z.object({              // props exposed so each instance can change them
    name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,23}$/),
    target: z.object({ nodeId: z.string(), path: PropPath }),   // scalar fields only
    label: z.object({ en: z.string(), vi: z.string() }),
  })).max(12),
}).strict();

// Instance in a page: a special component node registered only by Studio (ADR-27); tree contract unchanged.
//   { type: 'component', componentType: 'studio.fragment',
//     props: { base: { ref: 'hero-split', params: { title: {...} } } } }
// No fragment inside fragment in v1 (P6.2). Cycle check still runs.

// At publish (Part 8): expandFragments(pageTree, fragmentsByKey) -> plain TreeDocument
//   - replace the instance node with a copy of root; node ids become `${instanceId}.${nodeId}` (stable, unique)
//   - apply params to targets; wrong-typed value falls back to the fragment's value plus a warning
//   - after expand: readTree + validateTreeForPublish + limits (depth 5, 500 nodes, 256 KiB)
// Detach (P6.3): replace the instance with its expansion in the page draft; cannot be re-linked.

// Draft(kind='fragment', scope='shared' | projectKey, key)
// model FragmentUsage { scope, pageKey, nodeId, fragmentKey, @@index([fragmentKey]) }   // derived, written on page save
// GET  /api/studio/fragments?scope=         -> list, usage
//   ?scope= is resolved to a project id, then can(), then 404 if not visible. Never from the body (P2-R63)
// GET  /api/studio/fragments/:scope/:key     -> doc, params, usage
// PUT  /api/studio/drafts/fragment/:scope/:key
// POST /api/studio/projects/:project/pages/:page/nodes/:nodeId/detach   { expectedRevision }
```

## 4. Permissions (mapped to Part 2)

| Operation | Part 2 action | owner | editor (project) | viewer (project) |
|---|---|---|---|---|
| View shared fragments and own projects' | `project.read` | yes | yes | yes |
| Create, edit, delete shared fragment | `draft.edit.shared` | yes | no | no |
| Create, edit, delete project fragment | `draft.edit` on project | yes | yes | no |
| Insert or detach an instance in a project page | `draft.edit` on project | yes | yes | no |

## 5. Edge cases

| ID | Situation | Proposed handling |
|---|---|---|
| P6-E1 | Expand makes a page exceed 500 nodes, depth 5 or 256 KiB | Block publish for that page and instance only; suggest detach or split |
| P6-E2 | Fragment has an h1 and the page already has one | `validateTreeForPublish` after expand blocks; Review points at the spot |
| P6-E3 | Param removed while instances hold values | Warn before saving; orphan values ignored |
| P6-E4 | Param value becomes wrong-typed after the fragment changes | Use the fragment's value, warn |
| P6-E5 | Shared page or shared fragment references a project fragment | Blocked at save (invalid scope) |
| P6-E6 | Delete a fragment in use | Blocked; detach each use first |
| P6-E7 | Archived project | Project fragments read-only; excluded from release |
| P6-E8 | Fragment and page changed in one publish | One transaction; expand uses the latest draft of both |

## 6. Threats

| ID | Threat | Level | Mitigation |
|---|---|---|---|
| P6-T1 | Size explosion (large fragment x many instances) hangs publish | mid | Estimate size before expanding; stop early at limits; no nesting |
| P6-T2 | Reference cycles | low | No nesting in v1; cycle check retained |
| P6-T3 | Editor edits a shared fragment to alter another project's pages | high | `can()` by scope from path; shared fragments owner-only |
| P6-T4 | Malicious content through params | mid | Params pass the target field's zod; Markdown and URL rules as Part 5 |

## 7. Wireframes (proposed, not human-approved; phase 2)

**WF-6.1 Fragment list** (`/fragments`)
- Header "Fragments"; button "Create fragment"; filter chips Shared (3), lil.p (2). Shared fragments are edited by the owner, project fragments by the project's editors (P6.4).
- Table: Name | Scope | Nodes | Params | Used in | Status | Open. Rows: "Split hero" shared, 9 nodes, 3 params, 4 pages in 2 projects, edited; "Contact band" shared, 6, 2, 6 pages, published; "lil.p intro block" lil.p, 12, 4, 1 page, published. Editing a fragment makes every page using it appear in Review's diff.
- States: 0 fragments ("No fragments yet. Pick a section in a page and Save as fragment, or create an empty one"); delete in use (blocked, shows usage; detach each first); editor (shared read-only but may insert shared fragments into own project pages).
- Modal Create fragment: Name EN and VI (`Pricing row` / `Hàng bảng giá`), Key (`pricing-row`, immutable after publish), Scope chips shared or project; buttons Create, Cancel.

**WF-6.2 Edit fragment** (`/fragments/shared/hero-split`)
- Reduced composer from `packages/builder`: Tree panel (section > row (2 columns) > heading with param `title`, paragraph with param `intro`, button with param `cta`, image; cannot insert another fragment, P6.2), Canvas (preview at 768 px), Properties, plus a new Params panel.
- Params (3 of max 12; scalar fields only: text, number, toggle, select; whole nodes cannot be exposed): table Name | Targets | action: `title -> heading.text`, `intro -> paragraph.text`, `cta -> button.label`, each with Remove. Removing a param with values in 4 instances drops those values (warning before save). Button "Expose selected prop as param".
- Impact card (checked after expand on each page using the fragment): chips 4 pages, 2 projects, and "h1: fragment has 1 level-1 heading; a page already having another h1 fails publish (exactly one h1)".
- States: over limit (expand exceeds 500 nodes: block publish, only that page and instance); 409 (fragment changed in another tab); orphan param (instance holds a value for a removed param: ignored, warning).

## 8. Tests, impact and order

| Test | Where |
|---|---|
| `expandFragments`: stable ids, params applied, wrong type, over limit, cycle | Studio module test (pure) |
| Detach keeps the tree and bumps revision | service test with disposable DB |
| Permissions by scope | route test |
| Edit screen at 430 px, keyboard | Playwright, axe |

| Impact | Part |
|---|---|
| Studio registry registers `studio.fragment`; palette has a Fragments entry | Part 7 |
| Publish calls `expandFragments` before validation; diff lists affected pages | Part 8 |
| No change to delivery or projects | Part 9 |

Order: S11, after v1 (per A). Parts 7 and 8 only need a call site for `expandFragments` (a no-op function in v1).

## 9. ADRs (all proposed)

- **ADR-26 Expand fragments at publish.** Decision: releases contain plain trees only (P6.1). Alternative: ship fragments and let the project assemble (changes the project reader, adds a contract). Trade-off: slightly larger releases; changing a fragment needs a republish.
- **ADR-27 Instance is a Studio-only component node.** Decision: `componentType: studio.fragment` exists only in Studio's registry. Alternative: add a node type to the package tree (tree version bump, migrate code). Trade-off: Studio page drafts are not valid against a project registry, but projects never read drafts.
- **ADR-28 No nested fragments in v1.** Decision: one level (P6.2). Alternative: up to 2 levels (size and cycles less predictable). Trade-off: large fragments must be written flat.

## 10. Risks

| ID | Risk | Level | Mitigation |
|---|---|---|---|
| P6-K1 | Users expect fragments to be true new components (own zod) | mid | Stated on screen: a fragment is a parameterized tree; new components need code (A) |
| P6-K2 | Editing one shared fragment touches many projects at once | mid | Review lists pages and projects; `pinned` channels are untouched (E) |

## 11. Open questions

P6.1 (expand at publish), P6.2 (no nesting), P6.3 (one-way detach), P6.4 (shared and per-project scope), A (phase 2): all default pending; see [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). WF-6.1 and WF-6.2 are proposed.

## 12. Part 6 acceptance checklist (for reviewers)

- [ ] ADR-26 and P6-R2: releases never contain fragment instances.
- [ ] P6-E1, P6-T1: expansion size is bounded before and after expand.
- [ ] P6-T3: scope is enforced server-side for fragment writes.
- [ ] P6-R8: expanded node ids are stable across publishes.
