# Studio S2h run sheet

Status: run sheet (PR P6), revised 24 Dec 2026 after review of `9bea76d`, against `origin/main` at `2d725d3`. The agent wrote this file and ran nothing against any cloud. Every step marked **OWNER** is run by the owner, with approval each time (12 §S2). Results go in `docs/runbooks/studio-s2h-spike-checklist.md`, never in this file.

## Rules

- Names only. No value, URL, host, account id, email or secret goes in this file, a PR, a commit or chat.
- Type every database URL at the hidden prompt (step 5.2). Never put it on a command line or in a file.
- Run the steps in number order. Every prerequisite is an earlier step. Each checklist row ID is covered by exactly one step; V1 is BLOCKED (step 12); V2 and V3 are not measured.
- `docs/runbooks/studio-owner-setup.md` governs every Vercel, GitHub and TiDB Cloud action and the env var names. It is cited here as "setup §N". This sheet adds the migration and approval gates.
- Database names: `spike_s2h_run1` (then `spike_s2h_run2`, and so on) for the cloud probes, `spike_s2h_rehearsal1` for the loopback rehearsal, and `spike_s2h_other` only as a name that must not match.
- Which client: TiDB Cloud and Production SQL run in the TiDB Cloud console SQL editor, or another MySQL client you already use. The `node --input-type=module -e` lines are for the loopback rehearsal only.
- Every `cd` below is `cd "$(git rev-parse --show-toplevel)/apps/studio"`. Repeating it is safe.
- Record only the observed value and the date in the checklist.

## 1. Local setup (no cloud)

```bash
pnpm install --frozen-lockfile
cd "$(git rev-parse --show-toplevel)/apps/studio"
node scripts/spike-tidb.mjs --help
```

Expected: the usage text, exit 0. The `spike:tidb` script in `apps/studio/package.json` runs the same file; this sheet uses the direct form so the flags match `--help`.

Walked: yes (help output matched; install ran with the frozen lockfile).

## 2. Rehearsal on a loopback container (optional, no cloud)

Run steps 5.2 to 5.4 and 6 here first. The container listens on loopback only and holds dummy values.

```bash
docker run -d --name s2h-rehearsal -p "127.0.0.1:0:4000" pingcap/tidb:v8.5.8@sha256:df168c764bf2dfdb166dc37a5c3b0e210d29d5f3ab2d33317fd0fdf7b32037f5
docker port s2h-rehearsal 4000/tcp
```

Replace `<PORT>` with the port `docker port` printed, then create the rehearsal database:

```bash
cd "$(git rev-parse --show-toplevel)/apps/studio"
node --input-type=module -e "const m=(await import('mariadb')).default; const c=await m.createConnection({host:'127.0.0.1',port:<PORT>,user:'root'}); await c.query('CREATE DATABASE spike_s2h_rehearsal1'); await c.end();"
```

The rehearsal URL is `mysql://root@127.0.0.1:<PORT>/spike_s2h_rehearsal1`. Walked: yes, on a loopback container started with the same `docker run` line as CI (`.github/workflows/studio-gate.yml`). Cleanup: `docker rm -f s2h-rehearsal`.

## 3. OWNER: decisions and approvals before any cloud action

- **Plan and account type (V8, V9):** record both in the checklist before you create anything. Hobby is for personal or non-commercial use only (setup §1, step 1). Private-repo deploy from an organization account is not in the docs; check it yourself.
- **Approvals, in writing, before step 4:** the Vercel project and the GitHub connection; the first Production deploy; every migration listed in step 4.2.

Walked: not applicable (decisions only).

## 4. OWNER: Vercel project, TiDB Cloud, env values and first deploy

Follow setup §1 in order (steps 2 to 8), with setup §2, §3 and §4. Do not connect the repository until 4.1 and 4.2 are read and approved.

**4.1 Connecting the repository starts a Production build.** Connecting the project, or any push to `main`, is a Production deployment (setup §1, step 8). With `DATABASE_URL` set for Production, that build runs `prisma migrate deploy` before `next build` (setup §4). Connect only when every Production value in 4.3 is set and the deploy is approved.

**4.2 Every migration in `prisma/migrations` is applied on the first Production build.** The build runs `prisma migrate deploy`, which applies each migration in that folder that is not yet applied. The migrations on `main`, and the owner approval each one needs, are listed in the owner setup runbook section 4 (`docs/runbooks/studio-owner-setup.md`). Approve every listed migration in writing before step 4. The build does not run for Preview.

**4.3 Production env values** (names from setup §2; values only in Vercel): `AUTH_SECRET`, `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`, `DATABASE_URL`, `STUDIO_ORIGIN`, `STUDIO_OWNER_GITHUB_ID`, `AUDIT_IP_PEPPER_CURRENT`, `AUDIT_IP_PEPPER_<n>`, `CRON_SECRET` (at least 16 characters). Set `STUDIO_OWNER_GITHUB_ID` before the first sign-in: the owner's Member row (`role` `owner`, `status` `active`) is created at that sign-in (`apps/studio/src/server/auth/sign-in-policy.ts`).

**4.4 Preview gets no auth or audit values.** Preview gets no `AUTH_*`, `STUDIO_*`, `AUDIT_*` or `CRON_SECRET` value. If you create a Preview database, its `DATABASE_URL` is a separate database, never the Production URL (setup §2).

**4.5 OAuth App and TiDB Cloud cluster** (setup §1, steps 3 and 4). Never paste a connection string or callback host into chat or a file.

**4.6 Branch rule** for `main` (setup §3).

**4.7 First Production deploy.** Approve it, then check `/api/health` (setup §5).

Walked: not applicable (console and Vercel steps).

## 5. OWNER: throwaway probes: T4, T5, T6, T7, T8 and P2 (writes to `spike_` only)

**5.1 Create the database** in the TiDB Cloud console SQL editor:

```sql
CREATE DATABASE spike_s2h_run1;
```

**5.2 Set the URL without echoing it:**

```bash
cd "$(git rev-parse --show-toplevel)/apps/studio"
printf 'Paste SPIKE_DATABASE_URL (input hidden): '
read -rs SPIKE_DATABASE_URL
echo
export SPIKE_DATABASE_URL
```

The URL is `mysql://<user>:<password>@<host>:<port>/spike_s2h_run1`, with no query string (the CLI refuses one). Percent-encode the user and password: `%40` for `@`, `%3A` for `:`, `%2F` for `/`, `%25` for `%`. The CLI decodes them. A raw `@` or `/` in a password makes the URL invalid (`URL_INVALID`). TLS with certificate checks is on for every host except `localhost`, `127.0.0.1` and `[::1]`. The TiDB Cloud TLS path is unverified until the Preview health check in step 9 passes.

Walked: yes, on the loopback container: an encoded-password URL ran the probes, a raw-password URL returned `URL_INVALID`, and the variable was cleared after both. The value came from a process substitution; the interactive paste and zsh were not walked.

**5.3 Refusals** (no connection is opened):

```bash
cd "$(git rev-parse --show-toplevel)/apps/studio"
node scripts/spike-tidb.mjs throwaway
node scripts/spike-tidb.mjs throwaway --confirm-database spike_s2h_other
```

Expected: `FAILED: CONFIRM_DATABASE_INVALID` for the first (no flag) and `FAILED: DATABASE_MISMATCH_URL` for the second, each with exit 1. Walked: yes, both codes on the loopback container. The query-string refusal (`URL_QUERY_REJECTED`) and the non-`spike_` name refusal were walked as well.

**5.4 Run the probes, then clear the variable.** The block clears the URL on success and on failure:

```bash
cd "$(git rev-parse --show-toplevel)/apps/studio"
node scripts/spike-tidb.mjs throwaway --confirm-database spike_s2h_run1
probe_exit=$?
unset SPIKE_DATABASE_URL
echo "exit=$probe_exit"
```

The output is a header row (`id`, `observed`, `date`) and one row per probe. Pass rules:

- **T4:** `observed` is `"pessimistic"`.
- **T5:** `committedRows` is 200. The probe reports payload bytes, not the engine transaction size; say so in the checklist.
- **T6 and T7:** `"equal":true` for both sizes.
- **T8:** an error code for the foreign-key violation. On the loopback container the code was `ER_NO_REFERENCED_ROW_2`.
- **P2:** `afterCommit` is 1 and `afterRollback` is 1.

Copy each row's `id`, `observed` and `date` into the checklist. On `FAILED: <CODE>`, stop and record the code. `DATABASE_NOT_EMPTY` means step 6 runs first; the next attempt uses a new name (`spike_s2h_run2`) from 5.1. Any other code: stop and ask the owner (checklist header).

Walked: yes, all six probes passed on the loopback container, and `DATABASE_NOT_EMPTY` was walked with a leftover table. Cloud behaviour is not walked.

## 6. OWNER: cleanup, drop the spike database (SQL editor)

**6.1 Check the database name.** Run these two lines in one session:

```sql
USE spike_s2h_run1;
SELECT DATABASE();
```

`SELECT DATABASE()` must print exactly `spike_s2h_run1`. A new connection has no selected database and returns NULL, which is why `USE` comes first. On any other result, stop and run nothing further.

**6.2 Drop it** (only after 6.1 matched, in its own block):

```sql
DROP DATABASE spike_s2h_run1;
SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = 'spike_s2h_run1';
```

Expected: the `SELECT` returns no rows. Walked: yes, on the loopback container: the `USE`, the name check, then the `DROP` in a separate block, and the second `SELECT` returned no rows.

## 7. OWNER: reads on the cluster (read-only)

- **T1, T2 and T10 (console pages):** T1 storage against 5 GiB; T2 request units against 50 million per month; T10 whether automatic backups are on. Record what the console shows.
- **T3 (during one request to the deployed app, after step 4):** start one request, then run in the SQL editor:

  ```sql
  SELECT COUNT(*) AS n FROM information_schema.processlist;
  ```

  Pass: under 400. Visibility depends on the privileges of the user running it. If the count shows only the editor's own connection, record that and treat T3 as not measured.
- **T9 (as the app user, read-only):** `SHOW GRANTS;`. Record the privileges only, with user and host replaced by `<redacted>`. Do not paste the grant text.

Walked: the processlist count and `SHOW GRANTS` ran on the loopback container. The console pages and the app user were not walked.

## 8. OWNER: Production sign-in and the Session row (P3, read-only)

**8.1 Sign in** to Production as the owner (setup §6). Keep this browser session; step 10 uses it.

**8.2 Select the Production database and check it:**

```sql
USE <PRODUCTION_DB>;
SELECT DATABASE();
```

`<PRODUCTION_DB>` is the database named in the path of `DATABASE_URL`. Type it; do not paste it here. `SELECT DATABASE()` must print that name, else stop.

**8.3 Read the shape of one owner session** (the query prints lengths and flags, never a token):

```sql
SELECT LENGTH(s.tokenHash) AS len, s.tokenHash REGEXP '^[0-9a-f]{64}$' AS hex64
FROM Session s
JOIN Member m ON m.userId = s.userId
WHERE m.role = 'owner' AND m.status = 'active'
ORDER BY s.createdAt DESC
LIMIT 1;
```

Pass: `len` is 64 and `hex64` is 1. The stored value is a sha256 digest (`apps/studio/src/server/auth/token-hash.ts`). Also confirm that the stored value differs from the session cookie, comparing in the browser devtools. Copy neither value.

Walked: yes, the `USE` and name check, the owner Member join, and the owner's newest session selection on scratch tables with dummy values (`len` 64, `hex64` 1, the owner's session picked over a newer member session). The real Session table and sign-in were not walked.

## 9. OWNER: Preview health and Vercel checks (P1, V4 to V7)

**9.1 P1: Preview health.** Create a separate Preview database, never the Production URL (step 4.4). Push a branch to get a Preview deploy, then open `<preview origin>/api/health`. Pass: the body has `"db": "ok"`. An unmigrated Preview database returns HTTP 503 with `"db": "ok"` and `migrations` not `ok`, because Preview builds never run migrations (setup §5). That passes P1 on the `db` key only. Record the status code and the `migrations` value with the result.

**9.2 V4 to V7 (after the first Production deploy):** V4 build duration from the deployment build log; V5 the usage page for deploys and invocations; V6 the runtime log window (used in I1.6); V7 one WAF rate-limit rule on one route, then the rule count. These are dashboard pages with no script. Creating the WAF rule is a write and needs approval.

Walked: not applicable (needs a deployed Preview and Production).

## 10. OWNER: I1, IP header on Production (writes)

Preconditions: the Production deploy includes S2x-B1 to B3 (#104 to #106), and you accept the `AuditLog` and `AuditIp` writes this procedure makes (checklist, I1 procedure).

**I1.1 Load the page.** Use the session from step 8.1 and load the Studio page once. A GET bootstrap writes a `csrf.refresh` row only when the csrf cookie is missing or does not match the session. Any such row is written before the start time below, so it is excluded.

**I1.2 Select the database, the actor and the start time:**

```sql
USE <PRODUCTION_DB>;
SELECT DATABASE();
SELECT id FROM Member WHERE role = 'owner' AND status = 'active';
SELECT UTC_TIMESTAMP(3) AS start_utc;
```

`SELECT DATABASE()` must print the same name as in step 8.2. The `Member` query must return exactly one row: that `id` is the actor id, the same value AuditLog stores as `actorId` (`session.actor.memberId`). Zero rows or more than one: stop and ask the owner. Take `start_utc` now. Put the actor id and the start time into I1.4 in the editor. Write them into no file.

**I1.3 Control, then spoof.** Immediately after I1.2, run these two lines in the browser console on the Production Studio page. Each should print `200`:

```js
await fetch('/api/studio/session/csrf', { method: 'POST' }).then((r) => r.status)
await fetch('/api/studio/session/csrf', { method: 'POST', headers: { 'x-vercel-forwarded-for': '198.51.100.23' } }).then((r) => r.status)
```

The spoofed address is in the documentation range, so no real IP is involved. Make no more than these two calls in one 15-minute window.

**I1.4 Verdict.** In the same editor session, after I1.3:

```sql
WITH r AS (
  SELECT l.id, l.at, ip.auditId AS ip_id, ip.ipHmac, ip.keyVer,
         ROW_NUMBER() OVER (ORDER BY l.at, l.id) AS rn
  FROM AuditLog l
  LEFT JOIN AuditIp ip ON ip.auditId = l.id
  WHERE l.action = 'csrf.refresh'
    AND l.actorId = '<ACTOR_ID>'
    AND l.at >= '<START_UTC>'
)
SELECT
  COUNT(*) = 2 AS two_rows,
  COALESCE(MAX(CASE WHEN rn = 1 THEN ip_id END) IS NOT NULL, 0) AS first_has_ip,
  COALESCE(MAX(CASE WHEN rn = 2 THEN ip_id END) IS NOT NULL, 0) AS second_has_ip,
  COALESCE(MAX(CASE WHEN rn = 1 THEN ipHmac END) = MAX(CASE WHEN rn = 2 THEN ipHmac END), 0) AS hmac_equal,
  COALESCE(MAX(CASE WHEN rn = 1 THEN keyVer END) = MAX(CASE WHEN rn = 2 THEN keyVer END), 0) AS keyver_equal
FROM r;
```

Replace `<ACTOR_ID>` and `<START_UTC>` with the values from I1.2. Row 1 is the older row, so it is the control. The query returns five numbers and no HMAC.

**I1.5 Outcome, from the five numbers:**

- **(a) pass:** all five are 1. The header was overwritten. Record I1 as passed.
- **(b) stop:** `two_rows` 1, `first_has_ip` 1, `second_has_ip` 1, `hmac_equal` 0 and `keyver_equal` 1. The header was not overwritten. Stop and ask the owner. Treat every `AuditIp` row as untrusted.
- **(c) stop:** `two_rows` 1, `first_has_ip` 1, `second_has_ip` 0. The header reached the function as a comma-separated list. Not a pass. Stop and ask the owner.
- **(d):** anything else, including HMACs that differ while the key versions also differ. Not an I1 result. Go to I1.6.

**I1.6 Outcome (d).** In the runtime logs, within the log window from step 9.2, search for `audit.ip.skipped` with code `pepper_unavailable`.

- Present: fix the Production pepper (setup §2), wait for a new 15-minute csrf window, and repeat from I1.2 with a new start time. A repeat inside the same window spends the budget again.
- Absent: stop. Leave the pepper alone, record I1 as not passed, and ask the owner.

Walked: the verdict SQL and the `USE`, `Member` and start-time SQL, on a loopback database with the `AuditLog` and `AuditIp` column names from `prisma/schema.prisma` (hand-written DDL, not the migration). Nine cases gave the expected numbers: pass (pre-start row excluded); HMAC differs with key version equal (b); HMAC and key version both differ (d); spoof without `AuditIp` (c); one row, three rows, key version differs, only pre-start rows, and no rows (d). The browser steps, Production and the logs were not walked.

## 11. OWNER: P4 decision (records only)

Record "deferred, not passed" for the serverless HTTP driver: the design keeps TCP (`@prisma/adapter-mariadb`). No command and no Vercel or TiDB step.

## 12. Blocked (not run)

- **V1:** BLOCKED, not run. The publish route is on `main` (`POST /api/studio/releases`, PR #207; its `maxDuration` is 60 s). Two steps are missing: a Preview build never runs migrations, and no step seeds 200 synthetic items. Record V1 as blocked until both exist. No command is given here.
- **V2 and V3:** not measured. P4 was cut in the design (Revision 1), so no synthetic route ships. Documented limits only.

## 13. OWNER: return the results

Fill the checklist rows with the observed value and the date. A failed row stops S2h, and the agent asks the owner before anything else runs. Never paste a secret, connection string, hostname or account id into the checklist.
