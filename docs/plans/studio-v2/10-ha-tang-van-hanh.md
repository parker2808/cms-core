# Part 10: Infrastructure and operations (free tier)

Status: PROPOSAL, not approved. Part 10 of 10. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Revision notes. 10 Dec 2026 (S2d3): Vercel build entrypoint is `apps/studio` script `vercel-build` (`apps/studio/scripts/vercel-build.mjs`): always `prisma generate` then `next build`; on Production `main` only, the same `scripts/check-migrations.mjs` classifier runs against every migration directory under `prisma/migrations` (a superset of pending migrations), then `prisma migrate deploy`, with a required Production `DATABASE_URL` before migrate. No `vercel.json` in repo; owner sets Vercel Root Directory to `apps/studio` and Production env var names per section 2. 10 Dec 2026 (S2d2 round 3): Direct dependency `mariadb@3.5.4` (LGPL-2.1-or-later) is used only by `apps/studio/scripts/tidb-admin.mjs` for CI and local gate TiDB admin SQL; owner license acceptance pending. 10 Dec 2026 (S2d2, decided via lil.cms-core): Prisma 7 `prisma-client` generator with output under `apps/studio/src/generated/prisma` (gitignored, `prisma generate` in gate scripts). TCP driver adapter `@prisma/adapter-mariadb` over `mariadb` for local and CI; TiDB CI image `pingcap/tidb` v8.5.8 pinned by tag and manifest digest; `docker run` with health wait and `if: always()` cleanup (no service containers). `@tidbcloud/serverless` adapter deferred to S2h. 9 Dec 2026: phased plan and round-3 follow-ups. 8 Dec 2026: round-2 review fixes (R1 to R6). 8 Dec 2026: round-1 review fixes (F1 to F14).

## 1. Summary and scope

- **P10-R1** Keep Studio running on **Vercel Hobby and free TiDB** ($0) while staying safe: environments and variables, migrations, CI, logs, health, quota limits, backup, restore, security headers and an incident procedure. **No paid service is added.**

| Based on | Source | Consequence |
|---|---|---|
| Vercel Hobby, TiDB, Prisma 7, $0 | Part 1 P1-N15, decisions L and Q | No Redis, no paid monitoring. Hobby cron is once a day (verify in S2) and is not required for correctness |
| Env vars and keys of Parts 2, 8, 9 | Parts 2, 8, 9 | Variable names and rotation listed here |
| Immutable releases, never auto-deleted | Parts 1, 8 | Backup by export; cleanup only with owner approval |
| Repo already has CI and operations docs | cms-core repo | Extend, do not rewrite |

| In scope | Out of scope |
|---|---|
| Environments, variables, migrations, CI, logs, health, quotas, backup, incidents, security headers | Real Vercel or DB changes (step S9, needs owner approval) |
| Operations screen for the owner | Buying a domain (P10.4), paid services |

## 2. Environments and variables

| Environment | DB | Sign-in | Notes |
|---|---|---|---|
| Local | TiDB in Docker for migration, concurrency and integration tests. MySQL 8 is optional for fast unit runs only (P10.3) | separate dev GitHub app | fake data from seed |
| CI | TiDB container, created and dropped per run | none | no real secrets |
| Vercel Preview | no Production DB; a separate Preview DB only if the owner creates one | off (P2.8, decided) | never points to the Production DB |
| Vercel Production | TiDB Production | GitHub, allowlist (Part 2) | default domain (P10.4) |

- **P10-R2** Only variable **names** are written anywhere, never values. Keys carry a version number so rotation does not break old data.

```text
// ===== Environment (names only, no values) =====
DATABASE_URL                 // TiDB, only on Vercel Production and a separate Preview; never in the repo
AUTH_SECRET                  // Auth.js (Part 2)
AUTH_GITHUB_ID / AUTH_GITHUB_SECRET
STUDIO_OWNER_GITHUB_ID       // numeric id of the owner (Part 2, P2.2, P2-R12)
STUDIO_OWNER_RESET           // set to 1 only for one owner sign-in, then remove (Part 2)
STUDIO_ORIGIN                // Origin check for CSRF (Part 2)
AUDIT_IP_PEPPER_<n>, AUDIT_IP_PEPPER_CURRENT   // versioned IP HMAC (Part 2, P2.7, P2.9)
CRON_SECRET                  // Bearer for GET /api/cron/housekeeping (Part 2 P2-R64). Vercel Production only, secret
WEBHOOK_KEY_<n>, WEBHOOK_KEY_CURRENT   // webhook secret encryption (Part 9, ADR-39)
// Preview deployment: no auth variables (P2.8, decided) and never the Production DATABASE_URL
```

## 3. Data, migration, CI

- **P10-R3** Migrations are **expand then contract**. Add columns or tables first. Drop in a later PR once no code uses them. The classifier blocks `DROP` and a type change in any file under `prisma/migrations`.
- **P10-R4** **Expand migrations auto-run** via `prisma migrate deploy` in the Production build, only when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main`, and only after the classifier (question S, decided, Part 1 ADR-09). **Breaking migrations** never sit in `prisma/migrations`. They live in `prisma/manual/`. The owner applies one with `prisma db execute`, then `prisma migrate resolve --applied`, after an export (question W). TiDB cannot roll back DDL. Agents never run these commands.
- **P10-R5** Deploy order on Production `main`: classifier, then expand `prisma migrate deploy`, then the rest of the build. Check `/api/health` after deploy. Contract SQL is a later owner step. Preview builds never migrate. `next build` does not open a database, so Preview passes without `DATABASE_URL`.
- **P10-R6** Indexes only when a real slow query exists and EXPLAIN was read. Hot queries: delivery by (project, channel), draft by (kind, scope, key), audit by time.
- **P10-R7** The existing workflow `.github/workflows/release-gate.yml` and its job `standalone` stay unchanged (frozen install, typecheck, lint, `check:deps`, test, gitleaks on full history). Studio CI is the new workflow below. Hooks still run and are never skipped.

### CI verification and required checks

Workflow file: `.github/workflows/studio-gate.yml`. S2c lands the workflow shell (`changes`,
`gate`, `studio-gate-result`) with gate steps whose commands exist on `main` when S2c merges;
later S2 PRs append Studio app checks, `check-routes`, contract tests, `prisma validate`, TiDB
jobs, and Playwright in plan order (see S2c PR body "added by later S2 PRs").

Top of the file:

- `permissions: contents: read` at workflow level. Jobs do not widen it.
- `concurrency` group `studio-gate-${{ github.ref }}` with `cancel-in-progress: true`, so a new push cancels the superseded run.
- Triggers: `pull_request` and `push` to `main`. No workflow `paths` filter. A skipped required check never reports success, so path filters are not used to skip the required job.
- Third-party actions are pinned by full commit SHA. `actionlint` and `zizmor` run when the diff touches `.github/workflows/**`.
- Every job sets `timeout-minutes` (proposed 10 for the path job and the result job, 30 for migrate and build, 20 for the Playwright `e2e` job). Measure and adjust in S2.

Jobs and steps:

1. `changes` (always runs). Checks out the repo. Computes changed paths inside the job against the PR base (`github.event.pull_request.base.sha`). For a push to `main`, compares against `github.event.before`, the branch tip before the push (not always the parent commit). A missing or all-zero base, or a base commit that is not in the clone, sets `studio=true`. Sets output `studio=true` when any of these changed: `apps/studio/**`, `packages/builder/**`, `src/**`, `prisma/**`, `scripts/**`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `prisma.config.ts`, `tsup.config.ts`, `tsconfig.json`, `.github/workflows/**`. Otherwise `studio=false`.
2. `gate` runs only when `studio=true`. Steps, in workflow order: frozen install (`pnpm install --frozen-lockfile`); Typecheck (`pnpm typecheck`); Lint (`pnpm lint`); Dependency boundary (`pnpm check:deps`); Build and tests (`pnpm test`); Builder lint, typecheck, tests and build; Migration classifier script (`pnpm check:migrations`); Migration classifier tests (`node --test scripts/check-migrations.test.mjs`); Studio lint; Studio typecheck; Studio typecheck traps; Studio unit tests; Studio check-routes; Prisma validate; Prisma generate; Start TiDB container; Apply migrations from empty database; Apply migrations from previous main schema; Studio TiDB integration tests; Stop TiDB container; Studio production build (`pnpm studio:vercel-build`); Whitespace and conflict markers; Scan complete retained Git history (gitleaks, `git --log-opts=HEAD`); actionlint and zizmor, each only when `workflows=true`. `gate` does not run Playwright; the browser specs run in the separate `e2e` job (item 4).
3. `studio-gate-result` always runs (`if: always()`), `needs: [changes, gate, e2e]`, and is the single required Studio check. It passes when `changes` succeeded and `studio=false` (`gate` and `e2e` are skipped in that case). It passes when `studio=true` and both `gate` and `e2e` succeeded. It fails when `studio=true` and either `gate` or `e2e` failed, was cancelled, or was skipped. It fails closed if `changes` failed.
4. `e2e` runs the browser specs (`apps/studio/e2e/`). It is its own job, not a `gate` step, and runs in parallel with `gate`. It has `needs: changes`, the same `studio == 'true'` condition, `runs-on: ubuntu-latest` and `timeout-minutes: 20`. It reads no secrets, sets no job-level `permissions` (the workflow-level `contents: read` applies), uploads no artifact, and caches only the pnpm cache that `setup-node` adds. Steps, in order:
   - Frozen install, then Chromium with `playwright install --with-deps --only-shell chromium` (5-minute limit). Chromium comes from Playwright's CDN and the workflow checks no checksum. `--with-deps` installs unpinned Ubuntu packages.
   - Start a TiDB container from the same pinned image digest as `gate`, published on `127.0.0.1` only, and wait until it is healthy. Create database `studio_gate_e2e`, then run `prisma migrate deploy` against it.
   - `VERCEL_ENV=preview pnpm studio:vercel-build`, with no `DATABASE_URL` in that step.
   - Run `pnpm --filter @parker2808/cms-studio --fail-if-no-match test:e2e` (8-minute limit) with a random `AUTH_SECRET`, `ci-dummy` GitHub credentials, `STUDIO_ORIGIN=http://127.0.0.1:3000` and the loopback `DATABASE_URL`.
   - Stop and remove the TiDB container (`if: always()`).

   Playwright's global setup seeds `studio_gate_e2e` with throwaway rows. It refuses any other database name and any host that is not loopback, and it passes the raw session token to the specs in memory (`E2E_SESSION_TOKEN`). Nothing is written to disk. Playwright starts `next start` on `127.0.0.1:3000` itself. The config has one Chromium project at 430 x 932 px, one worker, zero retries, `forbidOnly`, no trace, video or screenshots, and `reuseExistingServer: false`.

   `apps/studio/e2e/smoke.spec.ts` has five tests, and the workflow test pins their titles:
   - `login page has no axe violations`: opens `/login` signed out and waits for the heading and the sign-in button. It runs without waiting for hydration and does not click the button, so no GitHub request is made.
   - `members page has no axe violations`: opens `/settings/members` with the seeded session cookie. It asserts the URL, the heading, and that the "Workspace members" table lists the seeded owner and a disabled member with a 64-character login.
   - `tokens screen has no axe violations in shared and project views`: opens `/tokens`, then `/tokens?scope=e2e-tokens`. It asserts that the scope navigation shows the seeded project name and that the project's colour table shows the seeded override `#1d4fb8`. The owner sees the editor's first render on both views (from code reading: `TokensEditorRoute` is always mounted and renders no control only when locked; no test asserts it).
   - `wrong session token returns to login as expired`: a random cookie sends `/settings/members` to `/login?reason=expired`.
   - `axe helper rejects an unlabeled control`: the only negative test. On the hydrated login page it adds an unlabeled text input and asserts that the scan reports exactly rule `label` and that the helper throws.

   `expectAccessible` scans with axe using the WCAG 2.0, 2.1 and 2.2 A and AA tags. It fails on any violation (printing rule id and selector), requires at least one passing check, and fails if the page is wider than 430 px.

   What `e2e` does not cover:
   - Any width other than 430 px, and any browser other than Chromium.
   - Token groups other than `color`. `/tokens` reads `?group` and defaults to `color` (`parseTokenGroup` in `tokens-screen.ts`), so the scan covers only that group's rows and editor inputs. Typography, spacing, radius, shadow and motion are not scanned.
   - Studio routes other than sign-in, members and tokens.
   - The sign-in and GitHub OAuth flow, the callback, and sign-out.
   - Any action. No control is clicked, nothing is saved or imported, and no error, conflict or loading state is reached. axe runs once on each page as it loads.
   - Roles other than the seeded owner. Viewer, editor and disabled-member access are not tested in a browser. The disabled member appears only in the list.
   - Expired or revoked sessions. The only session test uses a random token that matches no row.
   - Focus order, keyboard use and screen reader output. axe checks static rules only.
   - Screenshots, visual diffs or any uploaded artifact. The job's log is its only output.
   - The login scan runs without waiting for hydration. Only the negative test waits for it.
   - Typecheck of `e2e/` runs in `gate`, not here: `gate` runs `pnpm studio:typecheck`, whose tsconfig includes `e2e/**/*.ts` and `playwright.config.ts`.

   The root `pnpm test`, which `gate` runs, includes `test/studio-gate-workflow.test.mjs`. That test pins the job's structure, the exact test command, the five titles and the helper body, and it forbids `.skip`, `.only`, `.fixme`, `test.fail`, `disableRules` and `grep` in the specs and config. It does not run Playwright. Playwright runs only in CI: agents do not run it locally, and the `.claude` ask rules are best-effort for that.

Required checks for `main`: `standalone` and `studio-gate-result`.

Branch rule settings for `main`: require a pull request before merging. Require status checks to pass and to be up to date. Block force-push. Block deletion. If merges use squash, require a linear history.

Classifier (`scripts/check-migrations.mjs`), same script in CI and in the Vercel Production build:

- Input is the set of new migration directories under `prisma/migrations` versus the PR base (or, in the Vercel build, every pending migration `prisma migrate deploy` would apply).
- Allowed expand statements: `CREATE TABLE`, `ADD` of a nullable column or a column with a default, `CREATE INDEX`, `ADD FOREIGN KEY` auto-runs only with `-- fk-check: empty`. `empty` means both tables are created in the same release, or are provably empty, or every existing value in the new foreign key column is null (for example Channel `releaseId` before the first publish). A violation fails the single atomic `ADD FOREIGN KEY`; the build stops and the P3009 runbook applies. The CI TiDB job applies migrations on fixture data only. It does not hold Production rows, so it cannot detect orphan rows in Production. Any foreign key on a populated table goes to `prisma/manual/`, where the owner first runs a read-only orphan query and records the result in the PR. The Channel to Release foreign key was planned as the `empty` case (Parts 3 and 8). **As built (S5 D1, 25 Dec 2026): no such foreign key was added.** The S5 migration `20261225000000_s5_release` is CREATE TABLE only, with no `ADD FOREIGN KEY` and no guard query (Part 3 section 6 and Part 8 section 5 record why). The `empty` rule stays in the classifier for a later expand, and no migration on `main` uses it.
- Blocked statements: `DROP`, `RENAME`, `MODIFY` or `CHANGE` of a column type, `ALTER` that sets `NOT NULL` without a default, `TRUNCATE`, `DELETE`, and `UPDATE` data migrations. Studio uses no DB enums; `MODIFY` stays blocked.
- Unparseable SQL fails the script. There is no allow-by-default path. Any `-- fk-check` note other than `empty` fails.
- Fixtures, one file per rule, live next to the script and run in unit tests: each allowed statement passes, each blocked statement fails, a missing `-- fk-check` comment fails, a note other than `empty` fails, and a file that is not valid SQL fails.

Defense in depth:

- The Vercel Production build runs the same classifier before `prisma migrate deploy`, and only when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main`. Any pending non-expand migration fails the build. No deploy happens.
- Manual contract migrations live in `prisma/manual/`, outside `prisma/migrations`, so `prisma migrate deploy` does not apply them. The owner applies one file with `prisma db execute`, then `prisma migrate resolve --applied`, after an export. Agents never do this.
- Owner-run runbook for Prisma P3009 (failed or half-applied migration). Agents never connect. The owner reads the failed row in `_prisma_migrations` (name, logs, checksum). The owner does not delete that row as the first step. Fix forward with a new expand migration, or run `prisma migrate resolve` only after the owner has confirmed the schema matches the recorded migration. Do not try to roll back DDL on TiDB.

Enforcement and minutes:

- While this repo is public, GitHub enforces the required checks above.
- If the repo returns to private on GitHub Free, required checks are not enforced. The classifier inside the Production build and the local gate are what still stop a bad migration.
- Public repositories get free Actions minutes. A private repository on GitHub Free spends the monthly free minute budget.
- Per-PR minute estimate: add the measured durations of `standalone` and `studio-gate-result` on that run. Do not write down a guessed number. Scheduled health minutes are in P10-R22.

```text
// ===== Health =====
GET /api/health          -> 200 { "ok": true, "version": "<git sha 7>", "db": "ok", "migrations": "ok" }   // no login, no error detail leak
GET /api/studio/ops      -> (permission ops.read, owner) figures for the Operations screen

// ===== Structured log (one JSON line) =====
{ "t": "2026-12-08T14:10:00Z", "lvl": "info", "rid": "req_01J...", "route": "POST /api/studio/releases",
  "actor": "u_01J...", "project": "lil-p", "ms": 182, "status": 200, "code": null }
// Never log: tokens, cookies, secrets, raw IPs, draft content, DB connection strings.
// Logs are not the monitoring source. See P10-R22.
```

```prisma
// Prisma sketch, not runnable
model OpsCounter {                // per-day counters instead of a paid metrics service
  day     String  @db.VarChar(10)   // 2026-12-08 (UTC)
  name    String  @db.VarChar(40)   // delivery.200, delivery.ms.lt100, shard suffix #0..#7
  value   Int     @default(0)
  @@id([day, name])
}
model OpsError {                  // capped incident list, not a log drain
  id        String   @id
  at        DateTime @default(now())
  route     String   @db.VarChar(80)
  code      String   @db.VarChar(40)
  message   String   @db.VarChar(300)   // no secrets, no raw IP
  @@index([at])
}
// Keep the newest N rows (proposed N = 200, confirm in S2). Housekeeping deletes older rows.
// Migrate lock: use the built-in advisory lock of `prisma migrate deploy`; no extra table
```

```text
// ===== Paged export (P10.1) =====
GET /api/studio/ops/export?table=releases&cursor=   (owner, ops.export) -> application/x-ndjson
  one JSON object per line, page size capped (verify the function body limit in S2)
  next page: nextCursor in a response header
GET /api/studio/ops/export/manifest   -> { exportedAt, schemaVersion, files: [{ table, sha256, bytes }] }
// Streaming one response is allowed only after S2 verifies it stays under the function limit.
// ops:restore checks each file sha256 against the manifest, then loads into an EMPTY DB.
// The owner may instead run mysqldump or Dumpling from the Mac with a read-only DB user.
// Agents never run that backup. S2 checks whether TiDB free has automatic backups.
```

## 4. Performance and quotas (figures unmeasured)

| ID | Topic | Proposal | Reason |
|---|---|---|---|
| P10-R8 | Delivery | p95 under 300 ms for 200, under 100 ms for 304. Approximate p95 from fixed `OpsCounter` buckets `delivery.ms.lt100`, `delivery.ms.lt300`, `delivery.ms.lt1000`, `delivery.ms.ge1000` | Projects cache 60 s, then send a conditional GET |
| P10-R9 | Studio | List screens at most 200 KiB gzip. Lazy composer at most 350 KiB gzip. Same numbers as P1-N6 | `fe-bundle-optimization` |
| P10-R10 | Vercel Hobby quota | Track function invocations via sharded `OpsCounter` (`name#0` to `name#7`), written in `after()`. Warn at 70%. In S2, check whether Vercel Firewall rate-limit rules exist on Hobby and use them if they are free | No paid alerting |
| P10-R11 | TiDB free quota | Estimate size by table; warn at 70%. Verify the free quota in S2 | Releases are never auto-deleted |
| P10-R12 | DB connections | One Prisma client per instance. In S2, spike the TiDB serverless HTTP driver adapter against a small TCP pool, including the publish transaction | Avoid exhaustion when functions scale out |
| P10-R13 | Counting | Sharded counters `name#0` to `name#7`, written in `after()`, not on the request path before the response. `GET /api/cron/housekeeping` (P2-R64, P10-R28) deletes expired `Session`, old `RateLimitBucket`, `AuditIp` past retention, and `OpsError` beyond N. Correct if the cron never runs | Replaces Redis and a metrics service |
| P10-R14 | Load testing | k6 smoke per large PR locally; load before lil.p goes live | Never load-test production |

## 5. Platform security

| ID | Item | Proposal |
|---|---|---|
| P10-R15 | Headers | `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, minimal `Permissions-Policy`, `frame-ancestors` only for Studio's own preview |
| P10-R16 | CSP | Script nonce; no `unsafe-eval`. `/preview` sets `form-action 'none'` and, as built in S5, `script-src 'self'` with no nonce (the shell has no inline code; Part 8 P8-R18). `img-src` is the per-project image host allowlist from Part 5 (P5-R8), shipped in the envelope |
| P10-R17 | Dependencies | Lockfile pinning; Dependabot or weekly audit; pnpm 10 as in the repo |
| P10-R18 | Key rotation | Every key has a version; old version readable during transition; rotate on suspected leak |
| P10-R19 | Account access | Only the owner owns Vercel and TiDB; no personal tokens in CI |

## 6. Logs, health, incidents

- **P10-R20 Log**: one JSON line per request with `rid`; never tokens, cookies, secrets, raw IPs, draft content. Hobby runtime log retention is short (verify the window in S2). Log Drains are a paid feature. Logs are not the monitoring source.
- **P10-R21 Health**: `/api/health` for DB and migrations; no error detail leak. The Studio proxy matcher excludes this path (Part 2 P2-R30).
- **P10-R22 Monitoring**: Operations screen reads `OpsCounter` histogram buckets for an approximate p95 and a capped `OpsError` table (last N errors, no secrets, no raw IP) for incidents. A GitHub Actions scheduled workflow runs every 6 hours, calls `/api/health`, and fails the job so GitHub emails the owner. Minute cost is `(24 / 6)` runs per day times the days in the month times the measured job duration. Measure the job in S2. Do not record a guessed number. On a public repo those minutes are free. On a private repo they use the monthly free budget (P10.2). GitHub disables a scheduled workflow in a public repo after 60 days without repository activity. The owner re-enables it. The Operations screen shows the date of the last successful scheduled check if available.
- **P10-R23 DB down**: Studio shows "Studio unavailable". Sign-in and session lookup need the DB and fail closed. Delivery returns 503 `UNAVAILABLE`. Projects keep their last good copy or bundled snapshot.
- **P10-R24 Bad release**: roll back the channel first (Part 8, one action), fix afterwards.
- **P10-R25 Bad deploy**: promote the previous deployment on Vercel (owner does it); no hot fixes.
- **P10-R26 Token or key leak**: revoke or rotate, read the audit, record it in a CHANGELOG security entry (no values).
- **P10-R28 Cron auth**: `GET /api/cron/housekeeping` is the daily Vercel Hobby cron. It accepts only `Authorization: Bearer <CRON_SECRET>`, compared with `timingSafeEqual`, otherwise 401. Deletes are bounded and idempotent: expired `Session`, old `RateLimitBucket`, `AuditIp` past retention, and `OpsError` beyond N. It is not behind `defineRoute`. `check-routes` allowlists it, and a test rejects a missing or wrong secret. It is excluded from the P2-R30 proxy matcher. `CRON_SECRET` is a Vercel Production secret.

## 7. Backup and restore (P10.1 default pending)

| Item | Proposal |
|---|---|
| Backup | Paged per-table NDJSON with a cursor (several downloads). A manifest lists each file sha256. `ops:restore` checks those hashes. The owner also runs a full logical backup from the Mac with a read-only DB user (`mysqldump` or Dumpling). Agents never run it. Studio reminds after 7 days |
| Not in the export | Tokens, secrets, sessions, hashed IPs |
| Restore | `ops:restore` into an empty DB after the manifest check, only when the owner approves. The logical dump is the full copy |
| Restore test | Once a month into a local DB |
| TiDB's own backups | S2 checks whether TiDB free has automatic backups. Do not rely on them until that check is recorded |

## 8. Permissions (mapped to Part 2)

| Operation | Action | owner | editor | viewer |
|---|---|---|---|---|
| View Operations screen | `ops.read` (Part 2 matrix) | yes | no | no |
| Export data | `ops.export` (Part 2 matrix) | yes | no | no |
| Health | none (no login, no private data) | n/a | n/a | n/a |

- **P10-R27** Audit event `ops.export`. Migrate and deploy are done by the owner outside Studio.

## 9. Edge cases and threats

| ID | Situation or threat | Level | Handling |
|---|---|---|---|
| P10-T1 | A Preview deployment points at the Production DB | high | DB variable declared only for Production; CI checks the environment name; Preview has sign-in off (P2.8) |
| P10-T2 | Secret leaks into logs or the export file | high | No-log list; test that the export has no sensitive fields |
| P10-T3 | Destructive migration | high | Classifier in CI and in the Production build. Contract SQL only in `prisma/manual/`. Export before the owner applies it |
| P10-T4 | Free quota exhausted mid-month | mid | Count and warn at 70%; delivery has cheap 304; projects have a snapshot |
| P10-T5 | Export file exposed on the owner's machine | mid | No secrets in the file; owner keeps it in a private folder |
| P10-T6 | Vulnerable dependency | mid | Weekly audit, updates by PR |
| P10-T7 | Two Production builds migrate at once | low | `prisma migrate deploy` lock; expand migrations are safe to rerun |
| P10-T8 | Hobby used for a commercial product, or a private repo deployed from an organization account | high | S2 records the check. Hobby is for non-commercial use. Hobby deploys a private repo only from a personal account |
| P10-T9 | Preview build fails because `next build` opens the DB and `DATABASE_URL` is absent | mid | `next build` does not touch the DB. Dynamic routes only. Migrate runs only for Production `main` |

## 10. Wireframe (proposed, not human-approved)

**WF-10.1 Operations** (`/ops`)
- Header "Operations"; owner only (`ops.read`); button "Export data". Counters live in the DB per day; no paid service.
- Card Status (from `/api/health` and Outbox): chips "DB ok", "Migrations match", "Version a1b2c3d", "Webhook failures: 1", "Last scheduled check: 8 Dec 02:00" when that date is available (P10-R22).
- Card Delivery, 7 days: table Day | 200 | 304 | 4xx | 5xx | approx p95 (ms). Rows: 8 Dec 412, 9 840, 3, 0, 210; 7 Dec 380, 9 102, 0, 0, 190; 6 Dec 401, 8 760, 12, 1, 260. Approximate p95 comes from `OpsCounter` buckets `delivery.ms.lt100`, `lt300`, `lt1000`, `ge1000`. Recent errors come from `OpsError`. Thresholds are proposals.
- Card TiDB size (estimate): ItemBlob 1 240 rows about 18 MB; AuditLog 22 000 rows about 9 MB; Release 13 rows small. Never auto-delete releases or audit; cleanup only with owner approval; warn at 70% of the free quota (proposed).
- Card Last export: "1 Dec 21:00 (7 days ago)", chip "due this week" (reminder after 7 days, P10.1).
- States: DB error (screen "Studio unavailable"; delivery returns 503 `UNAVAILABLE`; projects keep the last good copy); migration mismatch (banner: code newer than DB; check the build log or a pending manual migration); editor and viewer do not see the menu.
- Modal Export data: paged NDJSON per table plus a sha256 manifest. No tokens, secrets, sessions or hashed IPs. Buttons Download next page (audit `ops.export`), Cancel. A separate note points the owner at the Mac logical backup.

## 11. Build order

S0 is docs only (Part 1 section 11). CI, variable names, the log line and `/api/health` land in S2 with the Studio app. The Operations screen, paged export and full headers are in S9, after Pages (S8) and before lil.p goes live (S10). Every step touching real Vercel or the real DB needs owner approval each time.

## 12. ADRs (all proposed)

- **ADR-40 Only expand migrations auto-run; breaking ones are manual.** Decision: per S (decided) and W. The classifier runs in `studio-gate` and in the Vercel Production build before `prisma migrate deploy`. Contract SQL stays in `prisma/manual/`. Alternatives: auto-run everything (TiDB cannot roll back DDL); run everything manually (against S). Trade-off: the build must run the classifier. Required checks are enforced only while the repo is public.
- **ADR-41 Monitoring without log drains.** Decision: P10.2. Histogram buckets and `OpsError` on the Operations screen, plus a GitHub Actions health check every 6 hours. Alternative: paid Log Drains or paid monitoring (against $0). Trade-off: p95 is approximate. Hobby logs are too short to be the source.
- **ADR-42 Backup by paged export plus an owner-run logical dump.** Decision: P10.1. NDJSON pages and a sha256 manifest, plus `mysqldump` or Dumpling from the Mac with a read-only user. Alternative: one JSON response (exceeds the function body limit) or relying only on TiDB free backups (verify in S2). Trade-off: the owner must download the pages or run the dump.
- **ADR-43 Preview isolated from the Production DB.** Decision: Preview never has the Production DB variable. Alternative: share for convenience (data exposure and accidental writes). Trade-off: previewing on Preview deployments is limited.

## 13. Open questions

P10.1 (paged NDJSON plus an owner logical backup), P10.2 (no paid monitoring, plus the 6-hour health check), P10.3 (TiDB in Docker for migration, concurrency and integration tests; MySQL 8 optional for fast unit runs), P10.4 (default `*.vercel.app` domain): all default pending; see [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). W (expand auto-run, contract SQL in `prisma/manual/`, classifier in the Production build) is also here. WF-10.1 is proposed.

## 14. Part 10 acceptance checklist (for reviewers)

- [ ] Every item here fits free tiers (Vercel Hobby, TiDB free, GitHub free); flag anything that does not.
- [ ] P10-R4, ADR-40: the classifier is the same script in CI and in the Production build, and contract SQL is outside `prisma/migrations`.
- [ ] P10-T1, ADR-43: no path gives Preview the Production DB URL.
- [ ] P10-T2: logs and export are tested for secrets, raw IPs and hashed IPs.
- [ ] Variable names are consistent with Parts 2, 8, 9.
