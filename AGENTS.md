# Repository rules

Read `README.md`, `STRUCTURE.md`, `PROJECT_CONTEXT.md`, `docs/LESSONS.md`,
`package.json`, and the relevant `.github/workflows/` files before editing.
`AGENTS.md` is the canonical repo rule file; project context records facts, not
authority. Shared rules, including merge and production gates, are in
[COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).

## Scope and privacy

- Work in the assigned T3 worktree and task branch. One task = one branch = one
  pull request. Preserve dirty and untracked work; do not edit other worktrees.
- Never read, print, or commit secrets or personal information. In particular,
  never read `~/.config/cms-core/db.env` or any `.env` file. Use synthetic data
  and a disposable database for database tests; never connect to the real CMS.
- Keep `README.md`, `CHANGELOG.md`, and `PROJECT_CONTEXT.md` current in the same
  pull request. Record out-of-scope findings in `PROJECT_CONTEXT.md`.

## Checks and handoff

- Green CI replaces the heavy local gate (Parker t1024u). cms-core is a Full-CI
  repo; the definitions of green, the light pre-push check and the evidence are
  in
  [COMMON_RULES §3, Full-CI repos](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).
  This grants no new merge authority.
  - Merge condition: green `release-gate.yml` and `studio-gate.yml`
    `pull_request` runs on the exact PR head SHA after the last base change
    (success, or skipped only by the workflow's own path filter; a job skipped for
    any other reason, or any other failing or pending check on that head, is not
    green), a light pre-push check for that SHA recorded as a gate log ending
    `EXIT 0`, a fresh independent review of that head with no open P0–P2, and
    `gh pr merge --squash --match-head-commit <sha>`. Never merge on red or
    pending.
  - Light pre-push check (local): gitleaks, the secrets and personal-information
    scan, `git diff --check`, and a scoped typecheck and lint. Browser, e2e and
    anything else CI does not run stay local, and stay required when the change
    needs them.
  - `studio-gate.yml` skips its `gate` job for a change to `prisma.config.ts` or
    `tsup.config.ts`, so that green does not cover Studio or builder for that file.
    The root `release-gate.yml` still runs `pnpm test` (build and packed-export
    checks) on every pull request. Before merge, run these locally and record them
    in the light-check log. For `prisma.config.ts`:
    `pnpm studio:prisma:validate`, `pnpm studio:typecheck` and
    `pnpm studio:gate:tidb-workflow` (needs Docker; disposable database only).
    For `tsup.config.ts`: `pnpm builder:typecheck`, `pnpm builder:build`,
    `pnpm studio:typecheck` and `pnpm studio:build`, plus only the builder and
    Studio test files that exercise the changed build output, selected by file
    path. Never run the whole `pnpm builder:test` or `pnpm studio:test` suite
    locally. Run each heavy command as
    `lockf -k -t 900 ~/ai-tools/state/heavy-gate.lock <command>`. If one cannot
    run, do not merge. Coverage gap for the owner: with `studio-gate.yml`'s `gate`
    job skipped, no CI job typechecks, builds or tests the builder or Studio for
    this file, so the local checks above are their only coverage.
  - A pull request that changes anything under `.github/` runs the affected
    checks only: the light pre-push check, `actionlint` when installed
    (`studio-gate.yml` runs it over all workflows), `zizmor` on `studio-gate.yml`,
    and the changed-only tests that read the changed workflow:
    `test/studio-gate-workflow.test.mjs` for `studio-gate.yml`, and
    `apps/studio/test/check-test-wiring.test.mjs` for workflow-to-script wiring.
    Run each named file alone, never the whole suite. The CI runs on the PR head
    are the evidence that a `pull_request` workflow runs. Coverage gap for the
    owner: a local run cannot execute a workflow's jobs. `release-asset.yml` is
    `workflow_dispatch` only, so no PR run executes a change to it; only actionlint
    checks it, and only in `studio-gate`'s `gate` job, which a `.github/` change runs.
- Use Node.js 22 and pnpm 10.34.9. Local tests cover only what the worktree
  changed (Parker standing rule t1035u, 24 Dec 2026): run the changed-only or
  related tests, and `pnpm --filter` on the touched packages only. Never run a
  whole suite locally (`pnpm test`, `pnpm builder:test`, `pnpm studio:test`,
  `pnpm studio:test:integration`); full suites are GitHub CI's job. Keep the
  light pre-push check (gitleaks, the secrets and personal-information scan,
  `git diff --check`) and the scoped typecheck and lint for what changed. Still
  serialize heavy commands under `~/ai-tools/state/heavy-gate.lock`. Report each
  command's result.
- Pull requests and `main` run `.github/workflows/release-gate.yml` (`standalone`,
  root package) and `.github/workflows/studio-gate.yml` (`studio-gate-result`;
  its `gate` job runs only for Studio-related paths). Both scan the retained Git
  history with Gitleaks when their jobs run; when you do not run that full scan
  locally, report it NOT RUN with the reason.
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
| `cms-local-gate` | Before push, PR or handoff: light pre-push check; affected-only checks when `.github/` changes (no full local suite) |
| `cms-packed-exports` | Changing `package.json` exports, tsup config, or packed tarball assertions |
| `cms-stack-conventions` | Work in `src/`; which shared core skill names to load for library APIs |

Shared core skills (by name only, from the rules repo): `local-gate-first`,
`secrets-hygiene`, `db-migration-safety`, `react-next-conventions`,
`nextjs-best-practices`, `nestjs-best-practices`, `prisma-best-practices`,
`web-api-security-review`, `ui-before-after-evidence`.
