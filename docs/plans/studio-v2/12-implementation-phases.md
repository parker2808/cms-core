# Studio v2: phased implementation plan

Status: PROPOSAL, not approved. Written after the plan review of PR #26 passed (round 3). It turns Parts 1 to 10 into build phases S0 to S11. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Nothing here is dispatched. Each phase is its own PR, starts only when the owner asks, and follows the normal process: a brief with `## Skills`, a writer that never reviews itself, an independent review of the exact head, the local gate, green required checks, and the owner's approval to merge. Every step that touches Vercel, the real database or a deploy needs a separate owner approval each time. Agents never connect to a real database and never read secrets.

## 1. Rules for every phase

| Rule | Detail |
|---|---|
| One PR per phase | Split a phase into smaller PRs when it has more than one independent deliverable. Each PR keeps the phase id in its title, for example `feat(studio): S3 projects and channels` |
| Requirement ids | Every PR body lists the requirement, threat and edge-case ids it implements (for example P3-R11, P3-T1, P3-E5) and the test that proves each |
| Plan drift | A change to a decided item or a default needs an owner decision first. The PR updates the owning part file and file 11 in the same PR |
| Free tiers only | Vercel Hobby, TiDB free, GitHub free. A phase that finds a free-tier limit it cannot meet stops and asks the owner |
| Dependency direction | No phase adds an import, runtime read or DB query from cms-core into lil.p (P1-R1, P1-N5). `check:deps` proves it from S2 on |
| No dashes, English | Repo text is English. UI copy is bilingual where the plans say so |
| Docs parity | Each PR updates `README.md`, `CHANGELOG.md` and `PROJECT_CONTEXT.md` when behavior, structure or rules change |
| Evidence | Gate log in the PR body: first line the exact head SHA, each step with `rc=0`, last line `EXIT 0`. UI PRs add before and after screenshots at 1280 and 430 px. Local Playwright on the Mac uses Chrome with `--use-mock-keychain` and `--password-store=basic`. Agents do not run Playwright; the CI `e2e` job is its run (Part 10, item 4) |

## 2. Gates

| Gate | Where | Required from |
|---|---|---|
| Root package gate: frozen install, typecheck, lint, `check:deps`, test, build, `git diff --check` | local and `release-gate.yml` job `standalone` | today |
| Studio gate (Part 10 "CI verification and required checks"): `changes`, `gate`, `studio-gate-result` | local and `studio-gate.yml` | S2 |
| Required checks on `main`: `standalone`, `studio-gate-result` | branch rule | S2, while the repo is public |
| Migration classifier `scripts/check-migrations.mjs` | local, CI, Vercel Production build | S2 |
| `check-routes`, route contract tests | local, CI | S2 |
| Workflow lint: `actionlint`, `zizmor` | when `.github/workflows/**` changes | S2 |

If the repo is private again on GitHub Free, required checks are not enforced. The local gate and the in-build classifier still apply (ADR-40).

## 3. Phase map

| Phase | Name | Depends on | Parts | Owner approvals needed |
|---|---|---|---|---|
| S0 | Scope docs | this plan set | 1 | merge |
| S1 | Package contracts v0.2.0 | S0 | 1, 4, 5, 7, 9 | merge; public contract change; release tag |
| B1, B2 | Builder package (core, then UI) | S1 for B2 | 1 | merge each |
| S2 | Studio shell, auth, CI, free-tier spikes | S0, S1 | 1, 2, 10 | merge; create Vercel project, GitHub OAuth App, TiDB cluster, env values; branch rule |
| S3 | Projects and channels | S2 | 3 | merge; first expand migration on Production |
| S4 | Tokens screen, `Draft` table | S3 | 4 | merge; `Draft` expand migration on Production |
| S5 | Review, publish, rollback, preview (`Draft` moved to S4) | S4 | 8 | merge; the publish-tables expand migration (no Channel FK, as built) |
| S6 | Delivery API, read tokens, webhook, Outbox | S5 | 9 | merge; `WEBHOOK_KEY_*` values |
| S7 | Components screen | S6 | 5 | merge |
| S8 | Pages screen, builder B5 | S7, B2 | 7, 1 | merge |
| S9 | Operations, export, cron, full headers | S8 | 10 | merge; `CRON_SECRET`; cron schedule |
| S10 | lil.p reads Studio (lil.p repo) | S9, B3 | 1, 9 | lil.p merge; production read token; deploy |
| B3, B4 | lil.p switches builder, removes old one (lil.p repo) | B2 | 1 | lil.p merge each |
| S11 | Fragments (phase 2, question A) | S8 | 6 | merge |

## 4. Phases

### S0: Scope docs

- Scope: apply the Part 1 section 11 text. Docs only.
- Deliverables: `PROJECT_CONTEXT.md` scope, verification and Vercel lines; `docs/LESSONS.md` new entry and the note on the 5 Dec entry; `STRUCTURE.md`; `docs/agent-rules.md`; `README.md`; `CHANGELOG.md`. Dates filled at PR time.
- Acceptance: diff touches only those files; the text matches Part 1 section 11; no contradiction with ADR-09, W or Part 10; dash and privacy greps clean; root gate green.
- CI gates: `standalone`.
- Writer must load: `pr-writer`, `docs-sync-for-pr`, `local-gate-first`, `secrets-hygiene`, `unslop`.
- Reviewer must load: `review-rubric`, `secrets-hygiene`.
- Risks: scope text approved in words the owner did not intend. Mitigation: the owner reads the final text before merge.

### S1: Package contracts v0.2.0

- Scope: new root subpaths and package functions. No Studio app yet.
- Deliverables:
  - `./release`: `ReleaseEnvelope`, `readRelease` (zod and checksum), `TOKEN_SCHEMA` generated from `theme.css`, `CONTRAST_PAIRS`, `resolveTokens`, `renderTokenCss`, `contrastReport`, `ComponentConfigDoc`, `ComponentOverrideDoc`, `resolveNodeProps`, `createDeliveryClient`, `verifyWebhook` (Parts 4, 5, 9).
  - `./blocks`: schema-only generic blocks `page-header`, `prose`, `cta-band`, and `slot` (Part 7, ADR-29). Pure, React-free.
  - Server-only `prose` renderer in `./react/server` or `./blocks/server` with remark, rehype and rehype-sanitize (P5-R6, ADR-25).
  - `renderTree(tree, { registry, slots })`; `validateTreeForPublish` counts `providesH1` (P7-R7).
  - EN and VI labels for every field of the 10 Studio items (P5-R3).
  - `measure-cms-core` adds `./release` and `./blocks` with 8 KiB gzip caps (P1-N3); the server renderer gets its own cap from the first measurement.
- Acceptance: packed-export test lists the new subpaths and no `apps/` or `packages/`; `TOKEN_SCHEMA` equals `theme.css` names; `renderTokenCss` attack strings stay inside their declaration; Markdown XSS, `javascript:`, `//host` and `/\host` links rejected; `readRelease` rejects a bad checksum and a lower `seq`; `verifyWebhook` rejects drift over 300 s; existing exports unchanged (additive only); gzip caps met.
- CI gates: `standalone`.
- Writer must load: `typescript-best-practices`, `component-api-design`, `design-system-tokens`, `api-design-rest`, `test-coverage-review`.
- Reviewer must load: `review-rubric`, `vue-react-code-review`, `test-coverage-review`, `api-design-rest`, `web-api-security-review`, `fe-bundle-optimization`.
- Risks: public contract churn (P1-K14); Markdown bundle size (P5-K3). Mitigation: owner approves each subpath; measure before fixing caps.
- Owner: approves the contract and the `v0.2.0` release tarball.

### B1 and B2: Builder package

- Scope: Part 1 section 9 milestones B1 (pure logic, ports, trial tarball) and B2 (UI behind the provider; i18n, UI kit and block meta as ports).
- Acceptance: moved logic keeps its tests; no import of `@portfolio/*`, `@/` or lil.p (`check:deps` extended to `packages/builder`); root gzip caps unchanged; the builder has its own measured cap (P1-N4); UI states covered by tests or stories.
- CI gates: `standalone`; `studio-gate-result` once S2 lands.
- Writer must load: `component-api-design`, `typescript-best-practices`, `test-coverage-review`, `fe-bundle-optimization`.
- Reviewer must load: `review-rubric`, `vue-react-code-review`, `component-api-design`, `test-coverage-review`.
- Risks: separating host coupling costs more than expected (P1-K4, P7-K2). Mitigation: B3 runs both builders behind a flag in lil.p.

### S2: Studio shell, auth, CI and free-tier spikes

- Scope: `apps/studio` skeleton, Part 2 in full, Part 10 baseline, and every "verify in S2" item.
- Deliverables:
  - Workspace: `pnpm-workspace.yaml` adds `apps/*` and `packages/*`; separate eslint and tsconfig; tarball-has-no-`apps/` test (P1-R11, P1-R12, P1-R14).
  - Auth: Auth.js behind `server/auth`, GitHub OAuth `read:user`, `Member` allowlist by numeric id, `STUDIO_OWNER_GITHUB_ID` and `STUDIO_OWNER_RESET` (P2-R12), DB sessions with hashed tokens, 7-day sliding and 30-day cap, CSRF token (ADR-14), `defineRoute`, `defineAction`, `can()` with the full matrix, `check-routes`, route contract tests, audit with `AuditIp` HMAC, `RateLimitBucket` after a failure threshold, sign-in and denied screens, Members screen (WF-2.1 to WF-2.3).
  - Ops baseline: structured log line, `/api/health`, env var names (Part 10 section 2), `OpsCounter` and `OpsError` tables.
  - CI: `studio-gate.yml` as specified in Part 10, `scripts/check-migrations.mjs` with fixtures, TiDB container jobs, Playwright on the production build (the `e2e` job; scope in Part 10, item 4). Deviation from Part 2's E2E row: a seeded session cookie instead of a test-only fake sign-in, 430 px only, no screenshots in CI. Owner decision pending (section 1, plan drift).
  - Vercel build: classifier, then `prisma migrate deploy` only when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main`.
- Free-tier spike checklist (record results in `PROJECT_CONTEXT.md` and the owning part):
  1. Vercel Hobby: function max duration, response body limit and streaming, runtime log retention, cron frequency, Firewall rate-limit rules, build time, invocation quota, non-commercial terms, repo ownership for deploys.
  2. TiDB free: storage and request-unit quotas, connection behavior from serverless, `tidb_txn_mode`, foreign key support, JSON column and transaction size limits, per-table `GRANT`, automatic backups.
  3. Prisma 7 on TiDB: driver adapter (HTTP serverless driver versus small TCP pool), interactive transactions, Auth.js adapter with hashed session tokens (P2-K2).
  4. Vercel IP header that is overwritten by the platform (P2-R54).
- Acceptance: every Part 2 test row in section 13 passes; contract test covers all 14 actions; `check-routes` fails on an unwrapped route; CSRF tests (missing, wrong, other session, desync refresh once); DB down means deny; Preview build passes without `DATABASE_URL`; classifier fixtures pass; `studio-gate-result` passes on a docs-only PR and fails when `gate` fails; spike results recorded.
- CI gates: `standalone`, `studio-gate-result` (made required by the owner on `main`).
- Writer must load: `nextjs-best-practices`, `react-next-conventions`, `prisma-best-practices`, `db-migration-safety`, `web-api-security-review`, `nest-auth-patterns`, `actions-workflow-lint`, `secrets-hygiene`.
- Reviewer must load: `review-rubric`, `web-api-security-review`, `db-migration-safety`, `actions-workflow-lint`, `test-coverage-review`, `secrets-hygiene`.
- Owner steps (agents never see values): create the Vercel project with Root Directory `apps/studio`; create the GitHub OAuth App; create the TiDB cluster; paste env values into Vercel Production; set the branch rule and required checks; detach or delete `lil-p-admin` if wanted.
- Risks: Auth.js v5 beta (P2-K1); a free-tier limit that breaks a design assumption. Mitigation: library behind `server/auth`; stop and ask on any failed spike.

### S3: Projects and channels

- Scope: Part 3.
- Deliverables: `Project` (with `imageHosts`), `Channel`, `ChannelMove` tables as one expand migration (P3-R26); key and channel-name validation with the reserved list; project and channel services; routes; the move route with `{ toReleaseId, reason, expectedRevision }` (`release.rollback` for rollback); WF-3.1 to WF-3.3.
- Acceptance: Part 3 section 10 tests; IDOR across projects returns 404; key never reused; compare-and-swap on every pointer change; P2-R63 scope resolution; first Production expand migration applied by the build.
- CI gates: `standalone`, `studio-gate-result`.
- Writer must load: `prisma-best-practices`, `db-migration-safety`, `api-design-rest`, `ui-wireframe-first`, `web-interface-review`.
- Reviewer must load: `review-rubric`, `test-coverage-review`, `db-migration-safety`, `web-api-security-review`, `ui-change-review-rubric`.
- Risks: wireframes not approved yet. Mitigation: the owner approves WF-3.1 to WF-3.3 by name before UI work starts (shared rules section 7.1).

### S4: Tokens screen

- Scope: Part 4 Studio side (package side is S1).
- Deliverables: `Draft` table as one expand migration (`prisma/migrations/20261224000000_s4_draft`, CREATE TABLE only; moved from S5 by owner decision D1, 24 Dec 2026); shared and project token drafts, import preview `POST /api/studio/tokens/:scope/import`, contrast per active project, WF-4.1 and WF-4.2.
- Acceptance: Part 4 section 10 tests; editor cannot write shared; import ignores unknown names, `url()` and `@import`; 64 KiB cap; screens pass axe at 430 px. Status: CI's `e2e` job scans the tokens screen (shared and project views, initial render) at 430 px. Focus, screen reader behaviour, interactions and the editor's states after an edit are not covered by CI.
- Writer must load: `design-system-tokens`, `web-interface-review`, `ui-worst-case-data`.
- Reviewer must load: `review-rubric`, `ui-change-review-rubric`, `web-quality-audit`, `design-system-tokens`.
- Risks: token set not semantic enough (P4-K1).

### S5: Draft, Review, publish, rollback, preview

- Scope: Part 8.
- Deliverables: `ItemBlob`, `Release` (with `idempotencyKey` and `bodyHash`), `ReleaseItem`, `ReleaseProjectChecksum` and `ReleaseHead` in one expand migration (`prisma/migrations/20261225000000_s5_release`, CREATE TABLE only; S5 P1 adds no SQL foreign key because `relationMode = prisma`, so there is no Channel to Release foreign key, as built; Parts 3, 8 and 10 record it); the publish transaction in Part 8 section 5; Review (owner only); history; channel rollback; restore to draft; preview iframe with the handshake (P8-R17); WF-8.1 to WF-8.3.
- Acceptance: all-or-nothing publish; one release from two concurrent publishes; idempotent retry and 422 on a changed body; P8-R24 two-project test; a navigated preview frame gets no draft data; publish of 200 items measured against the S2 duration limit (P8-K1).
- Writer must load: `prisma-best-practices`, `db-migration-safety`, `postgres-schema-design`, `web-api-security-review`.
- Reviewer must load: `review-rubric`, `web-api-security-review`, `db-migration-safety`, `test-coverage-review`.
- Risks: transaction size or duration on free tiers (P8-K1, P8-K2).
- Status (25 Dec 2026, D1 closing docs): built on `main` in PRs #194 to #214 (the publish tables, checks, release document, locks, publish service and route, review, history, revert, restore, the review, releases and preview screens, and the preview frame). **Not deployed.** Not done:
  1. The Production migrations `20261224000000_s4_draft` and `20261225000000_s5_release` have not run, because nothing is deployed. The Vercel Production build of `main` runs `prisma migrate deploy` itself (`apps/studio/scripts/vercel-build-plan.mjs`, P10-R4). The owner's step is to approve the S4 and S5 migrations before Production is linked to `main` (Part 10 section 3; owner setup runbook section 4).
  2. Nothing is deployed.
  3. The publish, revert, rollback and restore dialogs are not exercised in a browser; the CI `e2e` job opens the pages only. The preview frame at 768 and 1440 px has no browser check.
  4. The TiDB rows run only in CI: publish rows R1 to R5, R6a, R6b, R6d, R8, R9, R10 and the 0.1 rem row in `release-tidb-integration.test.ts`; revert row R11 in `release-revert-tidb-integration.test.ts`; restore rows R12 and R13 in `release-restore-tidb-integration.test.ts`; and rows R6c and R7 in `project-tidb-integration.test.ts`, on the TiDB container that `studio-gate` starts. They were not run in the workspace that wrote this status. No TiDB row runs a successful restore.
  5. V1 (publish timing, P8-K1) is BLOCKED, not run: a Preview build never runs migrations, and no step seeds 200 synthetic items, so both prerequisites are missing (`docs/runbooks/studio-s2h-run.md`, section 12). V2 and V3 are not measured.
  6. Not built: Download JSON (S9), the Operations-screen flag for P8-E10 (S9), the Outbox row and the delivery routes (S6), the component, page, fragment, SEO and h1 checks (S7, S8, S11), and the min-package warning on `/releases`.

  Part 8 section 5 lists where the code differs from the design above.

### S6: Delivery API, read tokens, webhook, Outbox

- Scope: Part 9.
- Deliverables: `DeliveryToken`, `ProjectWebhook`, `Outbox` tables; `GET /api/delivery/v1/{project}/{channel}` with ETag from `ReleaseProjectChecksum`; token create, revoke and rotate; webhook with SSRF controls, signing and overlap rotation; Outbox claim and retry without cron; WF-9.1 and WF-9.2.
- Acceptance: status matrix in Part 9 section 10 (200, 304, 401, 404 `NOT_FOUND`, 404 `NO_RELEASE`, 429, 500 `INTEGRITY`, 503 `UNAVAILABLE`); malformed tokens rejected with no DB access; no DB write on a normal read; SSRF tests with fake DNS; k6 smoke on a disposable DB only.
- Writer must load: `api-design-rest`, `web-api-security-review`, `secrets-hygiene`, `load-testing-k6`.
- Reviewer must load: `review-rubric`, `web-api-security-review`, `test-coverage-review`, `secrets-hygiene`.
- Owner steps: `WEBHOOK_KEY_<n>` and `WEBHOOK_KEY_CURRENT` values.
- Risks: DNS pinning on Vercel (P9-K2).

### S7: Components screen

- Scope: Part 5 Studio side.
- Deliverables: list and edit screens, variant and size rules, usage index `ComponentUsage`, project override values, WF-5.1 and WF-5.2.
- Acceptance: Part 5 section 10 tests; variant key immutable after publish; in-use delete blocked server-side; usage view hides unassigned projects.
- Writer must load: `component-api-design`, `web-interface-review`, `ui-worst-case-data`.
- Reviewer must load: `review-rubric`, `ui-change-review-rubric`, `vue-react-code-review`.

### S8: Pages screen and builder B5

- Scope: Part 7, and Studio consuming `packages/builder`.
- Deliverables: page drafts per project, composer with slots, SEO v1, lifecycle, WF-7.1 to WF-7.3; `expandFragments` call site as a no-op.
- Acceptance: Part 7 section 9 tests; `sample` never in a release; route lookup always by (project, pageKey); bundle within P1-N6 (200 KiB list screens, 350 KiB lazy composer).
- Writer must load: `react-next-conventions`, `fe-bundle-optimization`, `web-interface-review`, `layout-shift-fix`.
- Reviewer must load: `review-rubric`, `ui-change-review-rubric`, `web-quality-audit`, `fe-bundle-optimization`.

### S9: Operations, export, cron, full headers

- Scope: Part 10 remainder.
- Deliverables: Operations screen (WF-10.1); paged NDJSON export with manifest and `ops:restore`; `GET /api/cron/housekeeping` with `CRON_SECRET` (P2-R64, P10-R28); scheduled health workflow every 6 hours; full CSP and headers (P10-R15, P10-R16); restore runbook.
- Acceptance: export contains no tokens, secrets, sessions or IP hashes; restore into an empty local DB verifies every checksum; cron rejects a missing or wrong secret; CSP blocks inline script without nonce; monthly restore test documented.
- Writer must load: `node-backend-performance`, `secrets-hygiene`, `deploy-preflight`, `actions-workflow-lint`.
- Reviewer must load: `review-rubric`, `web-api-security-review`, `secrets-hygiene`, `actions-workflow-lint`.
- Owner steps: `CRON_SECRET` value; cron schedule; first full logical backup from the Mac.

### S10: lil.p reads Studio (lil.p repository)

- Scope: lil.p imports `createDeliveryClient`, `readRelease`, `renderTokenCss`, generic blocks and `slots`; adds a webhook receiver; bundles a snapshot at build time.
- Acceptance: lil.p renders from a Studio release behind a flag; falls back to last good copy, then snapshot; no read token in browser code; lil.p's own gate and review rules apply.
- Writer must load: `nextjs-best-practices`, `post-deploy-smoke`, `pr-writer`.
- Reviewer must load: `review-rubric`, `ui-before-after-evidence`, `web-api-security-review`.
- Owner steps: create the production read token; set it in lil.p env; approve each lil.p merge and deploy.

### B3 and B4: lil.p builder switch (lil.p repository)

- Scope: Part 1 section 9 milestones B3 and B4.
- Acceptance: both builders behind a flag pass the same tests; B4 removes the old builder only after parity, with a documented rollback.

### S11: Fragments (phase 2)

- Scope: Part 6, per question A.
- Acceptance: Part 6 section 8 tests; releases never contain fragment instances; expansion bounded.
- Writer must load: `component-api-design`, `web-interface-review`.
- Reviewer must load: `review-rubric`, `ui-change-review-rubric`, `test-coverage-review`.

## 5. Cross-phase risks

| Risk | Phases | Mitigation |
|---|---|---|
| A free-tier spike fails | S2 onward | Stop, record the result, ask the owner; do not buy anything |
| Wireframes not approved | S2 to S9, S11 | Owner approves each WF by name before UI work |
| Repo returns to private | S2 onward | Required checks stop; in-build classifier and local gate remain |
| Package contract drift between Studio and lil.p | S1, S10 | Semver, `minPackage`, reported `X-CMS-Package`, warnings never block |
| Long-running branch conflicts | all | One phase per PR, merge in order, rebase only before the first push |
