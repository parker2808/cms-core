---
name: cms-local-gate
description: >-
  Run the cms-core local gate before PR or handoff: frozen pnpm install,
  typecheck, lint, check:deps, test, build. Report optional Gitleaks as NOT RUN
  when full history is unavailable locally.
---

# CMS local gate

Authority: [AGENTS.md](../../../AGENTS.md), [CLAUDE.md](../../../CLAUDE.md).
Use Node.js 22 and pnpm 10.34.9.

## Root package (mirrors `.github/workflows/release-gate.yml`)

Run from the repository root in a T3 worktree:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm check:deps
pnpm test
pnpm build
```

`pnpm test` runs `pnpm build` first, then `node --test` over `test/*.test.mjs` and
`scripts/*.test.mjs` (including `scripts/packed-exports.test.mjs`).

## CI jobs often NOT RUN locally

Report each with the exact reason; never use a production or lil.p database.

| Workflow | Job | Why NOT RUN locally |
| --- | --- | --- |
| `release-gate.yml` | Gitleaks retained-history scan | Needs Go + full `fetch-depth: 0` history (optional locally) |

Tree/theme browser matrices (`CMS_TREE_BROWSER=1`, `CMS_THEME_BROWSER=1`) are
separate locks; run only when the task changes renderer/theme behavior.

## Handoff hygiene

Run `git diff --check`. Scan the diff for secrets and personal information.
Paste exact commands and outcomes in the PR body. Load `secrets-hygiene` when
staging touches credentials paths or env names.