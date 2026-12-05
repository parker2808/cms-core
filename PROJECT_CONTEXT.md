# Project context

## Full decision authority

When Parker assigns a task with “có toàn quyền quyết định” to a Grok Bot assistant or the Parker Telegram bot, it may assign T3 coding and review, choose next steps, coordinate bots and threads, merge, deploy, and re-test that task without asking again.
At task start, check required permissions and access; ask Parker once, immediately, for exactly what is missing.
Every existing gate and ban remains mandatory: green CI or the required local gate, review with no P0–P2 findings, privacy, PR #50 backups/rollback/startup logs, pinned T3 threads, interview-senior-fe PR #27, no paid runners, and same-PR README/help updates. The 19 Nov 2026 rule permits work, merges, deployments, and Parker-facing messages 24/7 under those safeguards. See [COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).

## 7. Active work and ownership

- `AGENTS.md` still forbids touching open PRs #9 and #12 unless Parker assigns that
  work explicitly. Parker assigned PR #12 Page content migration work on 26 Nov 2026
  and 5 Dec 2026 (main sync, registry drift guard, and `CMS_BLOCK_TYPES` trimming).
- Branch `feat/cms-page-content-migration` (PR #12) stacks on B2 after merging current
  `main` (agent rules, `.agents/skills/`, `docs/claude-setup.md`, README front door,
  and v0.1.0 release notes). Host legacy block keys are pinned in
  `fixtures/public-host-registry-keys.json` and checked against B2/admin tree registries.
- Branch `docs/agent-presentation-skills` (T3 worktree `skills-rollout`) reshapes
  README/CLAUDE presentation, adds `docs/README.md` and four `.agents/skills/` kits.
  Open PRs #9 and #12 stay out of scope unless Parker assigns. Docs only until reviewed.
- The 25 Nov 2026 Claude Code setup (branch `chore/claude-code-setup-25nov`,
  superseding the 24 Nov attempt) adds `AGENTS.md` as the canonical rules,
  `AGENT_RULES.md` as a pointer, `CLAUDE.md` as an entry point, and guarded
  `.claude/settings.json`. It changes no runtime behavior. Open PRs #9 and #12
  remain separate work. Process rule (Parker, 24 Nov 2026): hands-on fixes follow
  the standard process; Cursor via T3 writes code and Claude only plans and
  reviews. This setup batch is a one-time exception written by Claude.
- B2 develops the private `apps/api` workspace with isolated Page tables and
  new admin sessions. `apps/admin` is the separate B3 workspace; the root
  remains the C2 release artifact with unchanged exports.
- B2 API implementation and B3 admin implementation are separate, stacked PRs.
  Neither may connect to the lil.p database or copy existing user credentials.
- Deployment configuration is staged but inactive: Render Free auto-deploy is
  off, Vercel admin uses the B3 guarded proxy, and production migration is
  blocked until a reviewed single-runner task and target-only identity proof.

## 9. Verification and handoff

- The setup branch runs the root release gate and the admin typecheck/unit tests
  locally. The admin browser shards, the optional `CMS_THEME_BROWSER` /
  `CMS_TREE_BROWSER` browser tests and the disposable-MySQL jobs are CI-only and
  are recorded as not run locally.
- Run the existing standalone release gate unchanged with a frozen workspace
  install; its packed export and exact file-list assertions must still pass.
- The B2 API PR adds disposable-database CI and source-independent auth.
  The browser route/DTO is in `apps/api/README.md`; four public fixtures cover
  EN/VI tree and legacy snapshots. Host rendering and exact-head cross-repo
  integration, author provenance and media retention remain review gates.
  No infrastructure provisioning, deployment or production migration is granted.
- The Page content migration PR stacks on B2. Its checksummed bundle, host
  content gate (including legacy props and runtime block allowlist) and target
  verifier are proven only with disposable databases;
  a real import remains gated on author/media policy and separate approval.
- B3 admin targets main after the skeleton #5 merge. Mock-only security/unit + sharded browser
  coverage must not be represented as B2 integration. Host block definitions
  belong in `apps/admin`, and its proxy fails closed without explicit origins.
  Null draft trees remain read-only to preserve legacy blocks; bilingual SEO
  titles and tree revisions use separate CAS writes. B2 auth/CAS response
  contracts need an exact-head integration review before
  enabling real Page writes or provisioning an admin site.
- B3's draft editor now accepts only B2's hero/page-header/prose host subset;
  page-header and prose text have EN/VI fields, while hero props stay read-only.
  Core's starter blocks require an explicit B3 allowlist check before writes.
- Render's Blueprint schema CI check is only structural validation; it is not
  evidence that the B2 image builds, the B3 app is secure or Free is available.
- The manual migration script guards one approved host with an atomic lock and
  checks CMS target identity; operators must exclude runners on other hosts.
- The deploy-config CI pins B2 source and tests the image against disposable
  MySQL; its health route is `/api/cms/health`. Service creation still needs
  the separate operator go, Free quota check and target-only identity proof.
