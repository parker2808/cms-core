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

## Skills

- **Repo-local skills:** `.agents/skills/<name>/SKILL.md` (Agent Skills standard). `.claude/skills` is a **relative symlink** to `../.agents/skills` for Claude Code only; do not treat it as a second canonical tree.
- **Core skills (user-level):** `~/.agents/skills` (installed from private ai-memory via `scripts/install-skills.sh` when Parker approves). `~/.claude/skills` and `~/.cursor/skills` should point at the same tree (symlink or copy per [agent-neutral-skills runbook](https://github.com/parker2808/ai-memory/blob/main/docs/runbooks/agent-neutral-skills.md)).
- **How to load:** When your agent has a skill loader, use it when a skill description matches the task. Otherwise open the `SKILL.md` path directly.
- **Authority:** Skills never override `AGENTS.md`, [COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute), or repo gates; skills are not authority or proof of live state.
- **CLAUDE.md:** Points to `AGENTS.md` only; keep Claude-specific permissions there, not duplicate Skills wording.

| Skill | When |
| --- | --- |
| `cms-local-gate` | Before PR or handoff: frozen install, typecheck, lint, deps, test, build, admin unit checks |
| `cms-migrate-once` | Explaining the one-off Prisma migration runner (operators only; agents never run it) |
| `cms-packed-exports` | Changing `package.json` exports, tsup config, or packed tarball assertions |
| `cms-stack-conventions` | Work in `apps/admin`, `apps/api`, or `src/`; which shared core skill names to load |

Shared core skills (by name only, from the rules repo): `local-gate-first`,
`secrets-hygiene`, `db-migration-safety`, `react-next-conventions`,
`nextjs-best-practices`, `nestjs-best-practices`, `prisma-best-practices`,
`web-api-security-review`, `ui-before-after-evidence`.
