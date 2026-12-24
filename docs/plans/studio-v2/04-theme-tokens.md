# Part 4: Theme tokens and design system

Status: PROPOSAL, not approved. Part 4 of 10. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Revision notes. 24 Dec 2026: S4 P1 token CSS output (P4-R9, section 3; targets `.cms-core`, prints only changed values, re-zeroes motion under reduced motion; BREAKING for `./release`), owner-approved D2 on 24 Dec 2026 12:51 ICT. 24 Dec 2026: S4 P2 strict colour and shadow bounds (section 5, P4-R4), owner-approved D2 on 24 Dec 2026 12:51 ICT. 8 Dec 2026: round-2 review fixes (R1 to R6). 8 Dec 2026: round-1 review fixes (F1 to F14).

## 1. Summary and scope

- **P4-R1** Studio edits **values** of the existing token set in cms-core `theme.css` (color, type, spacing, radius, shadow, motion), in light and dark modes, at two scopes: **shared** (all projects, owner edits) and **sparse per-project override** (project editors may edit). Token **names** belong to package code.
- **P4-R2** Release carries data only. A project merges three layers and generates CSS variables on its server with a package function; no extra JS. Values are strictly typed so CSS cannot be injected. Contrast is checked per project.

| Based on | Source | Consequence for Part 4 |
|---|---|---|
| `theme.css` with `--builder-*` variables, 44 px tap targets, visible focus | existing in repo (read at 1b47cfe) | Token names come from here; no new naming system |
| One shared release line, scoped items | decided N | Tokens are an item `kind=tokens` with scope shared or a project key |
| Studio does not know project code; dependency only lil.p to cms-core | decided U, rule t46u | lil.p CSS is not read; initial import by paste (P4.5) |
| Owner edits shared, editor edits project-scoped items | decided P2.4 | Shared tokens owner-only; project overrides editable by editors |
| Override = project-scoped item with same (kind, key) as shared | Part 3, D (default pending) | Token override = doc `tokens/default` at project scope |
| One shared draft, compare-and-swap `revision` | question B (default pending) | Two people editing tokens meet 409 |

| In scope | Out of scope |
|---|---|
| Token model, value types, light/dark, layer merge, CSS generation, contrast check | Binding tokens to component props (`tokenBindings`, Part 5) |
| Theme tokens screen, import from CSS, per-project override | Publish, diff, shared preview (Part 8); how projects load releases (Part 9) |
| Permissions, edge cases, threats for tokens | Adding new token names (P4.1: not in v1), network-loaded fonts |

Skills applied: `design-system-tokens`, `web-quality-audit` (WCAG 2.2: 4.5:1 text, 3:1 UI), `web-api-security-review`, `api-design-rest`, `fe-bundle-optimization`, `rigor-playbooks` (architect).

## 2. Token model

Layers (top wins): Project override (scope = project key, sparse, editor edits) > Shared (scope `shared`, sparse, owner edits) > Package defaults (`theme.css` by package version).

| ID | Rule | Proposal | Reason |
|---|---|---|---|
| P4-R3 | Token names | Defined by the package in `TOKEN_SCHEMA` (subpath `./release`), generated from `theme.css`, with a test cross-checking both (P4.1) | Components and renderers use these names in code; unknown names are never read |
| P4-R4 | Value types | color (6-digit hex or `oklch()`; at most 64 characters; `oklch(L C H)` with digits only, spaces only, L 0..1 or 0..100%, C 0..0.5, H 0..360), length (`px`, `rem`, with min and max), fontStack (choice from system stacks), duration (ms), shadow (structured, no free string; offsetX, offsetY and spread -100..100 px, blur 0..200 px, inclusive, with `rem` counted as 16 px) | Strict types permit validation, comparison and safe CSS generation |
| P4-R5 | Modes | `light` required, `dark` optional; missing dark falls back to light (P4.3) | No double entry |
| P4-R6 | Storage | Sparse: a doc contains only tokens changed against the layer below (ADR-21) | When the package upgrades a default, projects still inherit untouched values |
| P4-R7 | Orphan token | A name no longer in the package schema: shown greyed, excluded from release, "Drop" button | Package may rename tokens between versions |
| P4-R8 | Package version | A token new in version X: release records `minPackage`; warn projects declaring an older version (P3.4, P9.3) | Do not break projects on an older package |

## 3. From draft to project CSS

Figure (proposed). Draft tokens -> publish (Part 8) -> release item -> delivery (Part 9) -> project server; `theme.css` provides the lower layer; the project generates CSS in its layout. No browser JS.

- **P4-R9** `renderTokenCss` accepts only zod-validated values and prints them by type (number, unit, hex), **never concatenating user-entered strings**. Output (S4 P1): `.cms-core.cms-core{...}` for light; the three `theme.css` dark forms with the class doubled for dark (`:where([data-theme=dark]) .cms-core.cms-core`, `.dark .cms-core.cms-core:not([data-theme])`, `.cms-core.cms-core[data-theme=dark]`); and `@media (prefers-reduced-motion: reduce)` last when a motion token is printed. The output targets `.cms-core` because `theme.css` declares tokens on that element, so `:root` output was inert. It prints only values that differ from the package defaults (defaults print nothing); a light change also prints dark, and dark may be of any token type. Shadow lengths keep their unit.
- **P4-R10** The project inserts this CSS into `<style>` in its server layout. If delivery fails it uses the previously loaded release, then the bundled snapshot (ADR-05).
- **P4-R11** Studio preview shows the saved draft. The server calls `renderTokenCss` on the resolved tokens and changes only the target class (`.cms-core.studio-token-preview`), so values and cascade match a project site on the same package version. It refreshes after a save, not per keystroke.
- **P4-R12** No JS added to project sites; token CSS is a few KiB (proposed; measured in S1).

## 4. Contrast checks

| Pair | Threshold | On failure (P4.4, default pending) |
|---|---|---|
| Body text on background (`kind: text`) | 4.5:1 (WCAG 2.2 AA) | Block publish |
| UI components, focus ring (`kind: ui`) | 3:1 | Warn |
| Dark mode | Same as light, checked separately | Same |

- **P4-R13** The check runs on the **merged tokens of every active project**, not just shared: if shared passes but lil.p's override breaks it, publish is still blocked and Review points at the offending project. The pair list lives in the package (`CONTRAST_PAIRS`) so project sites and Studio check identically.

## 5. Data and API sketch

No new tables: tokens use the shared `Draft` and `ReleaseItem` tables (Parts 1, 8). New code lives in the package subpath `./release` (public contract change, v0.2.0, owner approval).

```ts
// package: @parker2808/cms-core/release (pure, no React). Sketch, not runnable.
export const TOKEN_GROUPS = ['color', 'typography', 'spacing', 'radius', 'shadow', 'motion'] as const;

// Token names are a package contract (P4.1): generated from theme.css, cross-checked by test.
export const TOKEN_SCHEMA = defineTokenSchema({
  'color.text':        { type: 'color',     group: 'color' },
  'color.surface':     { type: 'color',     group: 'color' },
  'color.accent':      { type: 'color',     group: 'color' },
  'color.accent-text': { type: 'color',     group: 'color' },
  'font.body':         { type: 'fontStack', group: 'typography' },
  'space.md':          { type: 'length',    group: 'spacing', min: 0, max: 96 },
  'radius.md':         { type: 'length',    group: 'radius',  min: 0, max: 48 },
  'motion.fast':       { type: 'duration',  group: 'motion',  min: 0, max: 1000 },
  // ... all existing --builder-* variables
});
// Contrast pairs (P4.4): text = body text, ui = UI components.
export const CONTRAST_PAIRS = [
  { fg: 'color.text', bg: 'color.surface', kind: 'text' },
  { fg: 'color.accent-text', bg: 'color.accent', kind: 'text' },
  { fg: 'color.accent', bg: 'color.surface', kind: 'ui' },
];
// S4 P2 (owner-approved D2): colour strings at most 64 characters; oklch digits and spaces only, L 0..1 or 0..100%, C 0..0.5, H 0..360.
const color = z.string().max(64).regex(/^#[0-9a-f]{6}$/i).or(z.string().max(64).regex(/^oklch\( *(\d+(\.\d+)?|\.\d+)(%)? +(\d+(\.\d+)?|\.\d+) +(\d+(\.\d+)?|\.\d+) *\)$/i).refine(inRanges));
const length = z.object({ value: z.number(), unit: z.enum(['px', 'rem']) });   // min/max checked against TOKEN_SCHEMA
const fontStack = z.enum(['system-sans', 'system-serif', 'system-mono']);      // no font URLs
const duration = z.number().int();                                              // ms
const shadow = z.object({
  offsetX: length, offsetY: length, blur: length, spread: length, color,
}).strict();                                                                    // P4-R4, no free string; S4 P2: offsetX, offsetY, spread -100..100 px; blur 0..200 px (rem = 16 px, inclusive)
const TokenValue = z.union([color, length, fontStack, duration, shadow]);

// One token doc per scope: only tokens changed (sparse storage, ADR-21).
export const TokenSetDoc = z.object({
  schemaVersion: z.literal(1),
  values: z.record(TokenName, z.object({ light: TokenValue, dark: TokenValue.optional() }).strict()),
}).strict();

export function resolveTokens(pkg, shared, project?): ResolvedTokens;     // package < shared < project
export function renderTokenCss(t: ResolvedTokens): string;                // safe: parsed values only
export function contrastReport(t: ResolvedTokens): ContrastIssue[];

// Studio: Draft(kind='tokens', scope='shared' | projectKey, key='default', doc=TokenSetDoc)
// GET  /api/studio/tokens?scope=shared|<projectKey>
//   scope is resolved to a project id (or the shared scope), then can(), then 404 if not visible (P2-R63)
//   -> { schema, packageDefaults, shared, override?, resolved, contrast }
// PUT  /api/studio/drafts/tokens/:scope/default       (Part 8 shared draft route, with expectedRevision)
// POST /api/studio/tokens/:scope/import { css }       -> { draftPreview, accepted[], ignored[] }  (no write, preview only)
//   scope is the path segment, never a body field (P2-R63)
```

## 6. Permissions (mapped to Part 2)

| Operation | Part 2 action | owner | editor (project) | viewer (project) |
|---|---|---|---|---|
| View shared tokens and a project's merged result | `project.read` | yes | yes (read-only) | yes (read-only) |
| Edit, reset, import shared tokens | `draft.edit.shared` | yes | no | no |
| Edit, drop a project's token overrides | `draft.edit` on that project | yes | yes | no |
| Publish tokens | `release.publish` | yes | no | no |

No new actions. Routes sit behind Part 2 `defineRoute` (session, per-session CSRF token P2.6, strict zod, then `can()`). Scope in the path or in `?scope=` is resolved to a project id, then `can()`, then 404 if not visible (P2-R63). Scope is never taken from the body.

**Page status (S4 P14, implementation note).** The API routes above return a real 404 for an unknown or unseen scope, and 422 for a malformed one (refused before authorization). The `/tokens` page does not return 404 for any of these: `tokens/loading.tsx` makes Next stream the page, so a scope the actor may not see, an unknown key, or a malformed or repeated `?scope=` shows the not-found UI with HTTP 200 and noindex. The loading state is kept on purpose (the design requires it). Accepted by the lead on 24 Dec 2026.

## 7. Edge cases

| ID | Situation | Proposed handling |
|---|---|---|
| P4-E1 | Wrong-typed value (`#12`, `10vw`, odd string) | Immediate error in the field; not stored in draft; server re-validates with the same zod |
| P4-E2 | Override equals the shared value | Allowed; suggest "Drop override" to keep the doc sparse |
| P4-E3 | New package drops or renames a token | Orphan token: greyed, excluded from release, needs Drop or manual mapping to the new name |
| P4-E4 | Project declares an older package lacking a new token | Warning in Review by `minPackage`; not blocking |
| P4-E5 | Shared change makes a project override meaningless | Override not auto-deleted; override screen shows comparison for the editor to decide |
| P4-E6 | Archived project | Overrides read-only; excluded from new releases (P3.2) |
| P4-E7 | Pasted CSS has unknown names, `url()`, `@import` | Ignored and listed; never written to draft |
| P4-E8 | Two tabs edit the same doc | 409 by `revision`; keep local copy and ask |
| P4-E9 | 80 tokens, long names | Table grouped, scrolls in frame; full name in tooltip |

## 8. Threats

| ID | Threat | Level | Mitigation |
|---|---|---|---|
| P4-T1 | CSS injection through token values (`;}`, `url()` tracking, `@import`) into every project site | high | Strict zod types, no free strings; `renderTokenCss` prints by type and never concatenates strings; attack-string tests; no type can contain a URL |
| P4-T2 | A project editor edits shared tokens by direct calls | high | Scope from path, `can()` checks `draft.edit.shared`; role-table tests |
| P4-T3 | Hard-to-read (low contrast) tokens reach production | mid | Per-project check in Review; block body text under 4.5:1 |
| P4-T4 | Network-loaded fonts used to track viewers | mid | System stacks only in v1; no URL type |
| P4-T5 | Huge CSS import hangs the server | low | 64 KiB input cap, linear parser, no nested regex |

## 9. Wireframes (proposed, not human-approved)

**WF-4.1 Theme tokens (shared)** (`/tokens`)
- Header "Theme tokens"; scope tabs: Shared (active), "lil.p (override)"; button "Import from CSS". Owner edits shared; editors see shared read-only.
- Group chips with counts: color (14), typography (6), spacing (8), radius (4), shadow (3), motion (4). A group with contrast errors shows a dot.
- Table for group color. Columns: Token, Light, Dark, Source (package or shared), Contrast, reset action. Rows: `color.text #1f1f1f / #f2f2f2 / shared / 13.1:1`; `color.surface #ffffff / #161616 / package / -`; `color.accent #4a6cf7 / (uses light) / shared / 3.4:1 UI passes`; `color.accent-text #e0e6ff / (uses light) / shared / 1.9:1 blocks publish`. Edit cells by type: color (hex or oklch), length with unit, font from a list, duration in ms. No URL input.
- Preview card: S4 uses an in-page sample, with no iframe and no `postMessage` (no API calls); the iframe stays with Part 8 (S5). Toggles Light, Dark, widths 390, 768, 1440; widths size the sample only, not the device. Sample heading, paragraph, button, card using the saved draft's tokens, refreshed after a save. Status chip "Draft saved r37"; buttons Undo, Redo, "Review & publish" (owner only; disabled for an editor or a viewer with chip "owner only").
- States: no changes (all tokens follow the package; edit one to begin); invalid value (error under the field, not stored); 409 (token changed in another tab: keep mine, reload, export file); editor (shared read-only, "Needs owner permission", switch to your project tab to override); orphan token (greyed, not released, Drop).
- Modal Import from CSS: paste a `--builder-*` block; Studio only accepts names in the token set and previews before writing to draft. Sample `:root{ --builder-color-accent:#4a6cf7; --brand-x: red; }` shows chips "accepted 1" and "ignored 1: --brand-x". The route is `POST /api/studio/tokens/:scope/import` with body `{ css }`. Buttons Write to shared draft (audit `draft.import`), Cancel.

**WF-4.2 Theme tokens (project override)** (`/tokens?scope=lil-p`)
- Project tab: only overridden tokens in bold; others show the shared value dimmed for comparison. Editors of the project may edit (P4.2).
- Table "lil.p overrides (2)": Token | Shared | Override light | Override dark | action. Rows: `color.accent #4a6cf7 -> #2f7d5b (dark uses light), Drop override`; `radius.md 8px -> 4px, Drop override`; `color.text` shows "follows shared", action "Override". Equal-to-shared suggests Drop.
- Per-project check card: chip "color.accent-text on color.accent: 2.1:1, blocks publish" (the check runs on each active project's merged tokens, not just shared).
- States: archived project (overrides read-only, "Archived" banner); viewer (can view, edit fields locked "Needs editor permission"); token missing in an older package (project declares 0.1.0 without this token: warning, not blocking).

## 10. Tests, impact and order

| Test | Where |
|---|---|
| `TOKEN_SCHEMA` matches `theme.css` (nothing missing or extra) | package test in `pnpm test` |
| `renderTokenCss` with attack strings yields valid CSS that cannot escape its declaration | package test |
| Layer merge: package, shared, override; missing dark falls back to light | table-driven package test |
| Contrast: passing pair, blocking pair, an override that breaks it | package test and Studio service test |
| Permissions: editor cannot edit shared, viewer cannot edit overrides | Studio route test by role table |
| Tokens screen at 430 px, focus, screen reader | Axe at 430 px in the CI `e2e` job, shared and project views (initial render only). Focus and screen reader behaviour are not covered by CI |

| Impact | Part |
|---|---|
| Add `TOKEN_SCHEMA`, `resolveTokens`, `renderTokenCss`, `contrastReport` to `./release` | Part 1 (new subpath, v0.2.0) |
| Token picker for component `tokenBindings` uses `TOKEN_SCHEMA` | Part 5 |
| Review runs `contrastReport` per project | Part 8 |
| Delivery envelope contains `tokens` items | Part 9 |

Order: the package part is built in S1 (with `./release`); the Tokens screen in S4 after the Studio shell and Projects (S2, S3).

## 11. ADRs (all proposed)

- **ADR-20 Token names belong to package code; Studio edits values only.** Context: components read tokens by name in code. Decision: `TOKEN_SCHEMA` in `./release`, generated from `theme.css`. Alternative: Studio creates free names (nobody reads them; junk accumulates). Trade-off: adding a token needs a new package release.
- **ADR-21 Sparse layered token storage.** Decision: shared and project docs hold only changed tokens; merge at read. Alternative: store every token (a package default upgrade reaches nobody). Trade-off: needs the merge function and a source-comparison screen.
- **ADR-22 Projects generate CSS at runtime from release data.** Decision: release carries data; the project calls `renderTokenCss` on its server. Alternatives: Studio generates CSS files (adds a code-injection surface; must trust Studio strings); rebuild the project on every change (slow). Trade-off: projects must upgrade the package to get this function.

## 12. Risks

| ID | Risk | Level | Mitigation |
|---|---|---|---|
| P4-K1 | `theme.css` token set not semantic enough for base components | mid | Review in S1; adding a token is a package change needing owner approval |
| P4-K2 | `oklch()` unsupported in some target browsers | low | Hex is the baseline; oklch optional; verify support in S4 |
| P4-K3 | lil.p has its own tokens outside `--builder-*` | mid | Untouched; Studio manages only the package set (U) |

## 13. Open questions

P4.1 to P4.5 (default pending): [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). Wireframes WF-4.1 and WF-4.2 are proposed.

## 14. Part 4 acceptance checklist (for reviewers)

- [ ] P4-R9, P4-T1: no code path concatenates user strings into CSS.
- [ ] P4-R13: contrast is computed on every active project's merged tokens.
- [ ] P4-R3, ADR-20: no way to create a token name from Studio.
- [ ] Scope is derived from the path in all token routes (P4-T2).
