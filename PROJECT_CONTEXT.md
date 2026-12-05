# Project context

## Full decision authority

When Parker assigns a task with “có toàn quyền quyết định” to a Grok Bot assistant or the Parker Telegram bot, it may assign T3 coding and review, choose next steps, coordinate bots and threads, merge, deploy, and re-test that task without asking again.
At task start, check required permissions and access; ask Parker once, immediately, for exactly what is missing.
Every existing gate and ban remains mandatory: green CI or the required local gate, review with no P0–P2 findings, privacy, PR #50 backups/rollback/startup logs, pinned T3 threads, interview-senior-fe PR #27, no paid runners, and same-PR README/help updates. The 19 Nov 2026 rule permits work, merges, deployments, and Parker-facing messages 24/7 under those safeguards. See [COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).

## 7. Active work and ownership

- `main` at `43211a611712aa1c44e32326bdf3122f68b34868` (#19) includes squash-merged PR #9
  (`e945670`, B2+B3 disposable-MySQL integration workflow, consumer contract tests, and built
  admin/API HTTPS gate) and merged PR #12 (Page content migration rehearsal). The front-door
  README, `docs/README.md`, four `.agents/skills/` kits, `AGENTS.md`, `CLAUDE.md`, and
  `docs/claude-setup.md` are on `main`. Process rule (Parker, 24 Nov 2026): hands-on fixes
  follow the standard process; Cursor via T3 writes code and Claude only plans and reviews.
- [AGENTS.md](AGENTS.md) still forbids unassigned agents from touching cms-core PRs #9 and #12
  unless Parker assigns that work explicitly. Merge, deploy, and P2 production and database steps
  still need Parker's explicit approval. A coordinator written go is additional and does not
  replace that approval. **P2 production has not started**. Parker recorded final P2 **policy**
  (5 Dec 2026, 20:18 ICT):
  (a) target `PageVersion.createdById` nullable and null on import with original author id in a
  protected audit record—no `User`/password/PII export; (b) Cloudinary and lil.p media URLs stay
  external references without copying; (c) raw export bundles **age**-encrypted, key only on
  Parker's Mac, 0700 directory outside Git, deleted 30 days after verified import; (d) **Parker's
  Mac** is the sole approved Prisma migration runner host. `feat/migrate-age-bundle` adds offline
  age armored encrypt/decrypt for Page migration bundle table payloads (identity file path only;
  manifest plaintext checksums in memory). `feat/migrate-provenance-verifier` adds target
  `PageVersion.importSourceCreatedById`, null-on-import `createdById`, and the Cloudinary/lil.p
  media URL allowlist in `tools/migrate` (synthetic fixtures only). Recording or merging policy
  does not unblock import, export, provisioning, or lil.p Page-write freeze.
- lil.p merged C3 (`77a1350`, 5 Dec 2026): removes in-repo `packages/cms-core`, pins
  `vendor/cms-core/parker2808-cms-core-0.1.0.tgz` (`v0.1.0`, SHA-256 checked). Consumer switch
  only — not a production cutover or Page-read migration.
- Host legacy block keys are pinned in `fixtures/public-host-registry-keys.json` and checked
  against B2/admin tree registries.
- B2 develops the private `apps/api` workspace with isolated Page tables and new admin
  sessions. `apps/admin` is the separate B3 workspace; the root remains the C2 release
  artifact with unchanged exports.
- B2 API implementation and B3 admin implementation are separate, stacked PRs. Neither may
  connect to the lil.p database or copy existing user credentials.
- Deployment configuration is staged but inactive: Render Free auto-deploy is off, Vercel
  admin uses the B3 guarded proxy, and production migration is blocked until a reviewed
  single-runner task and target-only identity proof.
- CMS API **sender** for signed publish invalidation (`revalidate_delivery` outbox plus
  in-process worker) is implemented on the stacked B2 webhook branch; lil.p **receiver**
  (B5, durable cross-instance delivery on Vercel) remains pending. Enabling
  `REVALIDATE_WEBHOOK_SECRET` and `CMS_REVALIDATE_URL` is not a production step in this PR.

## 9. Verification and handoff

- The setup branch runs the root release gate and the admin typecheck/unit tests locally.
  The admin browser shards, the optional `CMS_THEME_BROWSER` / `CMS_TREE_BROWSER` browser
  tests and the disposable-MySQL jobs are CI-only and are recorded as not run locally.
- Run the existing standalone release gate unchanged with a frozen workspace install; its
  packed export and exact file-list assertions must still pass.
- The B2 API PR adds disposable-database CI and source-independent auth. The browser
  route/DTO is in `apps/api/README.md`; four public fixtures cover EN/VI tree and legacy
  snapshots. Host rendering and exact-head cross-repo integration remain review gates.
  The 5 Dec 2026 author and media policy is recorded; provenance audit column and verifier
  allowlist ship in the migration runner branch above (not production-approved). Signed revalidate **sender** tests (unit plus
  disposable MySQL) prove outbox enqueue and retry semantics; lil.p receiver acceptance
  (B5) is still out of scope here. No infrastructure provisioning, deployment or
  production migration is granted.
- The Page content migration PR stacks on B2. Its checksummed bundle, host content gate
  (including legacy props and runtime block allowlist) and target verifier are proven only
  with disposable databases; author/media **policy** is recorded (5 Dec 2026) but a real import
  remains gated on implementation PRs, exact-head review, and separate production approval.
- B3 admin is on main (merged #7, after skeleton #5). Mock-only security/unit + sharded browser
  coverage must not be represented as B2 integration. Host block definitions belong in
  `apps/admin`, and its proxy fails closed without explicit origins. Null draft trees remain
  read-only to preserve legacy blocks; bilingual SEO titles and tree revisions use separate
  CAS writes. B2 auth/CAS response contracts are checked by the exact-head integration gate
  before any approval to enable real Page writes or provision an admin site.
- The B2+B3 integration gate runs on current main and exercises only synthetic data in a
  disposable CI database. Its Playwright route checks are separate from B3's mock gate. The
  lil.p versioned public reader contract and nested Markdown media references are explicit
  gates. The 5 Dec 2026 author/media policy is recorded in this change and is not a merged
  B0 milestone; production rollout remains blocked. The built admin is reached through
  ephemeral HTTPS in CI so its production origin policy remains strict while exercising the
  real login and proxy.
- B3's draft editor now accepts only B2's hero/page-header/prose host subset; page-header and
  prose text have EN/VI fields, while hero props stay read-only. Core's starter blocks require
  an explicit B3 allowlist check before writes.
- Render's Blueprint schema CI check is only structural validation; it is not evidence that
  the B2 image builds, the B3 app is secure or Free is available.
- The manual migration script guards one approved host with an atomic lock and checks CMS
  target identity; operators must exclude runners on other hosts.
- The deploy-config CI pins B2 source and tests the image against disposable MySQL; its
  health route is `/api/cms/health`. Service creation still needs the separate operator go,
  Free quota check and target-only identity proof.