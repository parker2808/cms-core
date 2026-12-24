## Agent rules

Start with [AGENTS.md](../AGENTS.md), the canonical repository rules, and use
[CLAUDE.md](../CLAUDE.md) for the Claude Code entry point. The checked-in
`.claude/settings.json` permits routine reads, local checks and pushes of
`chore/`, `feat/`, `fix/`, `docs/` and `test/` branches while blocking secret
paths, pushes to `main`, force pushes and production deploys. It does not
authorize merges, deployments, or database access. Who plans, writes and
reviews follows the role map Parker has chosen (default: ai-memory
`rules/ROLE_MAP.md`; a per-job map Parker approves overrides it under ROLE_MAP's per-job override rules; see `CLAUDE.md`).

Full decision authority is task-scoped and applies only when Parker assigns it; see [PROJECT_CONTEXT.md](../PROJECT_CONTEXT.md#full-decision-authority).
Existing review, privacy, CI, and deployment gates still apply.

**Goal B dropped (5 Dec 2026):** Independent CMS API, admin site, Page migration, and deploy Blueprints are out of scope for this repository. Historical proposals live under [docs/archive/](./archive/); they reference paths (`apps/api`, `apps/admin`, `tools/migrate`, `render.yaml`) that are **not** in the tree. Content management, API routes, and databases remain in lil.p. Studio (`apps/studio`) is in scope from 9 Dec 2026; it never stores host content.

This is the private, standalone package (`package.json` version `0.2.0` after S1e; last
published tarball remains `0.1.0` until Parker runs release steps). Pull requests and `main` run
`.github/workflows/release-gate.yml` (`standalone`: frozen install, typecheck, lint,
dependency-boundary gate on root `src`, package tests, and a redacted retained-history
Gitleaks scan) and `.github/workflows/studio-gate.yml` (always-on `changes`, conditional
`gate` when Studio-related paths change, required `studio-gate-result`). The Studio `gate`
job runs root and builder checks, migration classifier script and tests, `git diff --check`,
Gitleaks, and optional `actionlint` / `zizmor` when workflow files changed; later S2 PRs add
steps for Studio app checks, Prisma validate, TiDB jobs, and Playwright once those commands
exist. The root `standalone` job does not run builder steps. A private GitHub Release tarball is the distribution artifact;
the package is not published to a public registry. The host applications are not
switched to this artifact by this release. B1a adds private `@parker2808/cms-builder`; B1b moves
pure builder logic onto `./core` with host ports. Studio S2b adds `scripts/check-migrations.mjs`, an expand-only migration classifier that
will be used in CI and the Production build (Part 10 P10-R3, P10-R4). Run `pnpm check:migrations` locally;
fixtures and rule-tagged tests live under `scripts/check-migrations-fixtures/` and
`scripts/check-migrations.test.mjs`. Shared MySQL/TiDB SQL lexing lives in `scripts/sql-tokenizer.mjs` and is reused by
`scripts/check-migrations.mjs` for statement splitting and all comment-aware scanners;
`checkMigrationSql` classifies from one `splitStatements` pass (no re-tokenize of reconstructed
SQL), uses masked clause heads for `ADD` allow lists and real `ADD FOREIGN KEY` detection, and
rejects executable comment bodies that contain `--` or `#`. Leftover narrow quote helper:
`skipTableReference` in `check-migrations.mjs` (table name after `ALTER TABLE` only).
The script accepts an optional migrations root path
(default `prisma/migrations` when present).

Root `pnpm test` stays root-only and is run by CI (`release-gate.yml`), not locally.
Locally, for a builder change run only the scoped checks: `pnpm builder:lint`,
`pnpm builder:typecheck`, and `pnpm builder:build` when build output changes (those
root scripts invoke `pnpm build` first), plus the changed-only or related builder test
files (a source-only change still needs its related tests); never the whole `pnpm builder:test`. `pnpm builder:build` runs
`packages/builder/scripts/measure-builder.mjs` on `./core`, `./react`, and `./react/styles.css`
gzip sizes (P1-N4 caps on core, react ESM/CJS, and CSS); root
`measure-cms-core.mjs` caps stay root-only. `pnpm builder:measure` matches `pnpm builder:build` and runs the builder measure after tsup. CI
`standalone` does not run builder steps; `studio-gate` `gate` runs `pnpm builder:*` when
Studio-related paths change. `apps/studio` is a private Next.js workspace app (not in the root
tarball). Auth.js (`next-auth` v5) imports are allowed only under `apps/studio/src/server/auth`
(enforced by `check:deps` and ESLint `no-restricted-imports`). Run `pnpm studio:prisma:generate` after a clean checkout (output under
`apps/studio/src/generated/`, gitignored).
Locally, for a Studio change run only the scoped checks for what changed:
`pnpm studio:lint` and `pnpm studio:typecheck`, the changed-only or related Studio test
files (a source-only change still needs its related tests), and `pnpm studio:prisma:validate`
when the Prisma schema or config changes. `pnpm studio:check-routes` and
`pnpm studio:vercel-build` are not test suites: run each when the change needs it.
Do not run the whole-suite scripts (`pnpm studio:test`, `pnpm studio:test:integration`);
CI's `studio-gate` runs them when Studio paths change. `pnpm studio:build` stays a local check only where AGENTS.md
names it (`tsup.config.ts`). `apps/studio` `vercel-build` runs `prisma generate` and
`next build`; only when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main` it runs
`scripts/check-migrations.mjs` then `prisma migrate deploy` (requires Production `DATABASE_URL`).
Preview builds omit migrate and need no `DATABASE_URL`. TiDB integration tests use
`STUDIO_TIDB_TEST_URL` on a throwaway container only. S2f1 adds `apps/studio/src/server/audit/`
(append-only repository, `AuditIp` HMAC) and `apps/studio/src/server/ratelimit/`
(`RateLimitBucket`). S2f2a adds `apps/studio/src/server/http/` (`defineRoute`, CSRF helpers) and
`StudioTx.removeMemberRows` as the only member-delete path.

`@parker2808/cms-core` exports independently built ESM/CJS subpaths:
`./contracts`, `./engine`, `./tree`, `./react`, `./react/server`, `./release`,
`./blocks`, `./blocks/server`, and `./theme.css`. S1c adds `./blocks` (schema-only generic blocks
`page-header`, `prose`, `cta-band`, `slot`, pure `renderTree`, slot map guards,
`FORBIDDEN_SLOT_KEYS`, `localizedTextRequiredSchema`, `genericBlockPropSchemas`, and
tree errors `DUPLICATE_SLOT`, `MISSING_REQUIRED_SLOT`, `INVALID_SLOTS_MAP`). React
`renderTree` accepts optional `slots` and renders `slot` nodes only; `page-header`
counts as H1 in `genericComponentRegistry` for publish checks. S1d adds `./blocks/server`
(server-only `renderProseMarkdown` for `prose`; pinned remark/rehype runtime deps, external to
browser bundles). S1a and S1b add
`./release` (Studio v2 phase S1): release envelope parsing,
token schema and CSS helpers, component config zod docs, `resolveNodeProps`,
`createDeliveryClient`, and `verifyWebhook`. S1e adds `STUDIO_FIELD_LABELS` and
`getStudioLabel` (P5-R3 bilingual prop labels for the 10 Studio components). It stays React-free and is server runtime only
(Node.js 22+ per root `engines`, `node:crypto` for checksums; not browser or edge bundles). B4 provides generic Zod
page/block/locale/snapshot contracts, `defineBlock`, `createRegistry`, and the
host-keyed page-allowance predicate through `./contracts`. The host keeps all
20 block definitions and composes its finite block-type schema from them.
`./engine` provides B5's pure registry-injected policy, stable ordering,
strict snapshots, version migrations and typed host ports. The Nest adapter
remains host-owned; B5b wires it through a direct API production dependency.
B6's `./react/server` contains headless ordered
block dispatch with host-supplied renderers, grouping, wrappers, and draft-only
unknown notices; it imports no client form/widget code. `./react` exposes Zod
schema field derivation, headless form controls and editor metadata, preserving
the built `"use client"` directive in ESM and CJS. All subpaths publish
CommonJS and legacy TypeScript subpath resolution for the existing hosts.
`schemaToFields(schema, { labelFor, widgetKinds? })` requires the host to
resolve each field path and optional metadata key to a localized label;
missing labels are errors. Core maps only generic widget kinds, while hosts
register domain widgets through `widgetKinds` and supply their own controls.
React 19, React DOM 19 and Zod 4 are peers (also local development dependencies for package tests).

D1's opt-in `./tree` ESM/CJS/types subpath exports bounded versioned tree
schemas, `readTree` for incomplete drafts, `validateTreeForPublish` for H1 (including
`providesH1` on `slot` nodes), required registry roles, migration and lossless legacy conversion helpers, responsive
resolution and typed registry/errors. Depth, size and node limits are checked
before recursive parsing; mobile grids may have one column. Hosts own persistence
and must validate drafts separately from publication. See the
[D1 spec](specs/2026-11-11-cms-d1-versioned-tree.md).

An empty tree is valid for `readTree` autosave, but `validateTreeForPublish` returns `HEADING_RULE` until exactly one H1 exists at every breakpoint. The host must not substitute the draft reader for publication.

D5 adds `applyTreeOperation`, `createTreeHistory`/`commitTreeHistory`/`undoTreeHistory`/`redoTreeHistory` and `DraftAutosave` to `./tree`. Supply an explicit D1 component registry to operations, history and autosave for strict property validation; duplicate operations need a host ID allocator. History coalesces typing on one node/breakpoint/key only within 600ms and retains at most 50 operations by default. Autosave accepts a D2 transport (`save({tree, expectedRevision})` and `read()`) and an injected timer; revisions are decimal strings. `review()` reads the remote draft after a conflict or uncertain save but never overwrites local state. A valid legacy-mode `{tree: null}` response enters `legacy` review status and blocks further saves, retaining the local tree for host export/recovery. `resolveReviewed('acknowledge')` requires a matching builder tree; `resolveReviewed('reload', { discardLocalEdits: true })` requires explicit host confirmation and cannot load a null tree. There is no browser storage or live UI wiring in this package change; see the [D5 spec](specs/2026-11-11-cms-d5-core-logic.md). D6 must supply all 20 host block schemas and test each type; the neutral core does not import portfolio definitions.

Call `endTreeTyping(history)` on blur/explicit commit to close the current coalescing window; editing afterward starts a separate undo entry.
D3's opt-in `renderTree({ input, createElement, labels, registry?, components?, resolveMedia? })` is exported from `./react/server`. Pass the host's React `createElement`; the returned `{ ok, content }` is suitable for both authorized draft preview and public SSR. On failure, it also returns the typed error code and original input, and renders only the host-localized safe warning rather than a partial tree. `INVALID_PROPS` covers invalid resolved media; thrown host renderer/resolver failures return `RENDER_FAILED`. The same draft reader handles both views; call `validateTreeForPublish` separately in the host's publish path. Core supports nested sections, rows, columns and grids (mobile single-column unless explicitly overridden), validated starter components and explicitly registered host components. Responsive row spans apply at mobile/tablet/desktop and a responsive heading emits one semantic heading element. The server entry imports no editor/client module; `theme.css` styles the opt-in `.cms-core .cms-tree` markup with neutral tokens and responsive breakpoints. `CMS_TREE_BROWSER=1 node --test packages/cms-core/test/tree-renderer.test.mjs` runs the computed-layout matrix under the E2E lock; production host snapshot dispatch remains with D2 and route parity with D6. Legacy `renderBlocks` remains the default. See [D3 spec](specs/2026-11-11-cms-d3-shared-ssr-renderer.md).
An empty tree is valid for `readTree` autosave, but `validateTreeForPublish` returns `HEADING_RULE` until exactly one H1 exists. Multiple H1s also fail; the host must not substitute the draft reader for publication.
The semantic `heading` renderer is core-owned: do not pass `components.heading`. A host override returns `RENDER_FAILED` and a safe warning instead of duplicating responsive heading tags.
D5 adds `applyTreeOperation`, `createTreeHistory`/`commitTreeHistory`/`undoTreeHistory`/`redoTreeHistory` and `DraftAutosave` to `./tree`. Supply the host's explicit D1 component registry for edits, history and autosave; core never imports host definitions. Autosave uses decimal-string D2 revisions, keeps local edits through 409 and uncertain saves, and treats a legacy-mode `tree: null` as blocked review rather than an empty builder. Remote reload requires explicit `discardLocalEdits: true`. D6's 20-definition gate is described in [the D6 spec](specs/2026-11-11-cms-d6-route-parity.md); see also [D5 core logic](specs/2026-11-11-cms-d5-core-logic.md).

D3 adds opt-in `renderTree({ input, createElement, labels, registry?, components?, resolveMedia? })` to `./react/server`. Both draft preview and public SSR use the same bounded draft reader; hosts separately call `validateTreeForPublish` when publishing. Invalid trees produce a localized typed fallback without partial output, while thrown host renderers return `RENDER_FAILED`. Core owns semantic headings: `components.heading` is rejected to prevent duplicate H1 elements. Heading level changes across breakpoints are allowed while editing drafts, but publishing or SSR rejects them with `HEADING_RULE` because each node has one semantic heading tag. Responsive rows and columns are covered by the `CMS_TREE_BROWSER=1` browser matrix; legacy block rendering remains the default until D2 dispatch and D6 route parity. See the [D3 spec](specs/2026-11-11-cms-d3-shared-ssr-renderer.md).
D3 adds opt-in `renderTree({ input, createElement, labels, registry?, components?, resolveMedia? })` to `./react/server`. Draft preview and public SSR share the bounded draft reader; hosts separately call `validateTreeForPublish`. Invalid trees produce a typed localized fallback, while thrown host renderers return `RENDER_FAILED`. Core owns semantic headings and rejects `components.heading`; publish and SSR reject heading-level changes across breakpoints with `HEADING_RULE`. Legacy rendering remains the default until D2/D6 route integration. See the [D3 spec](specs/2026-11-11-cms-d3-shared-ssr-renderer.md).

Build and check the browser gzip budgets with `pnpm build` from this package (or
`pnpm --filter @parker2808/cms-core build` from the monorepo).
Run `pnpm check:deps` in either location to reject workspace/host dependencies
and imports from outside this package; CI runs this package-local gate after
the monorepo static checks. Its focused tests cover static imports, re-exports,
type imports, literal dynamic imports and CommonJS imports. Nonliteral computed
imports still require manual review during extraction.
The build runs `scripts/measure-cms-core.mjs` and fails above 60 KiB combined
contracts+engine+tree or 35 KiB combined `./react` + `./react/server`. These are **minified ESM artifact gzip sums**
(excluding only declared React/React DOM/Zod peer imports), not a claim about
downstream app tree-shaking. The package is private and `UNLICENSED`; only
`dist/**`, this README, the license notice and the manifest belong in its archive.
Generic block definitions live in cms-core. lil.p keeps its project-specific blocks, host policy, content API routes and its EN/VI UI, and adds project-specific blocks through `defineBlock` and `createRegistry`. Studio UI strings live in `apps/studio`. **Dependency direction (Parker, 9 Dec 2026):** host projects such as lil.p depend on cms-core and reuse its packages. cms-core, including the root package, `packages/builder` and `apps/studio`, never imports, copies at runtime or depends on lil.p code, and Studio never relies on lil.p to learn which blocks exist.
See the [B4 spec](specs/2026-11-10-cms-b4-contracts-registry.md)
for the measured extraction baseline and rollback and the
[B6 spec](specs/2026-11-11-cms-core-b6-react.md) for the React split and tests.

For a standalone extraction, run `pnpm install --lockfile-only` once with pnpm
10.34.9, commit the resulting package-root `pnpm-lock.yaml` in the private
repository, then require `pnpm install --frozen-lockfile` in CI. The monorepo
uses its root lockfile instead; do not copy that workspace lockfile into this
package or add a second lockfile to the public monorepo.