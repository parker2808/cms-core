# CMS core

Private pnpm workspace: the root package `@parker2808/cms-core` is the
standalone library (`src/`, `test/`, `scripts/`); `apps/api` and `apps/admin`
are isolated B2/B3 application placeholders. Workspace layout and boundaries
are in [STRUCTURE.md](STRUCTURE.md) and [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md).

## Packages and apps

| Path | Package | Role |
| --- | --- | --- |
| `.` | `@parker2808/cms-core` | Contracts, engine, tree, React server/client subpaths; packed release artifact |
| `apps/api` | `@parker2808/cms-api` | Draft Nest + Prisma Page API (disposable-DB CI) |
| `apps/admin` | `@parker2808/cms-admin` | Draft Next 16 admin (mock-backed tests; browser CI) |

Public subpaths: `./contracts`, `./engine`, `./tree`, `./react`, `./react/server`,
and `./theme.css`. Deep export and gate detail: [docs/agent-rules.md](docs/agent-rules.md).

## Quick start

Requires Node.js 22 and pnpm 10.34.9 (`packageManager` in root `package.json`).

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm check:deps
pnpm test
pnpm build
```

The draft B2+B3 integration gate exercises the production-built admin and API
over local HTTPS with disposable MySQL, synthetic EN/VI Page publish/read,
denied origins and noindex checks. It does not authorize production rollout.
See `.github/workflows/b2-b3-integration.yml` and [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md).

This is the private, standalone `0.1.0` package. Pull requests and `main` run
`.github/workflows/release-gate.yml` with a frozen install, typecheck, lint,
dependency-boundary gate, package tests, exact 26-file tarball allowlist,
installed ESM/CJS subpath and rejected-root checks, and a redacted retained-history
Gitleaks scan. A private GitHub Release tarball is the distribution artifact;
the package is not published to a public registry. The host applications are not
switched to this artifact by this release.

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