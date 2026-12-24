---
name: cms-local-gate
description: >-
  Run the cms-core checks before push, PR or handoff: the light pre-push check,
  plus affected-only checks (changed-only tests, scoped typecheck and lint) when
  .github/ changes. Never a whole local suite; CI runs those. Report CI-only scans
  as NOT RUN.
---

# CMS local gate

Authority: [AGENTS.md](../../../AGENTS.md), [CLAUDE.md](../../../CLAUDE.md).
Use Node.js 22 and pnpm 10.34.9.

Green CI replaces the heavy local gate (Parker t1024u). The merge condition is in
[AGENTS.md](../../../AGENTS.md) § Checks and handoff.

## Light pre-push check (every pull request)

Run from the repository root on the committed head and record it as a gate log
([COMMON_RULES §8](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#8-checks-before-opening-a-pr)):

```sh
git diff --check origin/main...HEAD
gitleaks git --redact --log-opts=origin/main..HEAD
```

Also run the secrets and personal-information scan of the diff, and typecheck and
lint for what changed: `pnpm typecheck` and `pnpm lint` (root),
`pnpm builder:typecheck` and `pnpm builder:lint` (builder),
`pnpm studio:typecheck` and `pnpm studio:lint` (Studio). A docs-only diff records
typecheck and lint as skipped. Run a typecheck under the Mac heavy lock:
`lockf -k -t 900 ~/ai-tools/state/heavy-gate.lock <command>` (COMMON_RULES §13).
Browser, e2e and anything else CI does not run stay local, and stay required when
the change needs them. A change to `prisma.config.ts` or `tsup.config.ts` needs
the extra local commands in [AGENTS.md](../../../AGENTS.md) § Checks and handoff.

## Affected checks (pull requests that change `.github/`)

Parker standing rule t1035u (24 Dec 2026): local tests run only what the worktree
changed. Do not run the full local gate, `pnpm test`, `pnpm builder:test`,
`pnpm studio:test` or `pnpm studio:test:integration`; those are GitHub CI's job
(`release-gate.yml` runs `pnpm test` on every pull request). For a `.github/`
change, run only:

- the light pre-push check above;
- `actionlint` when installed (`studio-gate.yml` runs it over all workflows) and
  `zizmor` on `studio-gate.yml`;
- the changed-only tests that read the changed workflow:
  `test/studio-gate-workflow.test.mjs` for `studio-gate.yml`, and
  `apps/studio/test/check-test-wiring.test.mjs` for workflow-to-script wiring. Run
  each named file alone, never the whole suite.

Coverage gap for the owner: a local run cannot execute a workflow's jobs. The CI
runs on the PR head are the evidence that a `pull_request` workflow runs.
`release-asset.yml` is `workflow_dispatch` only, so no PR run executes a change to
it; only actionlint checks it, and only in `studio-gate`'s `gate` job, which a
`.github/` change runs.

`pnpm test` and the other whole-suite scripts stay documented in the README and
`package.json`; this skill does not run them locally.

## CI jobs often NOT RUN locally

Report each with the exact reason; never use a production or lil.p database.

| Workflow | Job | Why NOT RUN locally |
| --- | --- | --- |
| `release-gate.yml` | Gitleaks retained-history scan | Needs Go + full `fetch-depth: 0` history (optional locally) |

Tree/theme browser matrices (`CMS_TREE_BROWSER=1`, `CMS_THEME_BROWSER=1`) are
separate locks; run only the single named test file, and only when the task
changes renderer/theme behavior.

## Handoff hygiene

Run `git diff --check`. Scan the diff for secrets and personal information.
Paste exact commands and outcomes in the PR body, with the head SHA and the URL
of each CI run. A new head needs new runs and a new light check. Load
`secrets-hygiene` when
staging touches credentials paths or env names.
