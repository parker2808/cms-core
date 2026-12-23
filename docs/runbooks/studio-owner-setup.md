# Studio owner setup runbook

Status: owner runbook (PR h-a2). Written 23 Dec 2026 against `main` at b0756c1, which includes the S2h spike checklist (h-a1). The agent wrote this file and runs nothing. The owner runs every step in the Vercel, GitHub and TiDB consoles and in a local shell.

Rules for this file:

- Names only. No value, connection string, hostname, account id or secret goes in this file, a PR, a commit or chat. Keep values in your password manager and in Vercel.
- Each step that touches Vercel, a real database or a deploy needs your approval each time (12 §S2). Free tiers only: Vercel Hobby, TiDB free, GitHub free.
- "Cannot work yet" marks a step whose code or config is not on `main`. Do not try it.

## 1. Order of owner steps

1. Check the plan and the account type. Vercel Hobby is for personal or non-commercial use. A private repository deploys only from a personal account (P10-T8; checklist rows V8 and V9). If unsure, stop and ask.
2. Create the Vercel project. Root Directory: `apps/studio`. Connect this GitHub repository. Production branch: `main`. The build entry is the `vercel-build` script in `apps/studio/package.json` (12 §S2).
3. Create a GitHub OAuth App for sign-in. Authorization callback URL: `<STUDIO_ORIGIN>/api/auth/callback/github` (P2-R60). Auth.js uses `basePath: '/api/auth'` (`apps/studio/src/server/auth/studio-auth-config.ts`), and the GitHub provider there requests scope `read:user`.
4. Create a TiDB Cloud free cluster. Never paste its connection string into the repo or chat. Record the console answers in the spike checklist (`docs/runbooks/studio-s2h-spike-checklist.md`, rows T1 to T10).
5. Paste Production values into Vercel using the names in section 2. Set nothing on Preview except what section 2 allows.
6. Set the branch rule for `main` (section 3).
7. Read section 4 before the first Production build on `main`. That build can migrate the Production database.
8. Deploy only when you approve it. Then check `/api/health` (section 5) and do the first owner sign-in (section 6).

## 2. Environment variable names

"Production" means Vercel Production only. Names come from `docs/plans/studio-v2/10-ha-tang-van-hanh.md` §2 and the `02-auth-va-quyen.md` table. The "Read by" column is the code on `main`.

| Name | Scope | Secret | Read by on main | Rule |
|---|---|---|---|---|
| `AUTH_SECRET` | Production | yes | `auth-env.ts`; `create-studio-auth.ts` throws when it is unset | Random and long. The code checks only that it is set. |
| `AUTH_GITHUB_ID` | Production | no | `auth-env.ts` | OAuth App client id. |
| `AUTH_GITHUB_SECRET` | Production | yes | `auth-env.ts` | OAuth App client secret. |
| `DATABASE_URL` | Production. Preview only if you create a separate preview database | yes | `auth-env.ts`; `app/api/health/route.ts`; `scripts/vercel-build-plan.mjs` (Production build on `main`) | Never copy the Production value to Preview. A Production build on `main` fails before any step when it is missing. |
| `STUDIO_ORIGIN` | Production | no | `auth-env.ts`, passed to the write-origin check (`origin-check.ts`) | One origin, no path. Write requests need an `Origin` equal to it, and fail closed when it is unset (P2-R39). |
| `STUDIO_OWNER_GITHUB_ID` | Production | no | `auth-env.ts` → `sign-in-policy.ts` | Digits only. Any other value is read as unset with no error, so no owner is bootstrapped. |
| `STUDIO_OWNER_RESET` | Production, temporary | no | `auth-env.ts` | Only the exact value `1` counts. Set it for one owner sign-in, then remove it (section 6). |
| `AUDIT_IP_PEPPER_CURRENT` | Production | no | `audit-pepper.ts` | Positive integer that names the `AUDIT_IP_PEPPER_<n>` in use. If it or that version is missing, audit config throws. |
| `AUDIT_IP_PEPPER_<n>` | Production | yes | `audit-pepper.ts` | Hex, even length, at least 32 bytes (64 hex characters). Keep older versions while rotating. |
| `CRON_SECRET` | Production | yes | `cron-auth.ts` | At least 16 characters after trimming. Shorter values fail closed (401). |

Names in the specs that nothing on `main` reads yet:

- `WEBHOOK_KEY_<n>` and `WEBHOOK_KEY_CURRENT`: Part 9, step S9. Do not create them yet.
- `VERCEL_TRUSTED_CLIENT_IP_HEADER`: not an environment name on `main`. `apps/studio/src/server/audit/client-ip.ts` hard-codes `x-vercel-forwarded-for` as a constant. Do not set it.

Set by Vercel, not by you: `VERCEL`, `VERCEL_ENV`, `VERCEL_GIT_COMMIT_REF`, `VERCEL_GIT_COMMIT_SHA`, `NODE_ENV`. The build plan, the health route and the cookie code read them.

Test and tooling names, never set in Vercel. Scripts or tests under `apps/studio` read them on the Mac or in CI: `CI`, `NODE_TEST_CONTEXT`, `FORCE_COLOR`, `TMPDIR`, `PATH`, `LANG`, `STUDIO_TIDB_TEST_URL`, `STUDIO_TIDB_DATABASE`, `STUDIO_TIDB_CONTAINER_NAME`, `TIDB_WAIT_TIMEOUT_MS`, `TIDB_ADMIN_SQL`, `STUDIO_MIGRATE_REPO_ROOT`, `STUDIO_MIGRATE_CHAIN_DRY_RUN`, `DIFF_BASE`, `VERCEL_BUILD_STUB_LOG`, `VERCEL_BUILD_STUB_EXIT`.

Preview rules (P2.8, P10-T1):

- Preview gets none of the names above, except `DATABASE_URL` for a separate preview database if you create one. Never the Production database URL.
- Nothing on `main` enforces this. No code reads `VERCEL_ENV` to block sign-in or a Production URL on Preview. Sign-in stays off on Preview only because `assertAuthRuntimeEnv` throws when `AUTH_*` is missing. The CI check in P10-T1 is not on `main`.

## 3. Branch rule for `main`

Set in GitHub, following 10 §3:

- Require a pull request before merging.
- Require status checks to pass and to be up to date. Required checks: `standalone` (job in `.github/workflows/release-gate.yml`) and `studio-gate-result` (job in `.github/workflows/studio-gate.yml`). Both job keys exist on `main`.
- Block force pushes and branch deletion.
- Require a linear history if merges are squash-only.

GitHub enforces required checks only while the repository is public (10 §3). Check the repository visibility yourself. This runbook cannot read the GitHub settings page, so verify the rule there.

## 4. Migrations on the first Production build

Read this before you link Production to `main`.

- A Production build of `main` runs `scripts/vercel-build-plan.mjs` in this order: the classifier `scripts/check-migrations.mjs` at the repo root, then `pnpm exec prisma migrate deploy`, then `prisma generate` and `next build`. It runs only when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main`. Without `DATABASE_URL` it fails before any step.
- So the first Production build on `main` applies every migration in `prisma/migrations` to the Production database. `main` has one migration today. Decide that you want it before the first deploy. The S3 expand migration needs its own owner approval (12 §S3).
- Preview builds never run migrations.
- `prisma/manual/` does not exist on `main`. The contract-SQL path in 10 §3 cannot run yet, because there is nothing in it.

## 5. After a deploy: health check

Open `<STUDIO_ORIGIN>/api/health`. No login is needed. Source: `apps/studio/src/server/health/health-check.ts`.

- HTTP 200 with `{"ok": true, "version": "<7 characters>", "db": "ok", "migrations": "ok"}`: healthy.
- HTTP 503 with the same keys. `db` is `error`. `migrations` is `pending` when a migration in the code is not applied yet, or `unknown` when the applied list cannot be read. The body carries no error text.
- `version` is the first 7 characters of `VERCEL_GIT_COMMIT_SHA`, or `unknown`. Compare it with the merged commit.
- No scheduled check exists yet. There is no `vercel.json` on `main`, so the cron schedule and the six-hour health workflow are S9 work.

## 6. First owner sign-in and owner recovery

1. Set `STUDIO_OWNER_GITHUB_ID` to your numeric GitHub account id. Do not paste it into chat.
2. Deploy, then sign in with that GitHub account. A sign-in whose id matches becomes the active owner (`sign-in-policy.ts`; P2-R12).
3. Recovery: set `STUDIO_OWNER_RESET=1` in Production, sign in once with the owner account, then remove the variable. In one transaction the reset disables every other owner, deletes their sessions and writes an audit row, `member.owner.reset` (`sign-in-policy.ts`). Vercel applies env changes to the next deployment. That is Vercel behaviour, not checked in code.

## 7. P3009 recovery (failed or half-applied migration)

Owner only. Agents never connect. Source: 10 §3. The Prisma commands were checked with `prisma migrate resolve --help` on the 7.10.1 CLI in this repo.

1. Stop. Do not redeploy the same commit.
2. Read the failed row, read-only: `SELECT * FROM _prisma_migrations WHERE finished_at IS NULL;`. The columns `migration_name`, `finished_at` and `rolled_back_at` are the ones `apps/studio/src/server/db/health-probe.ts` reads. Note the migration name, its logs and its checksum.
3. Do not delete that row as the first step.
4. Fix forward: add a new expand migration under `prisma/migrations` and ship it through the normal PR gate (P10-R3).
5. Run `prisma migrate resolve` only after you have confirmed that the schema matches the recorded migration. From the repo root, with `DATABASE_URL` set in your shell only:
   - `pnpm exec prisma migrate resolve --applied <migration_name>`
   - `pnpm exec prisma migrate resolve --rolled-back <migration_name>`
6. TiDB cannot roll back DDL. Do not undo a table change by hand.
7. Check `/api/health` (section 5).

## 8. Rollback

| Layer | Rollback | Status on `main` |
|---|---|---|
| Code | Promote the previous Vercel deployment in the dashboard (P10-R25). | Dashboard action. Not checked in code. |
| Database schema | No DDL rollback on TiDB. Expand-only migrations let the previous code run on the newer schema. Fix forward (section 7). | `scripts/check-migrations.mjs` blocks DROP, RENAME, TRUNCATE, DELETE and UPDATE in migrations. |
| Channel (release) | Roll back the channel first, one action (P10-R24, Part 8). | Cannot work yet. No channel or release code on `main` (S5 and later). |
| Leaked secret | Revoke or rotate (P10-R26). To rotate `AUDIT_IP_PEPPER_<n>`, add a new version, set `AUDIT_IP_PEPPER_CURRENT` to it, and keep the old version. | Pepper rotation works in code (`audit-pepper.ts`). The effect of rotating `AUTH_SECRET` on sessions is not verified (P2-R27 says verify in S2). |

## 9. Returning spike results

- Fill the rows of `docs/runbooks/studio-s2h-spike-checklist.md`. Return the filled table to the agent, or record it in `PROJECT_CONTEXT.md` section 7 in PR h-c (checklist owner step 3).
- A failed row stops S2h. The agent asks you before it continues (checklist header; 12 §S2).
- Never paste a secret, connection string, hostname or account id into the checklist.

## 10. Cannot work yet on `main`

- Vercel cron schedule and `vercel.json`: S9. The daily housekeeping route exists (`apps/studio/app/api/cron/housekeeping/route.ts`), but nothing calls it.
- Six-hour health workflow (P10-R22): S9.
- `WEBHOOK_KEY_<n>` and `WEBHOOK_KEY_CURRENT`: Part 9, S9.
- Client IP header check (P2-R54, checklist row I1): `getClientIp` has no production caller, so no `AuditIp` row is written yet.
- Preview sign-in-off check (P10-T1, P2-T9): not in code. See section 2.
- Serverless HTTP database adapter: deferred by the S2h design. The TCP adapter stays.
