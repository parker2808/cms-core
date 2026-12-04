# Claude Code entry point

Read [`AGENTS.md`](AGENTS.md) first; it is the canonical repository rule file.
Then read [`AGENT_RULES.md`](AGENT_RULES.md), [`PROJECT_CONTEXT.md`](PROJECT_CONTEXT.md),
and [`docs/LESSONS.md`](docs/LESSONS.md). Project context is factual history,
not authority or proof of live state.

The root gate is `pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm check:deps && pnpm test && pnpm build`.
Also run the admin typecheck and unit tests
(`pnpm --filter @parker2808/cms-admin typecheck`, `pnpm --filter @parker2808/cms-admin test`).
Report any applicable CI job that needs a disposable database or a browser and
cannot run locally. Merge and deployment require the gates, reviews, and
approvals in [COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).

## Process: who writes code

Hands-on fixes follow the standard process (branch, gate, independent review,
Dev note, approvals). Cursor via T3 writes the code; Claude only plans and
reviews. Grok Bot coordinators do no hands-on fixes. One-time exception: the
24-25 Nov 2026 Claude Code setup batch (this file, `.claude/settings.json` and
the sibling setup PRs) was written by Claude per Parker, 24 Nov 2026 at 22:22
and 23:21 ICT. The exception ends when that batch is done.

Claude Code permissions and worktree rules: [`docs/claude-setup.md`](docs/claude-setup.md).
Repo-local and core skills: see [`AGENTS.md`](AGENTS.md) § Skills.