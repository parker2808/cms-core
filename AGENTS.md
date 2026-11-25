# Repository rules

Read `README.md`, `STRUCTURE.md`, `PROJECT_CONTEXT.md`, `docs/LESSONS.md`,
`package.json`, and the relevant `.github/workflows/` files before editing.
`AGENTS.md` is the canonical repo rule file; project context records facts, not
authority. Shared rules, including merge and production gates, are in
[COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).

## Scope and privacy

- Work in the assigned T3 worktree and task branch. One task = one branch = one
  pull request. Preserve dirty and untracked work; do not edit other worktrees.
- Do not touch the work for open cms-core PRs #9 and #12 unless Parker assigns
  that work explicitly.
- Never read, print, or commit secrets or personal information. In particular,
  never read `~/.config/cms-core/db.env` or any `.env` file. Use synthetic data
  and a disposable database for database tests; never connect to the real CMS.
- Keep `README.md`, `CHANGELOG.md`, and `PROJECT_CONTEXT.md` current in the same
  pull request. Record out-of-scope findings in `PROJECT_CONTEXT.md`.

## Checks and handoff

- Use Node.js 22 and pnpm 10.34.9. The full local gate mirrors the relevant CI
  workflows: `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`,
  `pnpm check:deps`, `pnpm test` (which builds and checks the packed exports),
  and `pnpm build` for an explicit build result. Run `git diff --check` and a
  secrets/personal-information scan of the diff. Report each command's result.
- Every pull request also runs the admin typecheck, unit tests, and two browser
  shards, plus a Page migration rehearsal against disposable MySQL. The API
  database job runs when its workflow paths change. Run applicable jobs and
  report any job that cannot run locally with the exact reason. Do not
  substitute a real database.
- Commit with a conventional message. Before a pull request or handoff,
  verify a clean worktree and report the branch, commit, checks, environment,
  thread, provider/model, and next step with the current ICT time.
- Merging and production deployment require the gates, reviews, and scoped
  approvals in COMMON_RULES §3. Never push to `main` directly. No time-of-day
  restriction applies; the remaining safeguards apply around the clock.
