# CMS core

Private pnpm workspace: the root package `@parker2808/cms-core` is the
standalone library (`src/`, `test/`, `scripts/`); `apps/api` and `apps/admin`
are pre-production B2/B3 applications on main. Workspace layout and boundaries
are in [STRUCTURE.md](STRUCTURE.md) and [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md).

## Packages and apps

| Path | Package | Role |
| --- | --- | --- |
| `.` | `@parker2808/cms-core` | Contracts, engine, tree, React server/client subpaths; packed release artifact |
| `apps/api` | `@parker2808/cms-api` | Pre-production Nest + Prisma Page API (disposable-DB CI) |
| `apps/admin` | `@parker2808/cms-admin` | Pre-production Next 16 admin (mock-backed unit CI; real-API integration gate) |

Public subpaths: `./contracts`, `./engine`, `./tree`, `./react`, `./react/server`,
and `./theme.css`. Deep export and gate detail: [docs/agent-rules.md](docs/agent-rules.md).

## Quick start

Requires Node.js 22 and pnpm 10.34.9 (`packageManager` in root `package.json`).

The B2 API lives in [`apps/api`](./apps/api) on main (pre-production; not
deployed). Its versioned `/api/public/pages/:key` DTO, isolated database guard,
shared EN/VI fixtures, and disposable-DB test boundary are in
[`apps/api/README.md`](./apps/api/README.md). The B3 admin in
[`apps/admin`](./apps/admin) keeps mock-backed unit and browser CI and passes
the real-API B2+B3 integration gate from #9 (`e945670`); see
[`apps/admin/README.md`](./apps/admin/README.md). Neither app authorizes
production deployment or cutover.
The Page migration runner under `tools/migrate/` exports only the three source
Page tables through a SELECT-only identity into a private checksummed bundle,
then imports and verifies against the isolated CMS schema. Its CI rehearsal
uses disposable MySQL databases. Import/verify reject legacy props the public
host cannot render and require `CMS_BLOCK_TYPES` to cover published legacy
types. The 5 Dec 2026 policy leaves target `createdById` null and keeps Cloudinary
and lil.p media URLs as external references. The runner age-encrypts bundle table
payloads on disk (identity file path only; manifest checksums stay over plaintext in
memory). Parker's Mac remains the sole approved migration runner per the plan and
runbook. Import maps non-null source `createdById` into
`importSourceCreatedById` with a null target FK, and the verifier allowlists lil.p
`/api/public/media/` and Cloudinary upload URLs without copying assets.
No real import or cutover is authorized.
The deploy-config CI also builds the Dockerfile against the pinned reviewed B2 API head and runs a disposable-MySQL migration, Page read test and health probe. This is pre-provisioning evidence only; the runbook lists the gated apply sequence.

Private release `0.1.0` ships as a GitHub Release tarball, not a public registry
package. lil.p merged C3 (`77a1350`) pins
`vendor/cms-core/parker2808-cms-core-0.1.0.tgz` with SHA-256 verified; that
consumer switch is not a production cutover or Page-read migration.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm check:deps
pnpm test
pnpm build
```

The B2+B3 integration gate exercises the production-built admin and API
over local HTTPS with disposable MySQL, synthetic EN/VI Page publish/read,
denied origins and noindex checks. It does not authorize production rollout.
See `.github/workflows/b2-b3-integration.yml` and [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md).
Release gate and package distribution detail: [docs/agent-rules.md](docs/agent-rules.md).

Admin checks (also required before handoff per [AGENTS.md](AGENTS.md)):

```sh
pnpm --filter @parker2808/cms-admin typecheck
pnpm --filter @parker2808/cms-admin test
```

Optional theme import: [docs/neutral-default-theme.md](docs/neutral-default-theme.md).

## Start here

| If you need… | Read |
| --- | --- |
| Canonical rules, privacy, and PR checks | [AGENTS.md](AGENTS.md) |
| Claude Code entry and gate line | [CLAUDE.md](CLAUDE.md) |
| Long agent, CI, and package narrative | [docs/agent-rules.md](docs/agent-rules.md) |
| Docs index (plans, runbooks, specs, lessons) | [docs/README.md](docs/README.md) |
| Claude permission profile | [docs/claude-setup.md](docs/claude-setup.md) |
| Repo-local skills (gate, migrate, exports, stack) | `.agents/skills/*/SKILL.md` |
| Active work and ownership | [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) |

Cursor via T3 writes code; Claude plans and reviews only ([CLAUDE.md](CLAUDE.md)).