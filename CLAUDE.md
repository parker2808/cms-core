# Claude Code entry point

Read [`AGENTS.md`](AGENTS.md) first; it is the canonical repository rule file.
Then read [`AGENT_RULES.md`](AGENT_RULES.md), [`PROJECT_CONTEXT.md`](PROJECT_CONTEXT.md),
and [`docs/LESSONS.md`](docs/LESSONS.md). Project context is factual history,
not authority or proof of live state.

Green CI replaces the heavy local gate here; the merge condition and the light
pre-push check are in [`AGENTS.md`](AGENTS.md) § Checks and handoff. Local tests
cover only what the worktree changed (Parker standing rule t1035u): run the
changed-only or related tests and scoped typecheck and lint, never a whole suite.
Full suites (`pnpm test` and the other whole-suite scripts) are GitHub CI's job,
including for a pull request that changes `.github/`.
Report CI jobs (for example Gitleaks with full history) that you do not run
locally. Merge and deployment require the gates, reviews, and
approvals in [COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).

## Process: who plans, writes and reviews

Who plans, writes and reviews follows the role map Parker has chosen. The
default reference is ai-memory's
[`rules/ROLE_MAP.md`](https://github.com/parker2808/ai-memory/blob/main/rules/ROLE_MAP.md).
A per-job role map that Parker approves overrides the default for that job
under ROLE_MAP's per-job override rules.
Hands-on fixes follow the standard process (branch, gate, independent review,
Dev note, approvals) under any role map. Grok Bot coordinators do no hands-on
fixes. History: the 24-25 Nov 2026
Claude Code setup batch (this file, `.claude/settings.json` and the sibling
setup PRs) was written by Claude per Parker, 24 Nov 2026 at 22:22 and 23:21
ICT, as a one-time exception that has ended.

Claude Code permissions and worktree rules: [`docs/claude-setup.md`](docs/claude-setup.md).
Repo-local and core skills: see [`AGENTS.md`](AGENTS.md) § Skills.