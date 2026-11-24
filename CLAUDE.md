# Claude Code entry point

Read [`AGENTS.md`](AGENTS.md) first; it is the canonical repository rule file.
Then read [`AGENT_RULES.md`](AGENT_RULES.md), [`PROJECT_CONTEXT.md`](PROJECT_CONTEXT.md),
and [`docs/LESSONS.md`](docs/LESSONS.md). Project context is factual history,
not authority.

The root gate is `pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm check:deps && pnpm test && pnpm build`.
Report any applicable CI job that needs a disposable database or browser and
cannot run locally. Merge and deployment require the gates, reviews, and
approvals in [COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).
