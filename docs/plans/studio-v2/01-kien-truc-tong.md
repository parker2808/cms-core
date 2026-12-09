# Part 1: Architecture and scope (rev4)

Status: PROPOSAL, not approved. Part 1 of 10 of the cms-core Studio v2 plan set. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Item status vocabulary: **decided** (owner decision recorded), **default pending** (proposed default in use, owner has not confirmed), **proposed** (design text, not yet reviewed).

Revision notes. 8 Dec 2026: round-2 review fixes (R1 to R6).

## 1. Summary

- **P1-R1** Dependency direction is one-way: lil.p depends on cms-core. cms-core (root package, `packages/builder`, `apps/studio`) never imports, copies at runtime, or depends on lil.p code. (decided, t46u)
- **P1-R2** Studio is a private Next.js app at `apps/studio` in the cms-core repo (Vercel Hobby, TiDB, Prisma 7). It manages tokens, component config, fragments, page templates and immutable releases. It has its own DB and its own delivery API.
- **P1-R3** Projects such as lil.p keep their own content, content API and DB. They only **read** published releases and **consume the cms-core package** (builder, generic blocks).
- **P1-R4** The builder moves from lil.p into `packages/builder` so lil.p and Studio share it.
- **P1-R5** Generic blocks belong to cms-core. lil.p adds its own blocks through cms-core extension points (`defineBlock`, `createRegistry`) on the lil.p side. Studio does not know project-specific blocks (decision U).
- **P1-R6** Studio DB migrations run automatically on production deploy only, under the safety design in ADR-09 (decision S, refined by question W).
- **P1-R7** S0 is a docs-only PR that precedes any code.

Revision notes. 8 Dec 2026: round-1 review fixes (F1 to F14). rev4 (8 Dec 2026): questions A, B, C, W marked default pending; D, E, F moved to Part 3; app shell wireframe Channel column became channel name plus policy (`production · latest`); pending-changes sample `hero · defaults` became `cta-band · defaults` because `hero` is not moving into cms-core (V). rev3 (t47u, 8 Dec 2026): recorded decisions N, P, Q, R, S, T, U, V; O void; T replaced H; U removed `ProjectBlockContract`, the JSON declaration file, the upload flow, subpath `./manifest` and module `block-catalog`.

## 2. Decisions

| ID | Decision | Status | Consequence for Part 1 |
|---|---|---|---|
| G | Page is a template plus slots with sample data for preview | decided | Studio stores no real content. Every item has a `scope` |
| H | Builder UI in `apps/studio` | superseded by T | no longer in force |
| I | Variant keys are not renamed after publish | decided | Release stores variant keys; checked in Review |
| J | Markdown plus preview | decided | No editor library in Studio v1 |
| K | Reuse lil.p HTML5 drag | decided | Drag and keyboard logic moves to `packages/builder`; no dnd-kit |
| L | API is route handlers inside the Studio app on Vercel | decided | One app, one deploy; logic separated from the framework |
| M | Docs PR first (S0) | decided | Section 11 gives the exact text |
| N | One shared release line, items carry a scope | decided | `Release` is shared; `ReleaseItem.scope` is shared or one project; Channel is per project |
| O | Project pushes automatically with its own token | VOID | Void because U is "no": nothing to push. Push-token mechanism removed; may be revisited if U changes. Read tokens belong to Part 9 |
| P | `next-intl`, vi default, en scaffold | decided | Studio UI labels via i18n keys; only vi fully translated in v1 |
| Q | New Vercel project, Root Directory `apps/studio` | decided | Do not reuse `lil-p-admin`; S0 edits the "Obsolete Vercel link" line |
| R | CI jobs with path filter; local gate still mandatory | decided | Add jobs to the workflow; local gate unchanged |
| S | Migrations run automatically on deploy | decided | `prisma migrate deploy` in production build only; safety in ADR-09 |
| T | `packages/builder` workspace package | decided | Replaces H; lil.p and Studio both import it |
| U | No: Studio does not know project-specific blocks | decided | Studio edits base components and generic blocks only; see section 10 |
| V | Three generic blocks now, two boundaries later | decided | `page-header`, `prose`, `cta-band` move to cms-core; `hero`, `contact-form` revisited later |

Questions still open in Part 1 (all default pending): A, B, C, W. See [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). Questions D, E, F moved to Part 3. Wireframe WF-1.1 (app shell) is proposed.

## 3. Scope

| In scope | Out of scope |
|---|---|
| Theme tokens, component config, composite fragments, page templates, default SEO | Real content (posts, projects, images) and the content API |
| Immutable releases, channels, rollback, diff, usage | Media upload (Cloudinary and external URLs stay project-owned) |
| Projects and channels, delivery API for projects | Changing lil.p admin beyond switching the builder to the cms-core package (section 9; each PR needs owner approval) |
| Moving builder and generic blocks from lil.p to cms-core | cms-core or Studio depending on lil.p code (never) |
| Owner sign-in, audit log (Part 2) | Many users and role-based access (Part 2 leaves room only) |
| Iframe preview, schema checks, publish gate | WYSIWYG (J), creating components in code (A), editing project-specific blocks (U), paid services |

| Part | Content | What Part 1 fixes in advance |
|---|---|---|
| 1 | Architecture and scope | Boundaries, repo, core data, flows, ADRs |
| 2 | Auth and permissions | `server/auth` is a separate module |
| 3 | Projects and channels | Project, Channel, scope models |
| 4 | Theme tokens | Studio uses `theme.css` as the base |
| 5 | Components | Base components and generic blocks only (U, ADR-03) |
| 6 | Composite fragments | Fragment is a scoped JSON doc |
| 7 | Pages | Package tree, named slots for project content (section 10) |
| 8 | Draft, preview, diff, publish, rollback | Immutable release, compare-and-swap, outbox |
| 9 | Delivery API | Pull plus ETag, webhook only refreshes |
| 10 | Infrastructure and operations | New Vercel project, TiDB, auto migrations on production deploy (S, ADR-09) |

## 4. System context

- **P1-R8** Current state (read-only observation): 20 block definitions (zod schemas) live in lil.p `packages/contracts`; 20 renderers live in lil.p `apps/web/src/modules/blocks/components/`. lil.p already consumes cms-core (`createRegistry` from `@parker2808/cms-core/contracts`; `HOST_TREE_REGISTRY`). The plan extends this direction.
- **P1-R9** Studio and `packages/builder` import `@parker2808/cms-core` via `workspace:*`. lil.p pins the Release tarball (currently `vendor/cms-core/parker2808-cms-core-0.1.0.tgz`).

Figure (proposed). Nodes: `@parker2808/cms-core` (pkg), `@parker2808/cms-builder` (bld, proposed), Owner, Studio, Project (lil.p), GitHub, Studio TiDB. Edges: Studio imports pkg; Project imports bld; Studio sends release data and webhook to Project (data, not code dependency); Owner uses Studio over HTTPS; Owner authenticates with GitHub OAuth; Studio uses TiDB through Prisma. No edge goes from cms-core to lil.p.

| Party | Owns | Does not own |
|---|---|---|
| Owner | Every publish decision | - |
| Studio | Tokens, component config, fragments, page templates, releases, channels, audit | Real content, project-specific blocks, project DB |
| cms-core (root) | Contracts, engine, tree, renderer, `theme.css`; adds `./release` and `./blocks` (generic blocks) | Data, Studio UI, anything lil.p |
| `packages/builder` (new) | Shared builder: pure core and React UI, moved from lil.p | Storage, API, permissions |
| Project (lil.p) | Content, project-specific blocks (built on cms-core), content API (Nest 11), own DB, overrides | Releases (read only), shared code |
| GitHub | Owner identity (OAuth), Release tarball hosting | - |
| TiDB | Studio data, separate from lil.p DB | - |
| Vercel | Runs Studio (Hobby; limits to verify in S2) | - |

## 5. Containers and repo layout

Figure (proposed). Import arrows run from Studio and lil.p to cms-core packages only. In Studio, route handlers parse, authorize and call a service. Delivery is read-only. The webhook sender fires right after commit and reads the outbox in the DB for retries. Edges: builder->core import; lil.p->builder import; Studio UI->core import; UI->`/api/studio` fetch+CSRF; UI->`/preview` postMessage; api->`server/` modules zod parse; svc->DB transaction; svc->`/api/delivery/v1` readRelease; delivery->project GET+ETag; DB->webhook sender outbox; webhook->project signed webhook.

| Path (proposed) | Contains | Published? | Imported by |
|---|---|---|---|
| `src/` (root) | Root package: contracts, engine, tree, react, theme; new `release`, `blocks` (generic blocks) | yes, Release tarball | lil.p, `packages/builder`, `apps/studio` |
| `packages/builder/` (new) | Shared builder from lil.p: `core` entry (pure logic) and `react` entry (UI). Private, separate Release tarball | yes, separate tarball | lil.p, `apps/studio` |
| `apps/studio/app/` | Next routes (UI and `/api/*`), thin | no (Vercel) | - |
| `apps/studio/modules/<feature>/` | `ui/`, `client/`, `server/`, `schema/` per feature | no | only within module and via interfaces |
| `apps/studio/server/` | Prisma client, port adapters, CSRF, errors, audit | no | module `server/` dirs |
| `apps/studio/prisma/` | `schema.prisma`, migrations | no | - |
| `scripts/`, `test/` | Existing check-deps, measure, packed-exports; add tarball-has-no-`apps/` check and dependency-direction check | no | - |
| `docs/archive/` | Old Goal B plans, historical | no | - |

- **P1-R10** Allowed import direction: root `src` imports nothing in the repo; `packages/builder` imports only root package, react, zod; `apps/studio` imports root package and builder. No cms-core package may import lil.p, `@portfolio/*`, `@/*` or `apps/`.
- **P1-R11** Root stays the released package; `files` is only `dist/**`, README, LICENSE, so `apps/` and `packages/` stay out of the root tarball. Add a test asserting this (lesson of 16 Nov).
- **P1-R12** B1 adds `packages/*` to `pnpm-workspace.yaml`; S2 adds `apps/*`. `apps/studio` and `packages/builder` depend on `@parker2808/cms-core: workspace:*`.
- **P1-R13** Dependency-direction check (proposed): cms-core `check-deps` scans `src`, `packages/builder` and `apps/studio`, blocking `@portfolio/`, `@/`, `apps/` and `lil.p`. That script is the guard. lil.p may add its own test that it imports only published cms-core entries.
- **P1-R14** Root `eslint .` runs repo-wide: S2 needs separate config or ignores for `apps/studio` and `packages/builder`; root `tsconfig` includes only `src`, each package has its own tsconfig.
- **P1-R15** New root subpaths, pure and React-free: `./release` (zod for `ComponentConfig`, `ReleaseEnvelope`, `readRelease`, config layer merge) and `./blocks` (generic blocks: schema, defaults, metadata only). The `prose` renderer (remark, rehype, rehype-sanitize) is not part of `./blocks`. It lives in a server-only entry, `./react/server` or a new `./blocks/server`, and is excluded from browser caps (Part 5, P5-R6). No `./manifest` (dropped, U). This is a **public contract change** that needs owner approval.

## 6. Module boundaries

Rule: each piece of state has one owner; each job has one way; callers know as little as possible. Each module under `apps/studio/modules/` has `ui` (React), `client` (HTTP, react-query), `server` (service and repository), `schema` (zod). UI never imports `server`.

| Module | Owns state | Calls | Part |
|---|---|---|---|
| `auth` | Session, owner allowlist | none | 2 |
| `projects` | Project, Channel, delivery tokens | `auth` | 3 |
| `tokens` | Token draft | `auth` | 4 |
| `components` | Draft of base component and generic block config (blocks come from `./blocks`, code), usage index | `projects` | 5 |
| `fragments` | Fragment draft | `components` via interface | 6 |
| `pages` | Page template draft, default SEO | `components`, `fragments` | 7 |
| `releases` | Release, ReleaseItem, Outbox, Channel pointer | via `DraftSource` interface of the 4 draft modules | 8 |
| `delivery` | none (read-only) | `releases`, `projects` | 9 |
| `ops` | Health, export, config | `releases` | 10 |

- **P1-R16** A module never reads another module's tables; only through service interfaces. The only shared part is `server/` (db, http, audit).
- **P1-R17** A route handler does four things: authenticate and CSRF, strict zod parse, call one service, map errors to `{error:{code,message,fieldErrors?}}`. No business logic in routes.
- **P1-R18** Ports reused from `engine`: `PageRepository`, `AuthorizationPolicy`, `AuditWriter`, `CacheInvalidator`, `MediaResolver`. Studio writes Prisma adapters, so logic can move to Nest later.
- **P1-R19** UI components are compound components with a provider supplying `state`, `actions`, `meta`; UI does not know where state comes from.

## 7. Data model (overview)

Details in Parts 3 to 9. JSON documents are validated by package zod; the DB stores JSON, checksum and lookup keys, not per-prop columns.

Figure (proposed). Entities: Project(id, key, name); Channel(projectId, name, releaseId pointer); Release(id, seq, checksum SHA-256, minPackage, notes, createdBy, at; immutable); Outbox(releaseId, projectId, status, attempts, nextAttemptAt); Draft(kind, scope, key, doc JSON, revision, updatedAt); ReleaseItem(releaseId, kind, scope, key, doc, checksum; immutable); ComponentUsage (derived: scope, pageKey, nodeId, type, variant); AuditLog(actor, action, subject, at). Edges: Project 1-n Channel; Channel points to Release; Release spawns Outbox; Draft publishes to ReleaseItem; Release contains ReleaseItem; Draft scanned into ComponentUsage on save. No entity exists for project-specific blocks (U); generic blocks are not stored in the DB because they follow the package version. Unique keys: `Project.key`, `Release.seq`, `(kind, scope, key)` of Draft.

| ID | Rule | Enforcement (proposed) |
|---|---|---|
| P1-R20 | Releases are immutable | Repository exposes only create and read; SHA-256 checksum over canonical JSON, re-verified on read; a test fails if an update path appears. Optionally a DB account without UPDATE/DELETE on release tables (TiDB is MySQL-compatible so per-table GRANT is feasible; **verify in S2**) |
| P1-R21 | One draft per `(kind, scope, key)` | Unique index; save by compare-and-swap `UPDATE ... SET revision = revision + 1 WHERE id = ? AND revision = ?`; 0 rows returns 409 (matches existing `DraftAutosave`) |
| P1-R22 | Only two things are mutable | `Channel.releaseId` pointer and `Draft`. Everything else is append-only |
| P1-R23 | Scope | Every item has `scope`: `shared` (base components, common tokens) or a `projectKey` (page templates, fragments of that project). Delivery returns shared items plus that project's items |
- **P1-R24** Outbox row is created in the same transaction as the Release and the pointer move; before sending, compare with the current pointer so an older release is never sent (lesson of 5 Dec).
- **P1-R25** Size limits: each doc max 256 KiB, 500 nodes, depth 5 (existing `TREE_LIMITS`). Release payload max 1 MiB (proposed). TiDB JSON column limit to verify in S2.
- **P1-R26** Identifiers: ULID strings as keys plus a monotonically increasing `seq` for display (r12, r13).
- **P1-R27** Migrations (S, auto on deploy, question W): `prisma migrate dev` only on a disposable local DB. Production runs `prisma migrate deploy` only when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main`, and only after the migration classifier in Part 10. Previews never migrate. `next build` does not touch the DB, so a Preview build passes without `DATABASE_URL`. The DB URL exists only as a Vercel Production env var, never in repo or logs. Only expand migrations under `prisma/migrations` auto-run. Contract migrations live in `prisma/manual/` and are applied by the owner after an export. A failing migration fails the build and stops the deploy. The running version stays. TiDB cannot roll back DDL, so each migration is small and idempotent. Agents never connect to a real DB. Seed data is clearly fake. The owner-run P3009 runbook is in Part 10.
- **P1-R28** The same classifier script runs in the local gate, in CI (TiDB container, from empty and from the previous `main` schema) and in the Vercel Production build before `prisma migrate deploy`. It fails closed on unparseable SQL and on any non-expand statement. While this repo is public, the required checks in Part 10 are enforced. If the repo is private again on GitHub Free, those checks are not enforced, and the in-build guard plus the local gate remain.

## 8. Data flows

Figure (proposed). Success path: Edit -> Draft (autosave) -> Review -> Publish transaction -> Release+pointer -> signed webhook (via outbox) -> project fetch (revalidate) -> `readRelease` -> project renders page. Failure path: project fetch fails -> bundled snapshot.

| Flow | Steps | Guarantee | On failure |
|---|---|---|---|
| A. Edit into draft | UI validates with zod locally, then `PUT /api/studio/drafts/:kind/:scope/:key` with `expectedRevision`; server strict-parses with `readTree` or the zod of base components and generic blocks, then compare-and-swap | Stored draft is always valid; invalid values live only in the local form | 409: keep local copy and ask (keep, reload, export to file); 422: per-field errors |
| B. Publish | `POST /api/studio/releases`: authorize, re-validate everything (`validateTreeForPublish`, policy, bilingual SEO, `minPackage`), then **one transaction**: create Release and Items, move Channel pointer, add Outbox, write Audit | All or nothing; release has checksum | Any error rolls back the transaction; draft intact |
| C. Delivery | Project `GET /api/delivery/v1/:project/:channel` (read auth decided in Part 9: read token); server returns checksum-verified envelope with `ETag`; signed webhook only signals refresh | Pull is the source of truth; if the webhook is lost, cache TTL still refreshes | Webhook failure: resend from outbox on the next request; project still self-refreshes |
| D. Project renders | `readRelease` (from `./release`) validates the envelope and merges layers: package defaults, component config, node props in the page, project override; then `renderTree` | Same zod and renderer as preview | API down: use previously loaded release, else bundled snapshot |

| Route family | Caller | Auth | Notes |
|---|---|---|---|
| `/api/studio/*` | Studio UI | Host-only session cookie, Origin and CSRF | Parts 2 and 8 |
| `/api/delivery/v1/*` | Project | Part 9 (hashed read token) | Read-only, versioned `v1`. No path for a project to write into Studio (O void) |
| `/preview/*` | Studio iframe | Same session, sandbox | No chrome; Part 8 |

Operational note: the webhook is sent right after commit and does not rely on cron, because the Vercel Hobby cron limit (believed once per day) must be verified in Part 10. The design stays correct if the webhook never arrives.

## 9. Dependency direction and builder move (lil.p to cms-core)

Read-only inspection of lil.p `apps/web/src/modules/admin-pages/builder/` (commit `20bcabea`): 3511 lines of code plus 810 lines of CSS. Principle: the builder is shared code so it belongs in cms-core; lil.p and Studio both consume it. The earlier "copy into `apps/studio`" approach is dropped.

Figure (proposed). All import arrows point into cms-core. The old lil.p builder (dashed) is removed after lil.p switches to the builder package. Host adapters (storage, i18n, UI kit) live in each app. Nodes: old builder (lil.p), `@parker2808/cms-core`, builder/core, builder/react, apps/studio, lil.p admin. Edges: old->builder/core one-time move; builder/core->cms-core; builder/react->builder/core; studio->builder/core; lil.p->builder/react.

| Where the builder lives | Pros | Cons | Verdict |
|---|---|---|---|
| **New workspace package `packages/builder`** in cms-core, separate tarball | Root gzip budget unchanged (measure script only counts root entries); own version; builder UI not pulled into project public sites; may depend on root package | One more package and tarball flow; lil.p pins one more tarball | **decided (T)** |
| New subpaths `./builder`, `./builder/react` of the root package | One package, one tarball | Measure script and gzip caps must expand; root bloat risk; builder UI and renderer share a version | alternative |
| Builder only in `apps/studio` (previous draft) | Fewer packages | lil.p cannot reuse; violates required dependency direction | rejected |

| Group in lil.p builder | Files (lines) | Host coupling | Target | Approach |
|---|---|---|---|---|
| Pure logic (736 lines) | `canvas/model.ts` 227, `canvas/commands.ts` 65, `history/adapter.ts` 146, `layers/keyboard.ts` 49, `properties/editor-model.ts` 205, `autosave/recovery.ts` 44 | none | `packages/builder` entry `core` | Move as is with tests; reuse `createTreeHistory`, `DraftAutosave`, `applyTreeOperation` from the root package |
| Light (204 lines) | `palette/catalog.ts` 96, `properties/registry.ts` 9, `autosave/transport.ts` 99 | `@portfolio/contracts`, api-client | entry `core`, as ports | Registry and `DraftTransport` become parameters (interfaces); each host supplies an adapter (lil.p admin API; Studio `/api/studio/drafts/*`) |
| UI (2571 lines + 810 CSS) | `BuilderShell.tsx` 1213, `BuilderHost.tsx` 634, `properties/PropertiesPanel.tsx` 479, `BuilderVersionActions.tsx` 245 | `@portfolio/ui` (7 components), `next-intl`, block meta constants, `use-me` hook | entry `react` | Move and cut host coupling: labels via host-supplied i18n interface. Grok (2026-12-09): the default kit covers **nine host UI components**, the seven `@portfolio/ui` imports from the lil.p audit plus **Sheet** and **AlertDialog** for `BuilderVersionActions`. `BuilderUiKit` in `ports.ts` exposes **21 replaceable slots** grouped under those compounds: Button (1); Input (1); Textarea (1); Select (Select, SelectTrigger, SelectValue, SelectContent, SelectItem); Switch (1); Sheet (Sheet, SheetTrigger, SheetContent, SheetTitle); AlertDialog (AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel). Host may replace any slot; tokens use `--builder-*` defaults in `styles.css`; block meta from `createEditorMetadata` and catalog; session and permissions supplied by host |

- **P1-R29** Boundary: `packages/builder` contains only what both hosts need (layout tree, canvas, HTML5 drag with keyboard (K), properties panel, history, autosave via `DraftTransport`). Studio-only (publish, release, diff, permissions) stays in `apps/studio`; lil.p-only (admin API, content data) stays in lil.p. UI is compound components with a provider supplying `state`, `actions`, `meta`.
- **P1-R30** Version: builder has its own semver; breaking contract change bumps major; lil.p pins a builder tarball in `vendor/` like cms-core 0.1.0.
- **P1-R31** Keep lil.p working during the move: nothing deleted in lil.p before B4; a feature flag allows instant return to the old builder.

Builder move milestones (no dates):

| ID | Step | Notes |
|---|---|---|
| B1 | Create `packages/builder` in cms-core | Move pure logic with tests; add registry and transport ports; publish a trial tarball; root gate budget unchanged |
| B2 | Move builder UI | Split `BuilderShell` around the provider; extract i18n, UI kit and block meta into ports; stories or tests for states |
| B3 | lil.p switches to the builder package | PR in lil.p, needs owner approval; pin new tarball, write adapters (admin API, next-intl, `@portfolio/ui`), run both versions behind a flag |
| B4 | Remove lil.p's old builder | Separate PR once the new one passes the same tests and behavior; document how to roll back |
| B5 | Studio uses the same builder package | `apps/studio` imports `packages/builder` with Studio's storage adapter; no second builder |

Risk: separating host coupling from the UI costs more than copying; the payoff is a single builder.

## 10. Block definitions: generic vs project-specific

Read-only inspection of lil.p `packages/contracts/src/blocks/definitions/` (20 schema files) and `apps/web/src/modules/blocks/components/` (20 renderers). Classification is by schema and renderer coupling to lil.p data services. **Decided U and V:** Studio knows only cms-core generic blocks; project-specific blocks are lil.p code unknown to Studio.

| Block | Props (schema) | lil.p coupling of renderer | Classification |
|---|---|---|---|
| `page-header` | eyebrow, title, intro (EN/VI) | only `@portfolio/ui` (Eyebrow, skeleton) | **generic (decided V)** |
| `prose` | heading, body, aside (Markdown EN/VI) | Markdown component, Reveal | **generic (decided V)**; Markdown pipeline decided in Part 5 |
| `cta-band` | title, intro, showEmail, showSocial | site.service, CopyEmailButton | **generic (decided V)**; contact data via slot |
| `hero` | primaryCta, secondaryCta, showDiagram, showAvailability | site.service, HeroStage, many UI components | boundary, **revisit later (V)** |
| `contact-form` | eyebrow, title, intro | ContactForm, ChannelCards, site.service | boundary, **revisit later (V)** |
| `stat-band` | heading, variant, statIds (refs) | site.service | lil.p-specific (stat data) |
| `case-grid`, `featured-case` | projectIds, projectId, source, limit (refs) | projects.service | lil.p-specific |
| `projects-browser`, `notes-browser` | showFeatured, pageSize | projects, notes, domains, skills, tags services | lil.p-specific |
| `post-list` | heading, limit, tag | posts.service | lil.p-specific |
| `domain-grid`, `skill-groups`, `tech-marquee` | heading | domains, skills, site services | lil.p-specific |
| `about-intro`, `timeline`, `principle-list`, `education-list`, `cv-download` | heading or visibility flags | about, experience, education, principles, site services | lil.p-specific |
| `process` | heading, showPrinciples | process-steps, principles services | lil.p-specific |

- **P1-R32** Summary (V): 3 generic blocks move to cms-core; 2 boundary blocks later; 15 stay lil.p code unknown to Studio. All 20 renderers import `@portfolio/ui` or `@/modules/*`, so "moving a renderer" means **rewriting presentation with cms-core `--builder-*` tokens**, not copying. Data (projects, posts...) always stays with the project and enters via slots or data ports.
- **P1-R33** Block field labels are lil.p i18n keys today (`admin.blocks.*`); in cms-core they must become neutral keys or bundled EN/VI strings (consistent with P).

Consequences of U for other parts:

| Part | Consequence | To settle in that part |
|---|---|---|
| 3 | Project has only key, name, channels. No block declaration, no push token, no project write path | How a project authenticates reads (Part 9) |
| 5 | Studio edits 10 items: 7 base components (heading, paragraph, rich-text, image, button, divider, spacer) and 3 generic blocks. 15 project blocks (and 2 boundary blocks until moved) do not appear; lil.p edits them in code and its admin. Studio variant/size config does not apply to them | Owner confirms Studio does not control project-block UI. Markdown pipeline for `prose` |
| 7 | Page templates contain only base nodes and generic blocks. Places needing project blocks are **named slots** filled by lil.p. Preview shows placeholders. The publish rule "exactly one h1" and required roles only cover what Studio knows; if the h1 is in a slot lil.p must check | Tree extension with named slot node; slot flag "must contain h1"; `pages` and `maxPerPage` of generic blocks use host-supplied page keys |
| 8, 9 | Preview renders base components and generic blocks only. Release holds only Studio-owned items; lil.p merges its own blocks when rendering. Delivery envelope contains no project blocks | Slot contract in the envelope (Part 9) |

## 11. S0: docs change (proposed text)

S0 is a docs-only PR in cms-core done before any code (M). Text is English because it is repo documentation. Dates are filled at PR time. No PR created and no file edited yet.

| File | Current (excerpt) | Proposed (English) |
|---|---|---|
| `PROJECT_CONTEXT.md` §7, bullet Scope | This repository ships only `@parker2808/cms-core` ... Content management, the CMS API, admin site, and database remain in lil.p. Goal B ... is dropped | Scope (Parker, DATE, supersedes the 5 Dec 2026 21:49 ICT scope): This repository ships the publishable package `@parker2808/cms-core` (UI primitives, tree/renderer/editor logic, contracts, `theme.css`, generic block definitions and the release contract), `packages/builder` (shared builder logic and React UI, extracted from the lil.p builder) and `apps/studio`, a private Next.js app that manages design tokens, component configuration, page templates and immutable releases for host projects. Studio owns its own database and delivery API. Host projects such as lil.p keep their content, content CMS, content API, host policy, database and any project-specific blocks, which they add through the `defineBlock` and `createRegistry` extension points. Dependency direction (Parker, DATE): host projects such as lil.p depend on cms-core and reuse its packages. cms-core, including the root package, `packages/builder` and `apps/studio`, never imports, copies at runtime or depends on lil.p code, and Studio never relies on lil.p to learn which blocks exist. Goal B (independent content CMS API, content admin site, Page content migration) stays dropped; `docs/archive/` stays historical. |
| `PROJECT_CONTEXT.md` §9 | No disposable-database or browser jobs apply to this package-only tree. | The package gate is unchanged. Studio adds its own gate: typecheck, lint, unit tests, tests against a disposable local database, and Playwright against a production build. Local Playwright runs on the Mac use Chrome with `--use-mock-keychain` and `--password-store=basic`. Production migrations for Studio run only from the Vercel production build via `prisma migrate deploy` when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main`, after the expand classifier (never for previews). Agents never run migrations and never connect to a production database. |
| `PROJECT_CONTEXT.md` §7, bullet Obsolete Vercel link | The Vercel Hobby project `lil-p-admin` may still be connected ... no valid deploy path | Studio deploys from a new Vercel project whose Root Directory is `apps/studio` (Parker, DATE). `lil-p-admin` is not reused. Agents still do not change Vercel settings. |
| `docs/LESSONS.md`, 5 Dec entry | Package-only scope ... do not reintroduce `apps/*`, `tools/migrate`, or deploy Blueprints here without an explicit new decision. | Keep the entry and append: (Partly superseded by the DATE entry below.) |
| `docs/LESSONS.md`, new top entry | (none) | DATE (Parker): Scope extended to Studio. `apps/studio` is allowed as a separate private pnpm workspace. The root stays the release-gated package and its packed artifact never contains `apps/` or `packages/builder`. `packages/builder` is a separate private workspace package. Dependency direction (Parker, DATE): host projects such as lil.p depend on cms-core and reuse its packages. cms-core, including the root package, `packages/builder` and `apps/studio`, never imports, copies at runtime or depends on lil.p code, and Studio never relies on lil.p to learn which blocks exist. Studio database migrations run automatically only in the Vercel production build and are expand-only; destructive migrations need Parker's approval. Goal B stays dropped: no content CMS, content API or content admin here. |
| `STRUCTURE.md` | Host applications, APIs, databases, and content management live in lil.p, not in this tree. | Add bullet: `packages/builder/`: shared builder logic and React UI extracted from the lil.p builder; lil.p and Studio import it. Add bullet: `apps/studio/`: private Next.js app (design tokens, component configuration, page templates, releases, delivery API); not part of the packed artifact. Replace the last sentence: Host applications and their content management, content APIs and databases live in lil.p. Studio has its own database and delivery API under `apps/studio/`. Dependencies point from lil.p to cms-core only. |
| `docs/agent-rules.md` | Goal B dropped paragraph; and: All block definitions, host policy, API routes and EN/VI UI remain in lil.p. | Append to the Goal B paragraph: Studio (`apps/studio`) is in scope from DATE; it never stores host content. Replace the last: Generic block definitions live in cms-core. lil.p keeps its project-specific blocks, host policy, content API routes and its EN/VI UI, and adds project-specific blocks through `defineBlock` and `createRegistry`. Studio UI strings live in `apps/studio`. Dependency direction (Parker, DATE): host projects such as lil.p depend on cms-core and reuse its packages. cms-core, including the root package, `packages/builder` and `apps/studio`, never imports, copies at runtime or depends on lil.p code, and Studio never relies on lil.p to learn which blocks exist. |
| `README.md` and `CHANGELOG.md` | Private repository for `@parker2808/cms-core`, the standalone library | README: mention the private Studio app and the shared builder package; add rows `packages/builder \| private \| Shared builder logic and React UI` and `apps/studio \| private \| Studio app, not published` to the Package table. State that lil.p depends on cms-core, never the reverse. CHANGELOG Unreleased: Document Studio scope and the supersession of the package-only scope. |

Not in S0 (done in S2 with code): `pnpm-workspace.yaml` adds `apps/*`, eslint and tsconfig for Studio, tarball-has-no-`apps/` test, path-filtered CI jobs, new Vercel project, build command with migration. S0 does not touch `AGENTS.md`; the Studio gate entry is added in S2.

## 12. Non-functional requirements

"proposed" values are unmeasured numbers set for review. "existing" values are read from the repo.

| ID | Metric | Target | Measured by | Basis |
|---|---|---|---|---|
| P1-N1 | Package browser JS (contracts + engine + tree) | Keep 60 KiB gzip cap; currently 7916 B | `measure-cms-core` in `pnpm build` | existing (5 Dec build; re-measure in S1) |
| P1-N2 | Package `./react` plus `./react/server` | Keep 35 KiB gzip cap; currently 4644 B; `react/server` 3470 B; `theme.css` 2130 B counted separately | same | existing |
| P1-N3 | New `./release`, `./blocks` | Schema-only, pure, React-free. Added to the measure script. Proposed cap 8 KiB gzip each. The `prose` renderer is a separate server-only entry and is excluded from these browser caps. Its cap is set after S1 measurement | `measure`, `check-deps` | proposed |
| P1-N4 | `packages/builder` | Own caps, not added to root caps: core ESM 6366 B / CJS 6972 B gzip (cap 8715 B each, confirmed (Grok, 2026-12-09 03:07 ICT)); react ESM 23860 B / CJS 24657 B gzip (caps 29825 B / 30822 B, measured x 1.25 rounded up, confirmed); `react/styles.css` 3798 B gzip (cap 4748 B, confirmed). React entry externalizes `@parker2808/cms-builder/core` so hosts loading `./core` and `./react` share one core instance. | `packages/builder/scripts/measure-builder.mjs` in builder `pnpm build`; `packed-exports.test.mjs`, `react-styles.test.mjs` | confirmed (lil.cms-core per B2 brief cap rule, 2026-12-09) |
| P1-N5 | Dependency direction | 0 imports from cms-core (`src`, `packages/builder`, `apps/studio`) to lil.p, `@portfolio/*`, `@/*` | extended `check-deps`, packed-exports test | rule t46u |
| P1-N6 | Studio first-load JS | List screens max 200 KiB gzip; lazy composer max 350 KiB gzip; fixed after S2 baseline | Next bundle analyzer | proposed |
| P1-N7 | Web Vitals of Studio screens | LCP at most 2.5 s, INP at most 200 ms, CLS at most 0.1 | Lighthouse, `web-quality-audit` | Core Web Vitals "good" |
| P1-N8 | Preview latency | Field change to iframe update at most 100 ms | Playwright timing | proposed |
| P1-N9 | Draft save | 500 ms debounce (existing); response p95 at most 500 ms incl. cold start | route timing logs | debounce existing, p95 proposed |
| P1-N10 | Delivery | 304 when the per-project content checksum is unchanged. Project cache TTL is 60 s. Conditional GET after the TTL. Publish reaches the project within 60 s when the webhook arrives | integration test on preview | proposed |
| P1-N11 | Data limits | Doc max 256 KiB, 500 nodes, depth 5; release max 1 MiB | `readTree`, tests | doc existing (`TREE_LIMITS`), release proposed |
| P1-N12 | Availability | Studio or DB outage does not take projects down: loaded release or bundled snapshot | connection-loss test in S6 | proposed |
| P1-N13 | Security | Single owner in allowlist; httpOnly host-only cookie; Origin and CSRF on all writes; strict zod on all routes (reject unknown fields); HMAC plus timestamp webhook; delivery read token hashed; no stack traces; rate limit on sign-in and delivery; append-only audit; secrets only in Vercel env | `web-api-security-review`, `secrets-hygiene` | lesson 16 Nov and skill checklist |
| P1-N14 | Accessibility | WCAG 2.2 AA, tap targets at least 44 px (`theme.css`), `:focus-visible`, keyboard drag, `aria-live` errors | `web-interface-review`, axe | existing rules |
| P1-N15 | Cost | 0 USD, free services only. Vercel Hobby and TiDB free limits **not verified today**; verify in S2 | S2 checklist | unverified |
| P1-N16 | Migration on deploy (S) | Production and `main` only, after the classifier. Migration failure stops deploy. Only expand SQL under `prisma/migrations` auto-runs. Duration stays within the Vercel Hobby build limit (verify in S2) | build log; TiDB container from empty and from previous `main` | proposed, unverified |
| P1-N17 | Gate | Root `release-gate` job `standalone` stays. Studio uses workflow `studio-gate.yml`. The required check is the always-running job `studio-gate-result`. Estimate minutes per PR as the sum of measured job durations on that run. Do not invent a number. Public repos get free Actions minutes. A private repo on GitHub Free uses the monthly free minute budget | local gate first, Actions run durations | existing rule |

## 13. ADRs

Format: context, decision, alternatives, trade-off. Status **decided** carries the question code; otherwise **proposed**.

- **ADR-01 (proposed) Monorepo in cms-core, root stays the package.** Context: Studio needs the same schema and renderer as the package. Decision: `apps/studio` is a private workspace; root remains the release package. Alternatives: separate Studio repo (two places hold the schema, drift); move root to `packages/cms-core` (changes release paths, high risk). Trade-off: root must be protected from `apps/` by tarball test and separate lint config.
- **ADR-02 (proposed) Studio owns a DB; projects read only through delivery.** Context: lil.p has its own DB and content API. Decision: Studio writes only to its own TiDB; a project never writes to Studio. Alternatives: write into lil.p DB (tight coupling); Git as JSON store (no infra, but hard to diff, roll back, preview in real time). Trade-off: one more DB to operate and back up.
- **ADR-03 (decided U, V) Generic blocks belong to cms-core; project blocks only in lil.p; Studio does not know them.** Context: 20 block definitions live in lil.p; owner required lil.p to depend on cms-core only (t46u) and decided U (t47u). Decision: `page-header`, `prose`, `cta-band` move to cms-core (`./blocks`). lil.p imports them and adds its own via `defineBlock` and `createRegistry`, only on the lil.p side. No `ProjectBlockContract`, JSON declaration or upload flow. Alternatives: uploaded data declarations; project pushes declarations (O, void); move all 20 blocks. Trade-off: Studio edits base components and generic blocks only; generic renderers must be rewritten with cms-core tokens.
- **ADR-04 (decided N) One workspace-wide immutable release line, scoped items, per-channel pointer.** Decision: one release timeline; each item carries `scope`; each project has its own Channel pointer. Alternatives: a release line per project (simpler with one project, duplicates shared data, token sync hard). Trade-off: publish touches every project with shared scope; token and base components stay consistent.
- **ADR-05 (proposed) Pull delivery with ETag; webhook only refreshes.** Decision: project fetches release JSON and caches it for 60 s, then sends a conditional GET. The ETag is the per-project content checksum (Part 9). A signed webhook (HMAC plus timestamp) signals refresh. The bundled snapshot is the fallback when the API fails. lil.p refreshes that bundled snapshot at lil.p build time (step S10). Alternatives: push files into the project repo by PR (safe, slow, auto-PRs); load only at build time (rebuild on every change). Trade-off: project needs a reader and a cache. A Studio outage does not take the project down.
- **ADR-06 (proposed) Thin route handlers; framework-independent logic in `server/`.** Context: L chose route handlers on Vercel. Decision: routes only authenticate, parse, call a service, map errors; services use `engine` ports. Alternatives: separate Nest service like lil.p API (extra service, cold start on free tier); Render free (hung before, no `preDeployCommand`). Trade-off: discipline required to keep logic out of routes.
- **ADR-07 (decided T) Builder moves into cms-core `packages/builder`; lil.p and Studio share it.** Context: builder in lil.p is 3511 lines of code and 810 of CSS; owner required lil.p to reuse cms-core packages (t46u), decided T (t47u). Decision: workspace package `packages/builder` (entries `core` and `react`); host coupling becomes ports (registry, transport, i18n, UI kit). Registry is a parameter: Studio passes generic blocks, lil.p adds its own. lil.p then imports this package and drops its copy. Alternatives: root subpath `./builder` (gzip budget impact); builder only in `apps/studio` (old H, void). Trade-off: one more package and tarball flow; one builder remains.
- **ADR-08 (proposed) DB stores zod-validated JSON docs, not normalized props.** Decision: relations only for pointers, lookup keys and indexes; config content is JSON plus checksum, validated by package zod on write and read. Alternatives: tables per component type and prop (DB migration on every schema change). Trade-off: limited querying inside JSON, offset by the derived `ComponentUsage` index.
- **ADR-09 (decided S) Studio DB migrations auto-run on production deploy, expand-only.** Context: owner chose auto-run on deploy (replacing "Mac only"). Risk: TiDB has no transactional DDL, so a failed migration can leave the DB half-applied. Agents may not touch real DBs. On GitHub Free, required checks are enforced only while the repo is public. Decision: (1) `prisma migrate deploy` only when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main`, after the Part 10 classifier. (2) Previews never migrate and have no production DB URL. `next build` does not open the DB. (3) DB URL only as a Vercel Production env var. (4) Only expand SQL under `prisma/migrations` auto-runs. The classifier allows CREATE TABLE, ADD nullable or defaulted COLUMN, CREATE INDEX, and ADD FOREIGN KEY only with `-- fk-check: empty` (Part 10). A foreign key on a populated table goes to `prisma/manual/`. It blocks DROP, RENAME, MODIFY or CHANGE COLUMN type, ALTER ... NOT NULL without a default, TRUNCATE, DELETE and UPDATE. Unparseable SQL fails closed. (5) Contract SQL lives in `prisma/manual/` and is applied by the owner with `prisma db execute` then `prisma migrate resolve --applied`, after an export. (6) A failed migration fails the build. The owner follows the P3009 runbook. Agents never resolve it. (7) Local gate and CI apply migrations on a TiDB container from empty and from the previous `main` schema. Alternatives: Mac-only runner. Auto-run every statement. Trade-off: production deploy can change the schema. Expand-only keeps the previous version runnable. The in-build guard remains if required checks stop being enforced.

## 14. Wireframe WF-1.1: app shell (proposed, not human-approved)

Scope: shell and navigation only. Other screens have wireframes in their parts. Sample numbers are illustrative.

**Global top bar** (all screens): project selector ("Preview as: lil.p" or "no override"), pending-changes button ("3 unpublished changes", opens the pending list), "Review & publish" (Part 8, owner only; disabled for an editor or a viewer with chip "owner only"), nav map, owner account menu (sign out, session; Part 2). Sidebar: Dashboard, Projects, Tokens, Components, Fragments, Pages, Releases, Audit, Settings. At 430 px the sidebar becomes a horizontally scrolling row; tables scroll inside their frame; primary button stays within thumb reach; minimum tap height 44 px.

Screen `shell`: Dashboard.
- Regions: 3 summary cards, projects table, recent activity. No edit forms.
- Cards: Current release (latest) `r12`, 3 Dec, 41 items [Open releases]; Unpublished changes `3` (2 components, 1 page) [Open list]; Last revalidate `OK` lil.p 3 Dec 21:10 [Details].
- Projects table columns: Project, Channel · policy, Release in use, Package, Revalidate. Rows: `lil.p | production · latest | r12 | v0.1.0 | OK`; `(second project) | production · pinned | r11 | v0.1.0 | OK`.
- Recent activity chips: publish r12 (3 Dec 21:09); draft button: variant edit (yesterday); rollback r10 from r11 (28 Nov).
- Pending modal: lists 3 items (component button variants; component cta-band defaults; page home SEO EN); actions [Review & publish, owner only] [Close]. An editor or a viewer sees the button disabled with chip "owner only".

Screen `nav`: navigation map table (Route | Screen | Part):

| Route | Screen | Part |
|---|---|---|
| `/login` | GitHub sign-in (owner) | 2 |
| `/` | Dashboard | 1 |
| `/projects`, `/projects/:key` | Projects and channels | 3 |
| `/tokens` | Theme tokens | 4 |
| `/components`, `/components/:type` | Component list and editor | 5 |
| `/fragments`, `/fragments/:key` | Composite fragments | 6 |
| `/pages`, `/pages/:key` | Page list, composer, SEO | 7 |
| `/releases`, `/releases/:id` | Review, diff, publish, rollback | 8 |
| `/audit` | Audit log | 2 |
| `/settings` | Delivery tokens, webhook, infrastructure | 9, 10 |
| `/preview/*` | Render route for the iframe (no chrome) | 8 |
| `/api/studio/*` | Route handlers for the UI (same origin) | 1, 8 |
| `/api/delivery/v1/*` | Delivery for projects | 9 |
| `/api/health` | Health, no login, no private data | 10 |

Screen `states`: shell states. Each state has one explicit action; nothing silently overwrites.

| State | Content | Action |
|---|---|---|
| Session expired | Unsaved changes kept locally; sign in again and continue | Sign in again (back to `/login`, local draft kept) |
| Draft changed elsewhere (409) | Server revision differs; keep mine, reload, or export to file | Choose resolution (Part 8 dialog) |
| DB unreachable | Studio shows "Studio unavailable". Sign-in and the session lookup need the DB and fail closed. Projects stay on the loaded release or the bundled snapshot | Retry (`/api/health`) |
| Offline | Top banner, save disabled, changes queued | View queue |
| Forbidden (403) | Account not in allowlist; no data shown | Sign out |
| No release yet | Empty dashboard suggests creating the first release from the current draft | Create first release (Part 8) |
| Loading | Skeletons keep final height (no layout jump): release card, projects table | none |

## 15. Risks

| ID | Risk | Level | Mitigation |
|---|---|---|---|
| P1-K1 | Current docs forbid `apps/*` in cms-core; coding before docs change violates them | high | S0 first, owner approves the section 11 text |
| P1-K2 | Dependency direction reversed (cms-core or Studio depends on lil.p code) | high | Rule t46u; extended `check-deps` over `packages/builder` and `apps/studio`; review blocks |
| P1-K3 | 20 lil.p block renderers depend on `@portfolio/ui` and data services; generic renderers must be rewritten | high | Move only 3 generic blocks (V); 2 boundary later; data enters via slots |
| P1-K4 | Builder move breaks lil.p admin | high | Run in parallel behind a flag; remove the old one in a separate PR with rollback (section 9) |
| P1-K5 | `apps/studio` breaks the gate or leaks into the tarball | mid | Tarball test, `files` allowlist, separate eslint and tsconfig, try on a branch |
| P1-K6 | Vercel project `lil-p-admin` still linked and may build new commits | mid | Q: new project; disconnecting `lil-p-admin` is the owner's job; agents do not touch Vercel |
| P1-K7 | Vercel Hobby (cron, runtime, response size) and TiDB free limits unverified | mid | Design does not depend on cron; verify in S2 before large code |
| P1-K8 | Shared builder pulled toward one host | mid | Clear boundary; ports for registry, transport, i18n, UI kit |
| P1-K9 | Studio drifts into a content CMS | mid | G decided; review rejects real-content fields in Studio schema |
| P1-K10 | Auto-migration on production deploy leaves DB half-applied or runs a destructive command (TiDB no DDL rollback) | high | Production and `main` only. Classifier before `prisma migrate deploy`. Contract SQL stays in `prisma/manual/`. Owner P3009 runbook. TiDB container from empty and from previous `main`. Question W |
| P1-K11 | Studio edits only 10 items (U); most lil.p pages remain project blocks outside Studio | mid | Owner confirms expectation in Part 5; U may be reopened (then O too) |
| P1-K12 | Publish rules (exactly one h1, required roles) cannot check slot content | mid | Part 7: slot declares "must contain h1"; lil.p checks its part |
| P1-K13 | Single Studio DB loses data | mid | Release JSON export to the owner's machine (Part 10); immutable releases are easy to back up |
| P1-K14 | Public package contract change (`./release`, `./blocks`) | low | Release v0.2.0, packed-exports test, owner approves each subpath |

## 16. Open questions

Part 1: A, B, C, W (all **default pending**). D, E, F are in Part 3. Full table with defaults: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

## 17. Part 1 acceptance checklist (for reviewers)

- [ ] P1-R1, P1-R10, P1-R13, P1-N5: no path lets cms-core import lil.p.
- [ ] P1-R20 to P1-R22: only `Channel.releaseId` and `Draft` are mutable.
- [ ] ADR-09 and P1-R27: auto-migration is production-only, expand-only, with an SQL-scan gate.
- [ ] Section 10 consequences of U are carried into Parts 3, 5, 7, 8, 9.
- [ ] Section 11 (S0) text does not contradict ADR-09 or question W.
