---
name: cms-local-gate
description: >-
  Run the cms-core local gate before PR or handoff: frozen pnpm install,
  typecheck, lint, check:deps, test, build, and admin typecheck/test. Report
  CI jobs that need disposable MySQL or Playwright as NOT RUN with reason.
---

# CMS local gate

Authority: [AGENTS.md](../../../AGENTS.md), [CLAUDE.md](../../../CLAUDE.md).
Use Node.js 22 and pnpm 10.34.9.

## Root package (mirrors `.github/workflows/release-gate.yml` standalone job)

Run from the repository root in a T3 worktree:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm check:deps
pnpm test
pnpm build
```

`pnpm test` runs `pnpm build` first, then `node --test` over root tests (including
`scripts/packed-exports.test.mjs` and `tools/migrate/*.test.mjs` without live DB).

## Admin unit gate (required locally; browser shards are CI-only)

```sh
pnpm --filter @parker2808/cms-admin typecheck
pnpm --filter @parker2808/cms-admin test
```

## Optional admin build

```sh
pnpm --filter @parker2808/cms-core build
pnpm --filter @parker2808/cms-admin build
```

## CI jobs often NOT RUN locally

Report each with the exact reason; never use a production or lil.p database.

| Workflow | Job | Why NOT RUN locally |
| --- | --- | --- |
| `release-gate.yml` | `migration-rehearsal` | Disposable MySQL service (`CMS_MIGRATION_REHEARSAL=1` rehearsal) |
| `release-gate.yml` | Gitleaks retained-history scan | Needs Go + full `fetch-depth: 0` history (optional locally) |
| `admin-gate.yml` | Playwright shards 1–2 | `pnpm --filter @parker2808/cms-admin test:e2e` + Chromium install |
| `deploy-config.yml` | Docker / disposable MySQL smoke | Docker + ephemeral MySQL against pinned B2 head |
| `api-disposable.yml` | API integration | Ephemeral MySQL when `apps/api/**` changes |

Tree/theme browser matrices (`CMS_TREE_BROWSER=1`, `CMS_THEME_BROWSER=1`) are
separate locks; run only when the task changes renderer/theme behavior.

## Handoff hygiene

Run `git diff --check`. Scan the diff for secrets and personal information.
Paste exact commands and outcomes in the PR body. Load `secrets-hygiene` when
staging touches credentials paths or env names.