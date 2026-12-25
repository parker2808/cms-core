# CMS core

Private repository for `@parker2808/cms-core`, the standalone library (`src/`, `test/`,
`scripts/`), the shared builder package (`packages/builder`), and the private Studio app
(`apps/studio`). Host projects such as lil.p depend on cms-core; cms-core never depends on
lil.p. Package layout and boundaries are in
[STRUCTURE.md](STRUCTURE.md) and [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md).

**Temporary visibility (Parker, 9 Dec 2026 ICT):** The GitHub repository is public until
Studio v2 in `docs/plans/studio-v2` is fully implemented. Parker will return it to private
afterward. Agents must not raise findings about public visibility or about docs that still
call the repository private.

## Package

| Path | Package | Role |
| --- | --- | --- |
| `.` | `@parker2808/cms-core` | Contracts, engine, tree, release, React server/client subpaths; packed release artifact |
| `packages/builder` | `@parker2808/cms-builder` (private) | Builder package; `./core` logic and `./react` UI (`BuilderHost`, `BuilderShell`, `PropertiesPanel`, `./react/styles.css`, measured gzip caps on core, react, and CSS) |
| `apps/studio` | private | Studio app, not published |

Public subpaths: `./contracts`, `./engine`, `./tree`, `./react`, `./react/server`,
`./release`, `./blocks`, `./blocks/server`, and `./theme.css`. The `./release` subpath depends on `node:crypto` for
checksums. It is server runtime only: use it from Node.js 22+ (see `engines` in
`package.json`) or matching Next.js Node runtimes, not from browser or edge bundles.
`createDeliveryClient` (optional `timeoutMs`, default 5000 per request) and `verifyWebhook`
belong there too. If `createDeliveryClient` receives an already-aborted construction-time
`signal`, later `get()` calls ignore it and use a fresh per-request timeout signal instead.

`readRelease` keeps unknown envelope, `release` and item fields, and includes them in the checksum,
so additive delivery changes do not break older clients. When `lastSeenChannelRevision` is given, the
channel revision decides the ordering: a rollback (lower seq, higher revision) is accepted. The
envelope may carry an optional `imageHosts` list. `createDeliveryClient` falls back when a response's
`project` or `channel` differs from its options. The compatibility promise for unknown fields holds from
this version on: a client built before it is strict and rejects an envelope that carries `imageHosts`.
The delivery endpoint leaves `imageHosts` out when a project has no hosts, so an absent field means an
empty list.

Key `./release` symbols: `ReleaseEnvelope`, `readRelease`, `TOKEN_SCHEMA`, `resolveTokens`,
`renderTokenCss`, `contrastReport`, `STUDIO_COMPONENTS`, `STUDIO_FIELD_LABELS`,
`getStudioLabel`, `ComponentConfigDoc`, `ComponentOverrideDoc`, `parseComponentConfigDoc`,
`parseComponentOverrideDoc`, `resolveNodeProps`, `createDeliveryClient`, and `verifyWebhook`.

Design token CSS: `renderTokenCss` returns rules that target `.cms-core` only. Light values use the
selector `.cms-core.cms-core`, and dark values use doubled forms of the dark selectors in `theme.css`,
so they apply inside an element with the `cms-core` class and win over `theme.css`'s own `.cms-core`
declarations. The output contains only tokens that differ from the package defaults, which come from
`theme.css` at build time. Hosts must therefore keep `theme.css` loaded, and must regenerate the token
CSS after upgrading `@parker2808/cms-core`, because the set of emitted tokens depends on the defaults of
the version that renders it.

Studio field labels (P5-R3): `STUDIO_FIELD_LABELS` maps each of the 10 `STUDIO_COMPONENTS`
types to prop field paths with `{ en, vi }` strings. `getStudioLabel(type, fieldPath, locale)`
returns the label, matches locales by base language (case-insensitive, including region tags
like `vi-VN`), falls back unknown locales to `en`, returns the path for unknown components or
fields, and returns the path when a field is missing. Vietnamese text lives only in those label values; use this map with
`schemaToFields` from `./react` via `labelFor: (path) => getStudioLabel(type, path, locale)`.

Generic blocks on `./blocks` (schema-only, React-free): `page-header`, `prose`, `cta-band`,
and `slot` (ADR-29). Exports include zod prop schemas, `defineBlock` metadata,
`genericComponentRegistry`, pure `renderTree(tree, { registry, slots })`, and slot map
guards (`FORBIDDEN_SLOT_KEYS`, `assertSafeSlotsMap`). Slot render errors:
`DUPLICATE_SLOT`, `MISSING_REQUIRED_SLOT`, and `INVALID_SLOTS_MAP`. React
`renderTree` accepts optional `slots` and renders `slot` nodes only (generic blocks
stay schema-only until the host renderer). Required slots need an own map key with a
non-null value.

`./blocks/server` is server runtime only (Node.js 22+ or matching Next.js Node runtimes). It
exports `renderProseMarkdown` for the `prose` block using pinned `unified`, `remark-parse`,
`remark-rehype`, `rehype-sanitize`, `rehype-stringify`, and `unist-util-visit`. Browser entries
do not import those packages. Prose markdown allows `h2` through `h4` only: `h1` and `h5` or
deeper headings render as plain text without heading tags.
`normalizeProseHref` keeps only `https:` URLs or root-relative paths whose path segments
are ASCII after decoding; percent-encoded non-ASCII segments such as `/li%C3%AAn` are
rejected, same as literal non-ASCII in `https` paths.

Deep export and gate detail: [docs/agent-rules.md](docs/agent-rules.md).

## Quick start

Requires Node.js 22 and pnpm 10.34.9 (`packageManager` in root `package.json`).

Root `package.json` version is `0.2.0` after Studio v2 phase S1e. No git tag, GitHub
Release, or registry publish ships from this repository change alone. The last published
tarball remains `0.1.0`. lil.p merged C3 (`77a1350`) still pins
`vendor/cms-core/parker2808-cms-core-0.1.0.tgz` with SHA-256 verified; that
consumer switch is not a production cutover.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm check:deps
pnpm check:migrations
pnpm test
pnpm build
```

Studio app (`apps/studio`, private, not packed in the root tarball):

```sh
pnpm studio:prisma:generate
pnpm studio:lint
pnpm studio:typecheck
pnpm studio:typecheck:traps
pnpm studio:test
pnpm studio:check-routes
pnpm studio:test:integration
pnpm studio:build
pnpm studio:vercel-build
pnpm studio:prisma:validate
pnpm check:migrations
```

Studio `pnpm studio:test` starts with `check-test-wiring`, which checks that the three root
studio scripts and the `studio-gate.yml` gate job steps list the expected `pnpm studio:*` lines
(the new `pnpm studio:check-routes` root script and the `Studio check-routes` gate step are pinned
by the root workflow test instead).

`pnpm studio:test` also runs check-routes (route scan under apps/studio/app/** plus studio-root server-action scan R6); run alone with
`pnpm studio:check-routes` (same as `pnpm --filter @parker2808/cms-studio check:routes`).
The studio gate runs `Studio check-routes` as an explicit step before Prisma validate; the real-tree test inside `pnpm studio:test` still runs the same check.

Generated Prisma client files live under `apps/studio/src/generated/` (gitignored). Run
`pnpm studio:prisma:generate` after a clean checkout before Studio typecheck, test or build.
TiDB integration tests run only when `STUDIO_TIDB_TEST_URL` points at a throwaway container.
Auth.js (next-auth v5) is confined to `apps/studio/src/server/auth`; the App Router route
`app/api/auth/[...nextauth]/route.ts` re-exports handlers from that module only. Studio API
routes under `app/api/studio/**`, except session/csrf, which is allowlisted in check-routes, use
`defineRoute` / `defineAction` in
`apps/studio/src/server/http/` (session, Origin, CSRF, `can()`, strict zod). CSRF bootstrap
and desync refresh: `GET` and `POST /api/studio/session/csrf`.

Pull requests and `main` run `release-gate.yml` (`standalone`) and `studio-gate.yml`
(`studio-gate-result` is the required Studio check once enabled on the branch rule). Details:
[docs/agent-rules.md](docs/agent-rules.md).

Optional theme import: [docs/neutral-default-theme.md](docs/neutral-default-theme.md).

## Start here

| If you need… | Read |
| --- | --- |
| Canonical rules, privacy, and PR checks | [AGENTS.md](AGENTS.md) |
| Claude Code entry and gate line | [CLAUDE.md](CLAUDE.md) |
| Long agent, CI, and package narrative | [docs/agent-rules.md](docs/agent-rules.md) |
| Docs index (plans, runbooks, specs, lessons) | [docs/README.md](docs/README.md) |
| Claude permission profile | [docs/claude-setup.md](docs/claude-setup.md) |
| Repo-local skills (gate, exports, stack) | `.agents/skills/*/SKILL.md` |
| Active work and ownership | [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) |

Studio v2 plans (proposal, not approved): [docs/plans/studio-v2/README.md](docs/plans/studio-v2/README.md).

Who plans, writes and reviews follows the role map Parker has chosen; the default is ai-memory's [ROLE_MAP.md](https://github.com/parker2808/ai-memory/blob/main/rules/ROLE_MAP.md), and a per-job map Parker approves overrides it under ROLE_MAP's per-job override rules ([CLAUDE.md](CLAUDE.md)).