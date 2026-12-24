# Studio S2h run sheet

Status: run sheet (PR P6), written 24 Dec 2026 against `main` at `dd74c12`. The agent wrote this file and ran nothing against any cloud. Every step marked **OWNER** is run by the owner, with approval each time (12 §S2). Results go in `docs/runbooks/studio-s2h-spike-checklist.md`, never in this file.

## Rules

- Names only. No value, URL, host, account id, email or secret goes in this file, a PR, a commit or chat. Type a database URL at the hidden prompt in step 5.2, never on a command line.
- Run the steps in number order. Each checklist row ID is covered by exactly one step. V1, V2 and V3 are listed as blocked in step 9.
- The owner setup runbook, `docs/runbooks/studio-owner-setup.md` (sections 1 and 2), governs every Vercel, GitHub and TiDB Cloud step and the env var names. This sheet does not repeat them.
- Record only the observed value and the date in the checklist. Do not paste a row output with a URL, host or account id.

## 1. Local setup (no cloud)

```bash
pnpm install --frozen-lockfile
cd apps/studio
node scripts/spike-tidb.mjs --help
```

Expected: the usage text, exit 0. The `spike:tidb` script in `apps/studio/package.json` runs the same file; this sheet uses the direct form so the flags match `--help`.

Walked: yes (help output matched; install ran with the frozen lockfile).

## 2. Rehearsal on a disposable loopback container (optional, no cloud)

Run steps 3, 5 and 6 here first with dummy values. Remove the container afterwards.

```bash
docker run -d --name s2h-rehearsal -p "127.0.0.1:0:4000" pingcap/tidb:v8.5.8@sha256:df168c764bf2dfdb166dc37a5c3b0e210d29d5f3ab2d33317fd0fdf7b32037f5
docker port s2h-rehearsal 4000/tcp
```

Use the loopback port printed by `docker port` as `<PORT>`. Create the rehearsal database (the image has no mysql client, so this uses the `mariadb` driver from the repo):

```bash
cd apps/studio
node --input-type=module -e "const m=(await import('mariadb')).default; const c=await m.createConnection({host:'127.0.0.1',port:<PORT>,user:'root'}); await c.query('CREATE DATABASE spike_rehearsal1'); await c.end();"
```

The rehearsal URL is `mysql://root@127.0.0.1:<PORT>/spike_rehearsal1` (no password, loopback only). Walked: yes, on a container run with the same `docker run` line as CI (`.github/workflows/studio-gate.yml`), and every command in steps 3, 5 and 6 ran against it.

Cleanup after the rehearsal: `docker rm -f s2h-rehearsal`.

## 3. Refusals (no connection is opened)

Set `SPIKE_DATABASE_URL` with step 5.2 first. Then:

```bash
cd apps/studio
node scripts/spike-tidb.mjs throwaway
node scripts/spike-tidb.mjs throwaway --confirm-database spike_other
```

Expected: `FAILED: CONFIRM_DATABASE_INVALID` for the first (no flag), and `FAILED: DATABASE_MISMATCH_URL` for the second (name differs from the URL), each with exit 1. Both refuse before connecting. Walked: yes, both codes on the loopback container. The CLI also refuses a URL with a query string (`URL_QUERY_REJECTED`) and a name without the `spike_` prefix (`CONFIRM_DATABASE_INVALID`); both were walked locally, and the owner need not run them.

## 4. Vercel decisions and console reads (OWNER)

- **V8 and V9 (first, before any project exists):** record the plan and the account type in the checklist (setup runbook, section 1, step 1). Hobby is for personal or non-commercial use only. Private-repo deploy from an organization account is not in the docs and needs your check.
- **V4, V5, V6 and V7 (after the first Preview deploy):** V4 build duration from the deployment build log; V5 usage page for deploys and invocations; V6 runtime log window; V7 one WAF rate-limit rule on one route, then note the rule count. These are dashboard pages; there is no script. Creating the WAF rule is a write, so it needs approval.

Walked: not applicable (console pages only).

## 5. Throwaway probes: T4, T5, T6, T7, T8 and P2 (OWNER, writes to `spike_` only)

### 5.1 Create the database (OWNER)

In the TiDB Cloud console, create one empty database named `spike_s2h_run1`. The name must start with `spike_` and use only letters, digits and underscores. Use a fresh name for each run. The cluster itself is setup runbook, section 1, step 4.

### 5.2 Set the URL without echoing it (OWNER)

```bash
cd apps/studio
printf 'Paste SPIKE_DATABASE_URL (input hidden): '
read -rs SPIKE_DATABASE_URL
echo
export SPIKE_DATABASE_URL
```

The URL is `mysql://<user>:<password>@<host>:<port>/spike_s2h_run1`. It must have no query string; the CLI refuses one. TLS with certificate checking is on for every host except `localhost`, `127.0.0.1` and `[::1]`. The TiDB Cloud TLS path is unverified until the Preview health check in step 8 passes.

Walked: yes, the same `read -rs`, `export`, run and `unset` sequence on the loopback container, with the value supplied from a process substitution (the interactive paste was not walked).

### 5.3 Run the probes (OWNER)

```bash
node scripts/spike-tidb.mjs throwaway --confirm-database spike_s2h_run1
```

The output is a header row (`id`, `observed`, `date`) and one row per probe. Pass rules:

- **T4:** `observed` is `"pessimistic"`.
- **T5:** `committedRows` is 200. The probe reports payload bytes, not the engine transaction size; say so in the checklist.
- **T6 and T7:** `"equal":true` for both sizes.
- **T8:** an error code for the foreign-key violation. On the rehearsal container the code was `ER_NO_REFERENCED_ROW_2`; a foreign-key error code passes.
- **P2:** `afterCommit` is 1 and `afterRollback` is 1.

Copy the `id`, `observed` and `date` of each row into the checklist. On exit 1, the output is `FAILED: <CODE>`. Stop and record the code. `DATABASE_NOT_EMPTY` means step 6 must run on that database first, with a new database name for the next attempt. Any other code is a failure: stop and ask the owner (checklist header).

Walked: yes, all six probes passed on the rehearsal container. The `DATABASE_NOT_EMPTY` refusal was also walked. Cloud behaviour is not walked.

### 5.4 Clear the variable (OWNER)

```bash
unset SPIKE_DATABASE_URL
```

## 6. Cleanup: drop the spike database (OWNER)

Run the first two statements in the TiDB Cloud console SQL editor, in one session. Check the output of `SELECT DATABASE()` before you run the DROP.

```sql
USE spike_s2h_run1;
SELECT DATABASE();
DROP DATABASE spike_s2h_run1;
```

`SELECT DATABASE()` must return exactly `spike_s2h_run1`. If it returns NULL, another name, or anything else, stop and run nothing further. Then confirm the database is gone:

```sql
SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = 'spike_s2h_run1';
```

Expected: no rows. Walked: yes, on the loopback container, through the same `USE`, `SELECT DATABASE()` and `DROP` sequence, with the name check. A connection that never ran `USE` returns NULL from `SELECT DATABASE()`, which is why the sequence starts with `USE`.

## 7. Reads on the cluster (OWNER, read-only)

- **T1, T2 and T10 (console pages, no SQL):** T1 storage against 5 GiB; T2 request units against 50 million per month; T10 whether automatic backups are on. Record what the console shows.
- **T3 (during one Preview request):** start one Preview request, then in the SQL editor:

  ```sql
  SELECT COUNT(*) AS n FROM information_schema.processlist;
  ```

  Pass: under 400. Visibility depends on the privileges of the user running it. If the count shows only the editor's own connection, record that and treat T3 as not measured.
- **T9 (as the app user):** `SHOW GRANTS;`. Record the privileges only, with user and host replaced by `<redacted>`. Do not paste the grant text.

Walked: the processlist count and `SHOW GRANTS` ran on the rehearsal container. The console and the app user were not walked.

## 8. Preview and Production checks (OWNER)

### P1 and the TLS URL: Preview health (OWNER)

Create a separate Preview database; never use the Production URL on Preview (setup runbook, section 2). Deploy a Preview, then open `<preview origin>/api/health`. Pass: the body has `"db": "ok"`.

An unmigrated Preview database returns HTTP 503 with `"db": "ok"` and `migrations` other than `ok`, because Preview builds never run migrations (setup runbook, section 5). That is still a pass for P1 on the `db` key only. Record the status code and the `migrations` value next to the result. The `sslaccept=strict` URL format for `DATABASE_URL` stays unverified until this row passes.

Walked: not applicable (needs a deployed Preview).

### P3: one Session row (OWNER, read-only, the Preview database from P1)

After one Preview sign-in, in the SQL editor on the Preview database from the health check above:

```sql
SELECT LENGTH(tokenHash) AS len, tokenHash REGEXP '^[0-9a-f]{64}$' AS hex64 FROM Session LIMIT 1;
```

Pass: `len` is 64 and `hex64` is 1. The stored value is a sha256 digest (`apps/studio/src/server/auth/token-hash.ts`). Also confirm that the stored value differs from the session cookie value, comparing in the browser devtools. Copy neither value.

Walked: the SQL ran on a scratch table with dummy values (`len` 64, `hex64` 1). The Session table and sign-in were not walked.

### P4: decision (OWNER records; no command)

Record "deferred, not passed" for the serverless HTTP driver (design: stay on TCP). No Vercel or TiDB step.

### I1: IP header on Production (OWNER, writes)

Preconditions: the Production deploy includes S2x-B1 to B3 (#104 to #106), and the owner accepts the `AuditLog` and `AuditIp` writes this procedure makes (checklist, I1 procedure). The first Production deploy is setup runbook, section 1, step 8; approve it first.

**I1.1 Sign in and load the page.** Sign in to Production in a browser and load the Studio page once. Its GET bootstrap can write a `csrf.refresh` row, but that row is written before the start time below, so it is excluded.

**I1.2 Actor and start time.** In the SQL editor on the Production database (read-only):

```sql
SELECT actorId FROM AuditLog WHERE action = 'csrf.refresh' ORDER BY at DESC LIMIT 1;
SELECT UTC_TIMESTAMP(3) AS start_utc;
```

Put the actor id and the start time into the verdict SQL in I1.4 in the editor. Do not write them into any file.

**I1.3 Control, then spoof.** Immediately after I1.2, run these two lines in the browser console on the Production Studio page. Each should print `200`:

```js
await fetch('/api/studio/session/csrf', { method: 'POST' }).then((r) => r.status)
await fetch('/api/studio/session/csrf', { method: 'POST', headers: { 'x-vercel-forwarded-for': '198.51.100.23' } }).then((r) => r.status)
```

The spoofed address is in the documentation range, so no real IP is involved. Make no more than these two calls in one 15-minute window.

**I1.4 Verdict.** Same editor, after I1.3:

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
- **(b) stop:** `two_rows` 1, `first_has_ip` 1, `second_has_ip` 1, `hmac_equal` 0. The header was not overwritten. Stop and ask the owner. Treat every `AuditIp` row as untrusted.
- **(c) stop:** `two_rows` 1, `first_has_ip` 1, `second_has_ip` 0. The header reached the function as a comma-separated list. Not a pass. Stop and ask the owner.
- **(d):** anything else. Not an I1 result. Go to I1.6.

**I1.6 Outcome (d).** In the runtime logs, within the log window from step 4, search for `audit.ip.skipped` with code `pepper_unavailable`.

- Present: fix the Production pepper (setup runbook, section 2), wait for a new 15-minute csrf window, and repeat from I1.2 with a new start time. A repeat inside the same window spends the budget again.
- Absent: stop. Leave the pepper alone, record I1 as not passed, and ask the owner.

Walked: the verdict SQL and the actor and start-time SQL were walked on a loopback DB with the `AuditLog` and `AuditIp` columns from `prisma/schema.prisma` (hand-written DDL, not the migration). Eight cases gave the expected numbers: pass (all 1s, with a pre-start row excluded); HMAC differs (b); spoof without `AuditIp` (c); one row, three rows, key version differs, only pre-start rows, and no rows (d). The browser steps, the Production calls and the logs were not walked.

## 9. Blocked (not run)

- **V1:** needs the publish route from S5; none is on `main`.
- **V2 and V3:** not measured. P4 was cut in the design (Revision 1), so no synthetic route ships. Documented limits only.

## 10. Return the results (OWNER)

Fill the checklist rows with observed value and date. A failed row stops S2h and asks the owner before anything else runs. Never paste a secret, connection string, hostname or account id into the checklist.
