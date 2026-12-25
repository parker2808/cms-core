# Studio owner setup runbook

Status: owner runbook (PR h-a2). Written 23 Dec 2026 against `main` at b0756c1, which includes the S2h spike checklist (h-a1). The agent wrote this file and runs nothing. The owner runs every step in the Vercel, GitHub and TiDB consoles and in a local shell.

Rules for this file:

- Names only. No value, connection string, hostname, account id or secret goes in this file, a PR, a commit or chat. Keep values in your password manager and in Vercel.
- Each step that touches Vercel, a real database or a deploy needs your approval each time (12 §S2). Free tiers only: Vercel Hobby, TiDB free, GitHub free.
- "Cannot work yet" marks a step whose code or config is not on `main`. Do not try it.

## 1. Order of owner steps

1. Check the plan and the account type. Vercel Hobby is for personal or non-commercial use. A private repository deploys only from a personal account (P10-T8; checklist rows V8 and V9). If unsure, stop and ask.
2. Create the Vercel project. Root Directory: `apps/studio`. Connect this GitHub repository. Production branch: `main`. The build entry is the `vercel-build` script in `apps/studio/package.json` (12 §S2). Connecting the repository can start a first deploy (step 8).
3. Create a GitHub OAuth App for sign-in. Authorization callback URL: `<STUDIO_ORIGIN>/api/auth/callback/github` (P2-R60). Auth.js uses `basePath: '/api/auth'` (`apps/studio/src/server/auth/studio-auth-config.ts`), and the GitHub provider there requests scope `read:user`.
4. Create a TiDB Cloud free cluster. Never paste its connection string into the repo or chat. Record the console answers in the spike checklist (`docs/runbooks/studio-s2h-spike-checklist.md`, rows T1 to T10).
5. Paste Production values into Vercel using the names in section 2. Set nothing on Preview except what section 2 allows.
6. Set the branch rule for `main` (section 3).
7. Read section 4 before the first Production build on `main`. That build can migrate the Production database.
8. Nothing in this runbook or in the code asks for approval before a deploy. Vercel makes the first deployment of a new project a production deployment, even on import, and each later push to `main` a production deployment (Vercel environments docs). With `DATABASE_URL` set for Production, each such build runs `prisma migrate deploy` (section 4). So decide that you approve the deploy before you connect the repository or push to `main`. Then check `/api/health` (section 5) and do the first owner sign-in (section 6).

## 2. Environment variable names

"Production" means Vercel Production only. Names come from `docs/plans/studio-v2/10-ha-tang-van-hanh.md` §2 and the `02-auth-va-quyen.md` table. The "Read by" column is the code on `main`.

| Name | Scope | Secret | Read by on main | Rule |
|---|---|---|---|---|
| `AUTH_SECRET` | Production | yes | `auth-env.ts`; `create-studio-auth.ts` throws when it is unset | Random and long. The code checks only that it is set. |
| `AUTH_GITHUB_ID` | Production | no | `auth-env.ts` | OAuth App client id. |
| `AUTH_GITHUB_SECRET` | Production | yes | `auth-env.ts` | OAuth App client secret. |
| `DATABASE_URL` | Production. Preview only if you create a separate preview database | yes | `auth-env.ts`; `app/api/health/route.ts`; `scripts/vercel-build-plan.mjs` (Production build on `main`) | Never copy the Production value to Preview. A Production build on `main` fails before any step when it is missing, or when it is a non-local URL without `sslaccept=strict`. |
| `STUDIO_ORIGIN` | Production | no | `auth-env.ts`, passed to the write-origin check (`origin-check.ts`) | One origin, no path. Write requests need an `Origin` equal to it, and fail closed when it is unset (P2-R39). |
| `STUDIO_OWNER_GITHUB_ID` | Production | no | `auth-env.ts` → `sign-in-policy.ts` | Digits only. Any other value is read as unset with no error, so no owner is bootstrapped. |
| `STUDIO_OWNER_RESET` | Production, temporary | no | `auth-env.ts` | Only the exact value `1` counts. Set it for one owner sign-in, then remove it (section 6). Setting and removing each need a redeploy. Left set, it runs the reset on every owner sign-in. |
| `AUDIT_IP_PEPPER_CURRENT` | Production | no | `audit-pepper.ts` | Positive integer that names the `AUDIT_IP_PEPPER_<n>` in use. If it or that version is missing or invalid, the `AuditLog` row is still written, `AuditIp` is skipped, and one `audit.ip.skipped` warning is logged (spec silent; fail-soft choice pending owner confirmation). |
| `AUDIT_IP_PEPPER_<n>` | Production | yes | `audit-pepper.ts` | Hex, even length, at least 32 bytes (64 hex characters). Keep older versions while rotating. An invalid older `AUDIT_IP_PEPPER_<n>` also makes every `AuditIp` write be skipped (the loader decodes all versions in one pass), even when `AUDIT_IP_PEPPER_CURRENT` is valid; the `AuditLog` row is still written and one `audit.ip.skipped` warning is logged. |
| `CRON_SECRET` | Production | yes | `cron-auth.ts` | At least 16 characters after trimming. Shorter values fail closed (401). |

Names in the specs that nothing on `main` reads yet:

- `WEBHOOK_KEY_<n>` and `WEBHOOK_KEY_CURRENT`: Part 9, step S9. Do not create them yet.
- `VERCEL_TRUSTED_CLIENT_IP_HEADER`: not an environment name on `main`. `apps/studio/src/server/audit/client-ip.ts` hard-codes `x-vercel-forwarded-for` as a constant. Do not set it.

Set by Vercel, not by you: `VERCEL`, `VERCEL_ENV`, `VERCEL_GIT_COMMIT_REF`, `VERCEL_GIT_COMMIT_SHA`, `NODE_ENV`. The build plan, the health route and the cookie code read them.

Test and tooling names, never set in Vercel. Scripts or tests under `apps/studio` read them on the Mac or in CI: `CI`, `NODE_TEST_CONTEXT`, `FORCE_COLOR`, `TMPDIR`, `PATH`, `LANG`, `STUDIO_TIDB_TEST_URL`, `STUDIO_TIDB_DATABASE`, `STUDIO_TIDB_CONTAINER_NAME`, `TIDB_WAIT_TIMEOUT_MS`, `TIDB_ADMIN_SQL`, `STUDIO_MIGRATE_REPO_ROOT`, `STUDIO_MIGRATE_CHAIN_DRY_RUN`, `DIFF_BASE`, `VERCEL_BUILD_STUB_LOG`, `VERCEL_BUILD_STUB_EXIT`.

`DATABASE_URL` TLS format: a non-local host (anything except `localhost`, `127.0.0.1` and `::1`) must have exactly one `sslaccept=strict` in its query string, for example a `mysql://` URL with the host, port and database name and `?sslaccept=strict` at the end (user and password as usual, set only in Vercel). The app then connects with TLS, verifies the server certificate against the publicly trusted root CAs in Node, and checks it against the URL host. Other URL parameters are ignored for a non-local host. Loopback URLs keep the plain form and reject `host` and `socketPath` parameters. The Production build refuses a non-local URL without `sslaccept=strict` before any step, and `/api/health` reports 503 for it. `ssl=true` alone is not enough: it leaves the Prisma CLI in plaintext. Manual `prisma db execute` and `prisma migrate resolve` commands need `sslaccept=strict` too. The TiDB Cloud connection itself is still **unverified** until the S2h spike; `sslcert` is not needed for Starter but is not tested against a real cluster.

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

- A Production build of `main` runs `apps/studio/scripts/vercel-build-plan.mjs` in this order: the classifier `scripts/check-migrations.mjs` at the repo root, then `pnpm exec prisma migrate deploy`, then `prisma generate` and `next build`. It runs only when `VERCEL_ENV=production` and `VERCEL_GIT_COMMIT_REF=main`. Without `DATABASE_URL`, or with a non-local URL that lacks `sslaccept=strict`, it fails before any step.
- So the first Production build on `main` applies every migration in `prisma/migrations` to the Production database. `prisma/migrations` holds four migrations on `main` (checked 25 Dec 2026, after PR #213): `20261210000000_s2d_auth_ops_initial`, `20261223000000_s3b_project_channel`, `20261224000000_s4_draft` and `20261225000000_s5_release` (the S5 publish tables, merged in PR #196). Once the S6 P2 PR is merged it holds five, adding `20261226000000_s6_delivery` (the delivery tables `DeliveryToken`, `ProjectWebhook` and `Outbox`, S6 design §2; CREATE TABLE only). Nothing is deployed, so these migrations have not run. The owner approves S4, S5 and S6 before Production is linked to `main`; the Production build then runs them. The S3b migration is the S3 expand migration (12 §S3), the S4 one creates the `Draft` table (12 §S4) and the S5 one creates the publish tables (12 §S5) and the S6 one creates the delivery tables (S6 design §2). Each needs its own owner approval. Decide that you want every listed migration before the first deploy.
- Preview builds never run migrations.
- `prisma/manual/` does not exist on `main`. The contract-SQL path in 10 §3 cannot run yet, because there is nothing in it.

## 5. After a deploy: health check

Open `<STUDIO_ORIGIN>/api/health`. No login is needed. Source: `apps/studio/src/server/health/health-check.ts`.

- HTTP 200 with `{"ok": true, "version": "<7 characters>", "db": "ok", "migrations": "ok"}`: healthy.
- HTTP 503 with the same keys, in two cases. (a) `db` is `error` when the ping fails or times out; `migrations` is then `unknown`. (b) `db` is `ok` while `migrations` is `pending` (a migration in the code is not applied yet) or `unknown` (the applied list cannot be read or times out). A 503 with `db: ok` is therefore a migration problem, not a database one. The body carries no error text.
- `version` is the first 7 characters of `VERCEL_GIT_COMMIT_SHA`, or `unknown`. Compare it with the merged commit.
- No scheduled check exists yet. There is no `vercel.json` on `main`, so the cron schedule and the six-hour health workflow are S9 work.

## 6. First owner sign-in and owner recovery

1. Set `STUDIO_OWNER_GITHUB_ID` to your numeric GitHub account id. Do not paste it into chat.
2. Deploy, then sign in with that GitHub account. A sign-in whose id matches becomes the active owner (`sign-in-policy.ts`; P2-R12).
3. Recovery: set `STUDIO_OWNER_RESET=1` in Production, redeploy, sign in once with the owner account on that deployment, then remove the variable and redeploy again. In one transaction the reset disables every other owner, deletes their sessions and writes an audit row, `member.owner.reset` (`sign-in-policy.ts`). Vercel applies a variable change only to new deployments; existing deployments keep their original values (Vercel environment variables docs). Leaving the variable set does not stop after the first sign-in: `sign-in-policy.ts` runs the reset on every sign-in by the owner id while the flag is `1`, so each one disables any other owner, deletes their sessions and writes another `member.owner.reset` audit row.

## 7. P3009 recovery (failed or half-applied migration)

Owner only. Agents never connect. Sources: 10 §3; Prisma's failed-migration guide, read 23 Dec 2026 (https://www.prisma.io/docs/orm/prisma-migrate/workflows/patching-and-hotfixing); Prisma CLI reference for `migrate resolve` (https://www.prisma.io/docs/orm/reference/prisma-cli-reference). What goes beyond 10 §3 is listed after the steps.

1. Stop. Do not redeploy the same commit. Do not push or merge anything to `main` while a failed row is open. Each push to `main` is a Production build that runs `prisma migrate deploy` (section 4). Prisma's guide says further `migrate deploy` runs are impossible until the failed migration is recovered.
2. Read the open rows, read-only:

   ```sql
   SELECT * FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;
   ```

   Note each `migration_name`, its logs and its checksum. `apps/studio/src/server/db/health-probe.ts` filters on the same two columns.
3. Export before any choice. Before a manual schema statement and before any `resolve` flag, take a full logical dump (10 §7: `mysqldump` or Dumpling from the Mac, with a read-only user) and confirm the file exists and is not empty. The Studio paged export is not enough on its own: 10 §7 says it leaves out tokens, secrets, sessions and hashed IPs. Never delete the failed row at any step.
4. Compare the live schema with the failed `migration.sql`, read-only, and pick one case. Do not use `--applied` unless every statement is in the schema.
   - **Case A: every statement is in the schema.** Go to step 5 with `--applied`.
   - **Case B: no statement is in the schema.** Run no manual DDL. Go to step 5 with `--rolled-back`, then step 6.
   - **Case C: some statements are in the schema.** Preferred: after the export, run the missing statements by hand (for example with `prisma db execute`, as 10 §3 does for contract SQL), each exactly as written in the failed `migration.sql`. Then go to step 5 with `--applied`. Alternative, an owner decision not in 10 §3: after the export, and after you have checked that the partial objects hold no data you need, remove those objects. Then go to step 5 with `--rolled-back`, then step 6.
5. Run one `resolve` flag, from the repo root, with `DATABASE_URL` set in your shell only. A non-local URL needs `sslaccept=strict` here too (see the `DATABASE_URL` TLS format note above). `migrate resolve` works only on a failed migration, and one of the two flags is required:
   - `pnpm exec prisma migrate resolve --applied <migration_name>`
   - `pnpm exec prisma migrate resolve --rolled-back <migration_name>`
6. After `--rolled-back`: fix the cause before any re-run. The failed `migration.sql` stays in `prisma/migrations`. It is pending again, so the next `migrate deploy` (a redeploy, or the next push to `main`) runs it again. Prisma's guide does not state the order against newer migrations, but it says further deploys are impossible until the failed migration is recovered, so newer migrations wait for it. A new follow-up migration cannot repair a migration that fails on re-run: if the same SQL fails again, the deploy stops and no follow-up migration applies.
   - Cause outside the SQL (connection, timeout, a platform limit): fix that, then redeploy and check `/api/health` (section 5).
   - Cause in the SQL: confirm that the schema is back to its state before the migration (Case B, or the Case C alternative after removal) and that the same SQL did not succeed in any other database (Preview, dev or test). If it succeeded anywhere else, stop and decide with the owner. Correct the failed `migration.sql` through a normal PR under the gates and approvals of COMMON_RULES §3. Editing a failed migration is an owner decision (see below). The merge's Production build then runs `migrate deploy` and applies it.
7. After `--applied`: fix forward. Prisma then treats the migration as applied. If the schema still needs a change, add a new expand migration under `prisma/migrations` through the normal PR gate (COMMON_RULES §3). The next Production build of `main` applies it. It cannot apply while a failed row is open.
8. TiDB cannot roll back DDL. Do not undo a table change by hand, except the owner decision in step 4, Case C alternative.
9. Check `/api/health` (section 5).

What goes beyond 10 §3. 10 §3 says the owner runs the P3009 steps; the owner does not delete the failed row as the first step; fix forward with a new expand migration, or run `prisma migrate resolve` only after the owner has confirmed the schema matches the recorded migration; do not roll back DDL on TiDB. 10 §3 (P10-R4) says contract SQL in `prisma/manual/` is applied with `prisma db execute`, then `prisma migrate resolve --applied`, after an export. 10 §3 does not mention `--rolled-back`.

This section adds:

- The `--rolled-back` path: Case B, the Case C alternative, the fix-the-cause rule and the re-run rule in step 6.
- An export before any choice, including `resolve`. 10 §3 requires an export for contract SQL only.
- No push or merge to `main` while a failed row is open, and no deletion of the failed row at any step.
- Editing a failed `migration.sql` is an owner decision. Prisma's guide allows it (for example `CREATE TABLE ... IF NOT EXISTS` to skip completed steps, with the change copied back to source control). 10 §3 does not cover it.
- The Case C alternative, removing partial objects, is an owner decision. 10 §3 does not cover it.
- The query adds `rolled_back_at IS NULL`.
- Prisma's guide does not state the order of a rolled-back migration against newer ones. Step 6 follows from its statement that further deploys are impossible until recovery.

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
- Client IP header check (P2-R54, checklist row I1): the header name is unverified until the owner runs row I1 on Production (checklist, I1 procedure). Production callers now pass the client IP for sign-in events, `csrf.reject` and `csrf.refresh` (S2x-B2 and B3). `AuditIp` rows are written only when the Production pepper is valid; treat them as untrusted until I1 passes. The member disable and enable actions (S2g PR10) pass the client IP and request id to `setMemberStatus`, so their audit rows get an `AuditIp` row when the Production pepper is valid. The member removal writer (`removeMember`) has no production caller and stays unwired.
- Preview sign-in-off check (P10-T1, P2-T9): not in code. See section 2.
- Serverless HTTP database adapter: deferred by the S2h design. The TCP adapter stays.
