# Studio S2h spike checklist

Status: checklist only (PR h-a1). No row is filled. Owner runs the rows that need a
TiDB cluster or a deployed Vercel project; the agent runs nothing against any cloud.
Results go to `PROJECT_CONTEXT.md` section 7 and the owning spec part only after the
owner returns this checklist (PR h-c). A failed row stops S2h and asks the owner.

Source groups: 12 §S2 free-tier checklist items 1 to 4; P10-R10, R11, R12, R20 and
P10-T8; P8-R14, P8-K1, P8-K2; P2-R54. Design: `docs/plans/studio-v2/12-implementation-phases.md`
and the S2h design note (outside this repo).

## Documented limits (official pages, read 23 Dec 2026)

Only figures from pages the writer actually fetched on 23 Dec 2026 are listed. "not found"
means the fetched page did not state the item. Nothing here is measured.

| Item | Documented value | Source (read 2026-12-23) |
| --- | --- | --- |
| Vercel Hobby function max duration | 300 s default and maximum | https://vercel.com/docs/functions/limitations |
| Vercel function response body (not streamed) | 4.5 MB; over the limit returns 500 `FUNCTION_RESPONSE_PAYLOAD_TOO_LARGE` | https://vercel.com/docs/functions/limitations |
| Vercel function request body | 4.5 MB default. 20 MiB is not available on Hobby; the cited page ties it to Performance memory (Pro or Enterprise) | https://vercel.com/docs/functions/limitations |
| Vercel streamed response | Streaming is allowed; the 4.5 MB limit does not apply to streamed responses | https://vercel.com/docs/functions/limitations |
| Vercel build time (Hobby) | 45 minutes per build step | https://vercel.com/docs/limits |
| Vercel deployments per day (Hobby) | 100 | https://vercel.com/docs/plans/hobby |
| Vercel function invocations (Hobby) | 1,000,000 per month included | https://vercel.com/docs/plans/hobby |
| Vercel runtime log retention (Hobby) | 1 hour | https://vercel.com/docs/plans/hobby |
| Vercel cron jobs (Hobby) | 100 per project; once per day minimum; timing within the scheduled UTC hour | https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing |
| Vercel WAF rate limiting (Hobby) | Available; 1 rate-limit rule per project; window 10 s to 10 min; 1,000,000 included allowed requests | https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting |
| Vercel Hobby use | "personal or non-commercial use" only (Terms, Section 4) | https://vercel.com/legal/terms |
| Vercel private repo deploy from organization account | not found | https://vercel.com/legal/terms, https://vercel.com/docs/limits/fair-use-guidelines |
| Vercel `x-vercel-forwarded-for` | Listed as identical to `x-forwarded-for`; the page says Vercel overwrites `x-forwarded-for` and does not forward external IPs, and that `x-forwarded-for` "could be overwritten" behind another proxy. No page states an overwrite guarantee for `x-vercel-forwarded-for` itself | https://vercel.com/docs/headers/request-headers |
| TiDB Starter storage | 5 GiB row-based; 5 GiB columnar (MySQL-compatible free tier) | https://docs.pingcap.com/tidbcloud/serverless-limitations |
| TiDB Starter request units | 50 million RUs per month | https://docs.pingcap.com/tidbcloud/serverless-limitations |
| TiDB Starter connections | 400 concurrent; 5,000 when a spending limit is set | https://docs.pingcap.com/tidbcloud/serverless-limitations |
| TiDB Starter transaction duration | 30 minutes maximum | https://docs.pingcap.com/tidbcloud/serverless-limitations |
| TiDB Starter transaction size | not found | https://docs.pingcap.com/tidbcloud/serverless-limitations |
| TiDB Starter foreign keys | not found | https://docs.pingcap.com/tidbcloud/serverless-limitations |
| TiDB Starter automatic backups | not found | https://docs.pingcap.com/tidbcloud/serverless-limitations |
| TiDB `txn-total-size-limit` (self-hosted config) | 100 MiB (104,857,600 bytes) default. This is the server config, not the Starter tier | https://docs.pingcap.com/tidb/stable/tidb-configuration-file |
| TiDB JSON column size | not found | https://docs.pingcap.com/tidb/stable/tidb-configuration-file |
| `tidb_txn_mode` default | Variable default not stated on the page; the page says newly created clusters use pessimistic mode by default from v3.0.8 | https://docs.pingcap.com/tidb/stable/pessimistic-transaction |

Not fetched and not used: per-table `GRANT` behaviour on TiDB Starter, TiDB Starter
connection behaviour from serverless runtimes, Vercel Hobby cron-related Firewall rules.

## Thresholds in the specs

| Threshold | Spec value | Source |
| --- | --- | --- |
| Doc size | 256 KiB | P1-R25, P8-R8 |
| Release payload | 1 MiB (proposed, unmeasured) | P1-R25, P8-R8, P9-R8 |
| Publish of 200 items | 200 items; duration target under 3 s (proposed, unmeasured) | 08-draft-preview-publish.md (publish time row); 12 §S5 acceptance |
| Vercel function duration for publish | no spec value (Hobby documented max is 300 s) | P8-K1 |
| TiDB transaction size for a publish | no spec value (documented values above) | P8-K2 |

## Rows

Read-only SQL is `SELECT`, `SHOW` or `@@` variable reads. Rows marked **throwaway database
only** write and must never run against a Production or shared database. The owner runs
every row; the agent never connects to any database.

Columns: ID, question, where to check, pass threshold, design assumption it can break,
fallback, result (blank), date (blank), who (blank).

### Group 1: Vercel Hobby (12 §S2 item 1; P10-R10, P10-R20, P10-T8)

| ID | Question | Where to check | Pass threshold | Assumption it can break | Fallback | Result | Date | Who |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| V1 | Does the publish route finish under 60 s with the publish transaction at 200 items? | **BLOCKED, not run.** The publish route is on `main` (`POST /api/studio/releases`, 25 Dec 2026, PR #207; `maxDuration` 60 s). Two steps are missing: a Preview build never runs migrations, and no step seeds 200 synthetic items. Record V1 as blocked until both exist; no command is given here. Then: Vercel project, Functions logs, several timed requests (state the count) to a Preview deploy with synthetic data | Under 60 s, the route's `maxDuration`, with margin; no spec value. Record every duration and the max; a single timed request is recorded as "single timing" and is not a p95 | P8-K1: publish exceeds function runtime on Hobby | Keep the snapshot to ids and checksums (P8-K1); split the publish | | | |
| V2 | Is a response body over 4.5 MB returned as 500? | **Not measured** (P4 cut in the design, Revision 1; no synthetic route ships). Documented limit only; the owner does not run this row | 500 `FUNCTION_RESPONSE_PAYLOAD_TOO_LARGE` observed | Release payload 1 MiB assumes the body fits | Paginate delivery; stream if needed | | | |
| V3 | Does a streamed response bypass the 4.5 MB limit? | **Not measured** (same as V2; no synthetic streamed route ships). Documented limit only; the owner does not run this row | Full body received | Streaming is the fallback for V2 | Paginate only | | | |
| V4 | How long does one build step take? | Vercel deployment build log, build duration | Under 45 min; no spec value for the target | Build time for Preview and Production | Trim dependencies | | | |
| V5 | Do the 100 deploys per day and invocation quota leave room? | Vercel usage page for the team | Usage under 70 % (P10-R10 warn level) | P10-R10: quota is not tracked | Reduce invocations; OpsCounter warn | | | |
| V6 | Which runtime log window is visible? | Vercel runtime logs page | Stated window matches 1 hour (documented) | P10-R20: log retention is short | Keep no logs needed for audit; use OpsError | | | |
| V7 | Does the WAF rate-limit rule work on Hobby, with one rule? | Vercel Firewall, one rule on one route | Rule created and counted; 1 rule limit noted | P10-R10: Firewall rate limits used for free | Application-level counters only | | | |
| V8 | Is the Hobby plan used only for non-commercial use? | Owner decision; Vercel team and account type | Owner records the answer; Hobby is for personal or non-commercial use only | P10-T8: commercial use or org account deploy | Move to a paid plan or a personal account (owner decision) | | | |
| V9 | Is the Vercel project in a personal account? | Vercel team settings | Owner records the account type; private-repo deploy from an org account is not found in docs and must be checked by the owner | P10-T8 | Deploy from a personal account | | | |

### Group 2: TiDB free (12 §S2 item 2; P10-R11, P8-R14, P8-K2)

| ID | Question | Where to check | Pass threshold | Assumption it can break | Fallback | Result | Date | Who |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | Storage use against the free quota | TiDB Cloud console usage page | Under 70 % of 5 GiB row-based (P10-R11 warn) | P10-R11: free quota too small | Releases are never auto-deleted (P10-R11); reduce retained data | | | |
| T2 | Request units per month against the free quota | TiDB Cloud console usage page | Under 70 % of 50 million RUs | P10-T4: quota exhausted mid-month | Reduce queries; delivery 304 caching | | | |
| T3 | Connections from a serverless invocation | Read-only: `SELECT COUNT(*) FROM information_schema.processlist` during one Preview request (run sheet step 7) | Under 400 concurrent (5,000 with a spending limit) | P10-R12: connection exhaustion | Small TCP pool; one client per instance | | | |
| T4 | Transaction mode | Throwaway CLI, run sheet step 5.4 (reads `@@tidb_txn_mode`) | Value is `pessimistic` (the auth test asserts this on the container) | P8-R14: publish CAS and unique seq | Retry once then 409 (P8-R14) | | | |
| T5 | Transaction size for a 200-item publish | Throwaway database only (run sheet step 5.4): write 200 rows in one transaction; the CLI reports payload bytes, not engine transaction size | Commits; no spec value for size, record the observed size | P8-K2: transaction size limit | Smaller publish batches (owner decision) | | | |
| T6 | Is a 256 KiB JSON value stored and read back equal? | Throwaway database only (run sheet step 5.4): one JSON column round trip | Equal after round trip | P8-K2, doc size 256 KiB | Smaller doc limit (spec change) | | | |
| T7 | Is a 1 MiB JSON value stored and read back equal? | Throwaway database only (run sheet step 5.4): one JSON column round trip at 1 MiB | Equal after round trip | P8-K2, release size 1 MiB | Chunk the release (spec change) | | | |
| T8 | Are foreign keys enforced? | Throwaway database only (run sheet step 5.4): insert a child row with no parent | Insert fails with a foreign key error | No Channel to Release FK: none was added in S5 (Part 3 section 6) | `relationMode = "prisma"` (decided) | | | |
| T9 | What is the per-table `GRANT` ability for the app user? | Read-only: `SHOW GRANTS` as the app user (run sheet step 7; record privileges only, user and host redacted) | Owner records the grants; no spec value | Audit immutability by database grant | Audit immutability enforced in code (decided) | | | |
| T10 | Are automatic backups on? | TiDB Cloud console backup page (not documented on the fetched page) | Owner records yes or no | Recovery plan (P10 section 7) | Owner dump from the Mac with a read-only user (P10 section 3) | | | |

### Group 3: Prisma 7 on TiDB (12 §S2 item 3; P10-R12, P2-K2)

| ID | Question | Where to check | Pass threshold | Assumption it can break | Fallback | Result | Date | Who |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | Does the TCP adapter (`@prisma/adapter-mariadb`) connect from a Preview deploy? | Preview deploy, one health request (`GET /api/health`), run sheet step 9.1. An unmigrated Preview database returns 503 with `db: ok`; that counts for this row | `db: ok` | P10-R12: TCP pool from serverless | Keep TCP; HTTP adapter deferred (design) | | | |
| P2 | Do interactive transactions commit and roll back on TiDB free? | **throwaway database only**: run sheet step 5.4 runs one commit and one rollback (`afterCommit` and `afterRollback` both 1). Container coverage is not re-checked in this PR | Commit and rollback both observed | Interactive transactions on TiDB | Non-interactive writes | | | |
| P3 | Does the Auth.js adapter store only hashed tokens? | Owner: after a Production sign-in, one read-only query on `Session` joined to the owner `Member` (run sheet step 8.3; Preview has no sign-in, so it is not used); the value must not equal the raw token. Container coverage not re-checked in this PR | Stored value is a hash, not the raw token | P2-K2: hashed session tokens | Custom adapter (S2e) in place; record the failure and stop | | | |
| P4 | Is the serverless HTTP driver needed? | Decision row: no HTTP adapter until a Prisma 7 release exists and owner measurements show TCP exhaustion | Decision recorded as deferred, not passed | P10-R12 | Revisit later (design) | | | |

### Group 4: Vercel IP header (12 §S2 item 4; P2-R54)

| ID | Question | Where to check | Pass threshold | Assumption it can break | Fallback | Result | Date | Who |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| I1 | Is the header that the platform overwrites `x-vercel-forwarded-for`? | **Runnable now on Production by the owner (procedure below).** `getClientIp` (`apps/studio/src/server/audit/client-ip.ts`) is called by the sign-in writers, `csrf.reject` and `csrf.refresh` (S2x-B2 and B3, checked 23 Dec 2026). The name stays unverified until this row passes. Docs say `x-forwarded-for` is overwritten but do not state the guarantee for `x-vercel-forwarded-for` (see documented limits). | Outcome (a) only: the control and spoofed `csrf.refresh` rows have equal `ipHmac` values (see the procedure below). No real IP is recorded. | Assumes the header is overwritten (P2-R54 says verify in S2h) | Keep the current name; if the test shows a different name, change the constant in `client-ip.ts` (code PR) | | | |

### I1 procedure (owner, Production)

Row I1 is not a throwaway-database row. Each request writes an `AuditLog` row and an
`AuditIp` row to the database it runs against, and each refresh rotates the owner's CSRF
token. The owner accepts those writes on Production, where `AUDIT_IP_PEPPER_CURRENT` and
the `AUDIT_IP_PEPPER_<n>` it names are set (owner setup runbook, section 2). The deployment
must include S2x-B1 to B3 (#104 to #106). This procedure drives only the csrf route. The
sign-in writers also receive a request, but whether next-auth passes one on the callback
and signout routes is not verified on a deployment, so they are not used here.

1. Sign in to Production as the owner in a browser. Keep the session cookie in the browser.
   Do not copy it anywhere.
2. Control: from the browser console on the Production Studio page, run
   `fetch('/api/studio/session/csrf', { method: 'POST' })`. Expect 200.
3. Spoof: run the same call with `headers: { 'x-vercel-forwarded-for': '198.51.100.23' }`.
   That address is in the documentation range, so no real IP is involved. Expect 200.
4. Budget: each refresh call spends one slot of the csrf rotation limit
   (`RATE_LIMIT_FAILURE_THRESHOLD` = 5 per member per `RATE_LIMIT_WINDOW_MS`). A call over
   the limit returns 429 and writes no row. Make no more than these two calls in one window.
   A GET bootstrap that issues a new cookie also spends a slot.
5. Run the verdict SQL in the run sheet (`docs/runbooks/studio-s2h-run.md`, I1.4). It reads
   only the `csrf.refresh` rows for the owner's `actorId` written after the start time taken in
   I1.2, and returns five numbers. Do not copy HMAC values, IPs or cookies into this file or a PR.
6. If the control row has no `AuditIp` row, that is not an I1 result. Check the runtime logs
   (within the log window in run sheet step 9.2) for `audit.ip.skipped` with code `pepper_unavailable`.
   - If that warning appears: fix the Production pepper, wait for a new 15-minute csrf window,
     and repeat from step 2. The rate-limit bucket is fixed (`RATE_LIMIT_WINDOW_MS` in
     `apps/studio/src/server/db/retention-policy.ts`, bucketed in
     `apps/studio/src/server/ratelimit/rate-limit-bucket.ts`), so a repeat inside the same
     window spends the budget again.
   - If that warning does not appear: the header is absent, unusable or comma-separated (see
     `getClientIp` in `apps/studio/src/server/audit/client-ip.ts`), or `VERCEL` is unset. Stop.
     Leave the pepper alone, record I1 as not passed, and ask the owner.

Outcomes (compare the two rows, after both calls returned 200):

- (a) Both rows have an `AuditIp` row and equal `ipHmac` values: the header was overwritten. Pass.
- (b) Both rows have an `AuditIp` row and different values: the header was not overwritten.
  Stop and ask the owner. Stored HMACs are client-influenced until this is resolved.
- (c) The control row has an `AuditIp` row and the spoofed row has none: the header that
  reached the function was a comma-separated list, so the platform appended to the client's
  value instead of overwriting it, and `getClientIp` returned null. This is a third result,
  not a pass. Stop and ask the owner.
- (d) Anything else, for example no `AuditIp` row on the control: not an I1 result. Go to step 6.

Until I1 passes, treat every `AuditIp` row as untrusted.

## Owner steps

Order and exact commands: `docs/runbooks/studio-s2h-run.md`. This list is the summary.

1. Run Group 1 rows V4 to V9 against a Preview deployment with synthetic data only. V1, V2 and V3 are excluded until their prerequisites exist (see those rows).
2. Run the Group 2 read-only SQL rows, then the throwaway-database rows on a disposable TiDB database.
3. Return the filled table to the agent or to `PROJECT_CONTEXT.md` section 7 (PR h-c).
4. Never paste a secret, a connection string, a hostname or an account id into this file.
