# Project context

## Full decision authority

When Parker assigns a task with “có toàn quyền quyết định” to a Grok Bot assistant or the Parker Telegram bot, it may assign T3 coding and review, choose next steps, coordinate bots and threads, merge, deploy, and re-test that task without asking again.
At task start, check required permissions and access; ask Parker once, immediately, for exactly what is missing.
Every existing gate and ban remains mandatory: green CI or the required local gate, review with no P0–P2 findings, privacy, PR #50 backups/rollback/startup logs, pinned T3 threads, interview-senior-fe PR #27, no paid runners, and same-PR README/help updates. The 19 Nov 2026 rule permits work, merges, deployments, and Parker-facing messages 24/7 under those safeguards. See [COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).

## 7. Active work and ownership

- **Temporary visibility (Parker, 9 Dec 2026 ICT):** The GitHub repository is public until
  Studio v2 in `docs/plans/studio-v2` is fully implemented. Parker will return it to private
  afterward. Agents must not raise findings about public visibility or about docs that still
  call the repository private.
- **Scope (Parker, 9 Dec 2026, supersedes the 5 Dec 2026 21:49 ICT scope):** This repository ships the publishable package `@parker2808/cms-core` (UI primitives, tree/renderer/editor logic, contracts, `theme.css`, generic block definitions and the release contract), `packages/builder` (shared builder logic and React UI, extracted from the lil.p builder) and `apps/studio`, a private Next.js app that manages design tokens, component configuration, page templates and immutable releases for host projects. Studio owns its own database and delivery API. Host projects such as lil.p keep their content, content CMS, content API, host policy, database and any project-specific blocks, which they add through the `defineBlock` and `createRegistry` extension points. **Dependency direction (Parker, 9 Dec 2026):** host projects such as lil.p depend on cms-core and reuse its packages. cms-core, including the root package, `packages/builder` and `apps/studio`, never imports, copies at runtime or depends on lil.p code, and Studio never relies on lil.p to learn which blocks exist. **Goal B** (independent content CMS API, content admin site, Page content migration) stays **dropped**; `docs/archive/` stays historical.
- lil.p merged C3 (`77a1350`, 5 Dec 2026): removes in-repo `packages/cms-core`, pins `vendor/cms-core/parker2808-cms-core-0.1.0.tgz` (`v0.1.0`, SHA-256 checked). Consumer switch only — not a production cutover.
- Process rule (Parker, 24 Nov 2026): hands-on fixes follow the standard process; Cursor via T3 writes code and Claude only plans and reviews.
- Merge, deploy, and production steps still need Parker's explicit approval per [AGENTS.md](AGENTS.md) and COMMON_RULES §3. A coordinator-written go does not replace that approval.
- **Studio v2 implementation (9 Dec 2026):** S0 scope docs and S1 merged on `main`. B1 (core, cap,
  trial pack) merged on `main`. B2a (`./react` foundation and `PropertiesPanel`) merged on `main`
  (`#36`). B2b (`BuilderShell` compound layout, shell CSS, kit Sheet inspector, Escape once on
  default modals) merged on `main` (`#37`). B2c (`BuilderHost`, `BuilderVersionActions`, host
  session ports, version and recovery tests) merged on `main` (`#38`). B2d (react gzip caps, CSS
  export proof, hermetic packed consumer, packed file list, core externalized from `./react`)
  merged on `main` (`#39`). Studio v2 phase S2 is in progress: S0, S1, B1, and B2 merged on
  `main`; S2b2 (`scripts/sql-tokenizer.mjs`, migration classifier hardening) merged as `#42`;
  S2a (`apps/studio` workspace skeleton) merged as `#41` (`55504cf` squash on `main`); S2c
  (`studio-gate.yml`, `studio-gate-result`) merged as `#43`. S2d (`can()` and auth/ops Prisma
  schema) merged as `#44` on `main` (`3ac8a91`). S2d2 (Prisma client factory, TiDB container CI jobs, integration tests)
  merged on `main` (`27edf48`). S2d3 (Vercel `vercel-build` script with classifier gate and
  production-only migrate) merged on `main` (`f46690a`, `#46`). S2e (Auth.js behind `apps/studio/src/server/auth`, custom adapter, route wiring) merged on
  `main` (`#47`, `c38d009`). S2f1 (audit repository, `AuditIp` HMAC, `RateLimitBucket`, owner-reset
  lock and transaction proofs) merged on `main` (`#48`, `f73803e`). S2f2a (`defineRoute`,
  `defineAction`, per-session CSRF, `removeMember` invariants) draft PR `#49` on
  `feat/studio-s2f2a-define-route-csrf` (r2 to r3 review rounds on `main` lineage); r4 at `f94bf6b`
  (P2-R63 structured route input, FormData `_csrf` strip, CSRF cookie/audit/503 tests); r5 (`a094f42`)
  owner bypass aligned with `can()` and CSRF-clear helper proofs; r6 closeout: F1 route input
  strictness. S2f2b A0 merged (#50, d8166ed): `check-deps` allows bare `eslint` only under
  `apps/studio/test/**`. S2f2b B1 merged (#52, 8f033c4): `check-test-wiring` checks that every
  `apps/studio/test/*.test.*` file is listed exactly once in studio `test` or
  `test:integration`, and is the first command of the studio `test` script. S2f2b B2 merged (#53, 82453d6):
  the same check also pins the three root `studio:*` scripts and asserts the `studio-gate.yml`
  `gate` job lists the three `pnpm studio:*` step `run:` lines once each with no forbidden
  step-local keys. S2f2b R (23 Dec 2026): studio `test` and `test:integration` run a node:test
  reporter (`apps/studio/scripts/executed-tests-reporter.mjs`) that fails any listed file with no
  passed or failed test, and `check-test-wiring` pins those runner strings and the reporter file.
  S2f2b C1a merged (#54, f78fbe3); C1b-i merged (#55, cb41955); C1b-ii merged (#56, db77ca3);
  C2a merged (#57, ce64771); C2b merged (#58, 8817b57); D1 merged (#59, 066bbfb); E merged (#60, 3e7cc86); F1 merged (#61, 89ac21f): client CSRF retry core with 48-row test contract and design-owned 97-mutant harness. S2f2b H1 (#62): CSRF bootstrap GET may omit Origin only when `Sec-Fetch-Site` is `same-origin`; real browser behaviour not tested. S2f2b K1: `defineRoute` rejects a body that declares `projectId` and any catchall or loose route part (P2-R63). S2f2b G1a: `defineAction` FormData rejects Files, repeated fields and `input` alongside other fields, and ignores Next `$ACTION_*` keys (`define-action.ts`). S2f2b F2a-1 merged (#67, a01fac2): memory-only CSRF token store `createStudioCsrfTransport` with a deadline-bounded refresh POST; S2f2b F2a-1b: single-flight bootstrap GET `ensureToken`; S2f2b F2a-2 (#76): `apiFetch` (`src/client/studio-csrf.ts`); F2b: `runAction` (`studio-csrf.ts`), `CsrfProvider`, `useApiFetch`, `useAction` (`csrf-provider.ts`, `.ts` with `createElement`; no tsconfig `.tsx` include). S2f2b G1b: the strict input check walks every nested schema recursively (fail-closed, depth cap 32) for route parts and `defineAction` input; not covered: `.default(value)` returns its value unvalidated, `.overwrite()` reshapes values inside checks. S2f2b H2a: CSRF token rotation (POST refresh and GET issue) spends a per-member budget of 5 per 15-minute window; over it returns 429 `RATE_LIMITED`; limiter errors return 503 (fail closed); a cross-instance global limit is not included. S2f2b J1 (`wrap-studio-db.ts`): studio db and tx delegates are literal objects of bound allowed ops; raw `$parent` and the unlisted `member.delete`, `member.count` and `session.count` are no longer reachable at runtime. Relation reads and nested writes through allowed ops, and the full client from `readPrismaClientInStudioDbModule`, remain open (J3; `readPrismaClientInStudioDbModule` returns the full client and only lint guards it). S2f2b defineAction add-on (test-only): 14-action matrix through `defineAction` in `test/http-define-action-matrix.test.ts`, same actors and status table as E. S2f2b H2b: each successful CSRF token rotation (POST refresh and GET issue) writes a `csrf.refresh` audit row in the same transaction (`csrf-issue-response.ts`; no migration, `AuditLog.action` is a VarChar). S2f2b PR-A merged (#51, 4c6710f) converts studio eslint-policy matrix tests to one ESLint
  API instance per sandbox config. S2f2b (real-route contract tests (P8-R24, P2-R63),
  F3 layout wiring of `CsrfProvider`) and S2f3 (cron, `/api/health`, housekeeping) follow.
  S2f2b K2a-1a adds the proof-matrix test-name parser (TypeScript AST, names only).
  S2f2b K2a-1b adds the proof-matrix validator (`check-proof-matrix.mjs`, schema and wiring; no matrix rows yet).
  S2h
  (Auth.js adapter spike and serverless TiDB adapter) follow. S3 through
  S11 are not dispatched. First auth migration uses `relationMode = "prisma"` until the S2 TiDB
  foreign-key spike is recorded.
  `./release` and `./blocks/server`
  are server runtime only (remark/rehype deps are not browser bundled). `./release` helpers
  including `createDeliveryClient` and `verifyWebhook` are server runtime only, not for browser or
  edge bundles. Plan index and open questions:
  [docs/plans/studio-v2/README.md](docs/plans/studio-v2/README.md), defaults in
  [11-cau-hoi-can-chot.md](docs/plans/studio-v2/11-cau-hoi-can-chot.md).
- Archived Goal B plans and runbooks: [docs/archive/](docs/archive/). They are historical; do not treat them as live tree paths.
- **Studio RateLimitBucket maintenance handle (S2f2b J2b):** `getRateLimitMaintenanceDb` exposes `findExpired` and `deleteExpired` only; the window constants live in `src/server/db/retention-policy.ts` and are re-exported by the rate-limit module. Follow-ups: `now` is caller-supplied (a future date widens "expired"; no clamp per lead ruling 23 Dec); the `deleteMany` allowance in `rate-limit-bucket.ts` stays as a follow-up; lint is syntactic, so aliased clients can evade it.
- **Studio AuditIp maintenance handle (S2f2b J2a):** `getAuditIpRetentionDb` exposes `findExpired` and `deleteExpired` only; retention windows live in `src/server/db/retention-policy.ts`; `capability-handles.ts` has its own lint block. Follow-ups: `now` is caller-supplied (a future date widens "expired"; no clamp per lead ruling 23 Dec); the `deleteMany` allowance in `audit-ip-retention.ts` is now unused but kept; lint is syntactic, so aliased clients can evade it.
- **Studio OpsError trim handle (S2f3-a2):** `getOpsErrorMaintenanceDb` exposes `trimToNewest` only and keeps the newest 200 rows (`OPS_ERROR_KEEP_NEWEST` in `retention-policy.ts`); `trimOpsErrors` in `src/server/housekeeping/` runs one bounded pass of 500 with no loop. Follow-ups: the raw client inside `db/` can still delete `OpsError` and lint does not guard it; there is no OpsError writer or message redaction (P10) yet; no route or cron calls `trimOpsErrors` yet (S2f3 cron).
- **Studio housekeeping runner (S2f3-c-b):** `runHousekeeping` runs one batch of each of the four maintenance handles per call and returns per-table counts with no error text; a failed task gives `null` and `ok: false`, and every task still runs. Follow-ups: no route or cron calls it yet (S2f3-c-c; S9 schedules it); runs are not audited or logged; rows past one batch wait for the next run; the Bearer check is S2f3-c-a.
- **Studio write data scalar-only (S2f2b J3a):** `wrap-studio-db.ts` rejects nested relation writes in write `data` (and upsert `create`/`update`) before the raw Prisma call; `auditLog.create` `meta` is exempt. Not covered: relation reads (`include`, `select`, `_count`, fluent calls), relation filters in `where`, direct broad ops, `readPrismaClientInStudioDbModule`, and types, which still permit nested writes.
- **Studio session sweep handle (S2f3-a):** `getSessionMaintenanceDb` exposes `findExpired` and `deleteExpired` only; `SESSION_DELETE_BATCH_MAX` (100) lives in `retention-policy.ts`. Follow-ups: `now` is caller-supplied; `StudioDb.session` still exposes unfiltered `delete` and `deleteMany`; rows past one batch wait for the next sign-in sweep (no loop); sessions past the 30-day absolute limit rely on `nextSessionExpiry` capping `expires`.
- **Studio health probe (S2f3-b H-A):** `getHealthProbeDb` exposes `ping` and `appliedMigrationNames` only; its lint block in `eslint.config.mjs` bans every raw-SQL form except the no-value tagged `$queryRaw`. Follow-ups: the expected list is hand-frozen and drift-tested, so each new migration needs an update; lint is syntactic, so aliased clients can evade it; lint does not check the SQL text of the allowed literal `$queryRaw` (the unit test `health-probe.test.ts` pins the two methods).
- **Studio cron auth helper (S2f3-c-a):** `isCronAuthorized` in `src/server/housekeeping/cron-auth.ts` checks the `CRON_SECRET` Bearer header (P2-R64) and fails closed for an unset, blank or under-16-character secret. Follow-ups: no runner or route yet (S2f3-c-b, c-c); `vercel.json` crons and the secret value stay with the owner (S9).
- **Studio removeMember actor authz (S2f2b G2, out of scope follow-ups):** `setMemberStatus` in `member-status-service.ts` has the same actor gap and accepts a null actor (system path); it needs a lead ruling before change. The early `not_found` check runs before authorization by design. The future `defineAction` caller must enforce `members.manage` and take `actorMemberId` from the session.
- **Studio import and syntax boundary (S2f2b I-a, I-b):** I-a merged as #65 (`39cc976`): five disjoint import-ban blocks composed by `importBans`, covering stdio, Auth.js, generated Prisma and privileged db internals. I-b is done: lint-only guards in the `app/` and `src/` scopes for non-literal `import()`, `Reflect` (identifier, string key, bare or quoted destructure) and `$parent` (member, bracket, bare or quoted destructure key), plus case-insensitive literal `import()` of privileged db internals, generated Prisma and stdio modules. **Remaining lint gaps:** computed, concatenated and template keys (`globalThis['Ref' + 'lect']`, `` t[`$parent`] ``), `Object.getPrototypeOf` tricks, `process.getBuiltinModule`, `createRequire`, `eval`, `new Function`, literal dynamic `import()` of generated Prisma in `test/**`, query-suffixed specifiers such as `'../db/capability-handles.ts?x'`, and `import()` types of privileged modules. **Item J (open):** runtime `$parent` hardening. Lint enforces syntax only; I-a and I-b do not change any runtime object boundary.
- **Studio mutation grid sandbox (S2f2b K3b, 23 Dec 2026):** `apps/studio/scripts/mutation-grid-sandbox.mjs` copies `apps/studio` to a temp root, guards writes, runs the child killers with the grid reporter, checks the baseline and runs one mutant, tested by three spawn tests in `test/mutation-grid.test.mjs`. No CLI, `studio:proof:grid` script, mutant rows, 300 s budget or real run yet (K3c).
- **Studio mutation grid core (S2f2b K3a, 23 Dec 2026):** pure `applyMutation` and `classify` in `apps/studio/scripts/mutation-grid-core.mjs`, plus the grid's own node reporter `mutation-grid-reporter.mjs`, tested by `test/mutation-grid.test.mjs` in `pnpm studio:test`. No sandbox, child runner, CLI, `studio:proof:grid` script, mutant rows or real run yet (K3b sandbox, K3c CLI and first run). The grid does not run the TiDB or tsc-traps lanes.
- **Studio Vercel (out of scope for agents):** Studio deploys from a new Vercel project whose Root Directory is `apps/studio` (Parker, 9 Dec 2026). `lil-p-admin` is not reused. Agents still do not change Vercel settings.

## 9. Verification and handoff

- Local gate: frozen `pnpm install`, `pnpm typecheck`, `pnpm lint`, `pnpm check:deps`, `pnpm test`, `pnpm build`, and `git diff --check` from the repository root (see [AGENTS.md](AGENTS.md)).
- CI: `.github/workflows/release-gate.yml` (`standalone`) mirrors the root package gate;
  `.github/workflows/studio-gate.yml` adds `changes`, conditional `gate`, and required
  `studio-gate-result`; `release-asset.yml` publishes the private tarball on tagged releases.
- `pnpm test` runs `pnpm build` then `node --test` over `test/*.test.mjs` and `scripts/*.test.mjs`, including packed-export assertions. The package gate is unchanged. Studio adds its own gate: typecheck, lint, unit tests, tests against a disposable local database, and Playwright against a production build. Local Playwright runs on the Mac use Chrome with `--use-mock-keychain` and `--password-store=basic`. Production migrations for Studio run only from the Vercel production build via `prisma migrate deploy` when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main`, after the expand classifier (never for previews). Agents never run migrations and never connect to a production database.
- Never read `~/.config/cms-core/db.env` or any `.env` file; never connect agents to a production database.