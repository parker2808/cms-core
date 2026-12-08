# Part 10: Infrastructure and operations (free tier)

Status: PROPOSAL, not approved. Part 10 of 10. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

## 1. Summary and scope

- **P10-R1** Keep Studio running on **Vercel Hobby and free TiDB** ($0) while staying safe: environments and variables, migrations, CI, logs, health, quota limits, backup, restore, security headers and an incident procedure. **No paid service is added.**

| Based on | Source | Consequence |
|---|---|---|
| Vercel Hobby, TiDB, Prisma 7, $0 | Part 1 (H, I) | No reliable cron, no Redis, no paid monitoring |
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
| Local | MySQL 8 in Docker (P10.3) | separate dev GitHub app | fake data from seed |
| CI | MySQL 8 service, created and dropped per run | none | no real secrets |
| Vercel Preview | no Production DB; a separate Preview DB only if the owner creates one | off (P2.8, decided) | never points to the Production DB |
| Vercel Production | TiDB Production | GitHub, allowlist (Part 2) | default domain (P10.4) |

- **P10-R2** Only variable **names** are written anywhere, never values. Keys carry a version number so rotation does not break old data.

```text
// ===== Environment (names only, no values) =====
DATABASE_URL                 // TiDB, only on Vercel Production and a separate Preview; never in the repo
AUTH_SECRET                  // Auth.js (Part 2)
AUTH_GITHUB_ID / AUTH_GITHUB_SECRET
STUDIO_OWNER_GITHUB_ID       // numeric id of the first owner (Part 2, P2.2)
STUDIO_ORIGIN                // Origin check for CSRF (Part 2)
AUDIT_IP_PEPPER_1, AUDIT_IP_PEPPER_CURRENT   // versioned IP HMAC (Part 2, P2.7, P2.9)
WEBHOOK_KEY_V1               // webhook secret encryption (Part 9, ADR-39)
// Preview deployment: no auth variables (P2.8, decided) and never the Production DATABASE_URL
```

## 3. Data, migration, CI

- **P10-R3** Migrations are **expand then contract**: add columns or tables first; drop in a later PR once no code uses them. CI blocks a migration containing `DROP` or a type change in an expand PR.
- **P10-R4** **Expand migrations auto-run** via `prisma migrate deploy` in the Production build (question S, decided, Part 1 ADR-09). **Breaking migrations** (drop, rename, type change) never auto-run: CI blocks them and the owner runs them by hand when approved (question W, default pending), because TiDB cannot roll back DDL.
- **P10-R5** Deploy order: the Production build runs the expand migrate then builds code; check `/api/health`; contract runs in a later PR, by hand. Preview builds never migrate.
- **P10-R6** Indexes only when a real slow query exists and EXPLAIN was read. Hot queries: delivery by (project, channel), draft by (kind, scope, key), audit by time.
- **P10-R7** CI additions: tests against MySQL 8, `prisma validate`, migration check, secret scan; hooks still run and are never skipped.

```text
// ===== Health =====
GET /api/health          -> 200 { "ok": true, "version": "<git sha 7>", "db": "ok", "migrations": "ok" }   // no login, no error detail leak
GET /api/studio/ops      -> (permission ops.read, owner) figures for the Operations screen

// ===== Structured log (one JSON line) =====
{ "t": "2026-12-08T14:10:00Z", "lvl": "info", "rid": "req_01J...", "route": "POST /api/studio/publish",
  "actor": "u_01J...", "project": "lil-p", "ms": 182, "status": 200, "code": null }
// Never log: tokens, cookies, secrets, raw IPs, draft content, DB connection strings.

// ===== CI (GitHub Actions, exists, extended) =====
jobs: lint, typecheck, test (MySQL 8 service), build, prisma validate, migration check (expand only), secret scan
```

```prisma
// Prisma sketch, not runnable
model OpsCounter {                // per-day counters instead of a paid metrics service
  day     String  @db.VarChar(10)   // 2026-12-08 (UTC)
  name    String  @db.VarChar(40)   // delivery.200, delivery.304, delivery.4xx, publish.ok, webhook.failed ...
  value   Int     @default(0)
  @@id([day, name])
}
// Migrate lock: use the built-in advisory lock of `prisma migrate deploy`; no extra table
```

```text
// ===== Data export (P10.1) =====
GET /api/studio/ops/export   (owner, ops.export) -> application/json download
  { "exportedAt": "...", "schemaVersion": 1, "releases": [...], "releaseItems": [...], "itemBlobs": [...],
    "channels": [...], "projects": [...], "drafts": [...], "audit": [...] }    // no IP hashes, tokens, secrets, sessions
// Restore: manual script `pnpm ops:restore <file>` into an EMPTY DB, verifying each release checksum; run only with owner approval.
```

## 4. Performance and quotas (figures unmeasured)

| ID | Topic | Proposal | Reason |
|---|---|---|---|
| P10-R8 | Delivery | p95 under 300 ms for 200, under 100 ms for 304 | Projects ask server-side with a 60 s cache |
| P10-R9 | Studio | First-page bundle under 250 KB gzip; editor loaded per route | `fe-bundle-optimization` |
| P10-R10 | Vercel Hobby quota | Track function invocations via `OpsCounter`; warn at 70% | No paid alerting |
| P10-R11 | TiDB free quota | Estimate size by table; warn at 70% | Releases are never auto-deleted |
| P10-R12 | DB connections | One Prisma client per instance, small pool | Avoid exhaustion when functions scale out |
| P10-R13 | Counting | `OpsCounter` accumulates per day, batched writes | Replaces Redis and a metrics service |
| P10-R14 | Load testing | k6 smoke per large PR locally; load before lil.p goes live | Never load-test production |

## 5. Platform security

| ID | Item | Proposal |
|---|---|---|
| P10-R15 | Headers | `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, minimal `Permissions-Policy`, `frame-ancestors` only for Studio's own preview |
| P10-R16 | CSP | Script nonce; no `unsafe-eval`; images only from declared sources (Parts 5, 7 images) |
| P10-R17 | Dependencies | Lockfile pinning; Dependabot or weekly audit; pnpm 10 as in the repo |
| P10-R18 | Key rotation | Every key has a version; old version readable during transition; rotate on suspected leak |
| P10-R19 | Account access | Only the owner owns Vercel and TiDB; no personal tokens in CI |

## 6. Logs, health, incidents

- **P10-R20 Log**: one JSON line per request with `rid`; never tokens, cookies, secrets, raw IPs, draft content.
- **P10-R21 Health**: `/api/health` for DB and migrations; no error detail leak.
- **P10-R22 Monitoring**: Vercel logs plus the Operations screen; no automatic uptime check in v1 (P10.2).
- **P10-R23 DB down**: Studio goes read-only with a banner; delivery returns 503; projects keep their last good copy or snapshot.
- **P10-R24 Bad release**: roll back the channel first (Part 8, one action), fix afterwards.
- **P10-R25 Bad deploy**: promote the previous deployment on Vercel (owner does it); no hot fixes.
- **P10-R26 Token or key leak**: revoke or rotate, read the audit, record it in a CHANGELOG security entry (no values).

## 7. Backup and restore (P10.1 default pending)

| Item | Proposal |
|---|---|
| Backup | Owner "Export data" button downloads JSON; owner stores it on the Mac weekly; Studio reminds after 7 days |
| Not in the export | Tokens, secrets, sessions, hashed IPs |
| Restore | Manual script into an empty DB, verifying each release checksum; only when the owner approves |
| Restore test | Once a month into a local DB |
| TiDB's own backups | Use if the free plan has them; do not rely on them entirely |

## 8. Permissions (mapped to Part 2)

| Operation | Action | owner | editor | viewer |
|---|---|---|---|---|
| View Operations screen | `ops.read` (new; add to the Part 2 table) | yes | no | no |
| Export data | `ops.export` (new) | yes | no | no |
| Health | none (no login, no private data) | n/a | n/a | n/a |

- **P10-R27** Audit event `ops.export`. Migrate and deploy are done by the owner outside Studio.

## 9. Edge cases and threats

| ID | Situation or threat | Level | Handling |
|---|---|---|---|
| P10-T1 | A Preview deployment points at the Production DB | high | DB variable declared only for Production; CI checks the environment name; Preview has sign-in off (P2.8) |
| P10-T2 | Secret leaks into logs or the export file | high | No-log list; test that the export has no sensitive fields |
| P10-T3 | Destructive migration | high | Expand then contract, CI blocks DROP, export data before migrate |
| P10-T4 | Free quota exhausted mid-month | mid | Count and warn at 70%; delivery has cheap 304; projects have a snapshot |
| P10-T5 | Export file exposed on the owner's machine | mid | No secrets in the file; owner keeps it in a private folder |
| P10-T6 | Vulnerable dependency | mid | Weekly audit, updates by PR |
| P10-T7 | Two Production builds migrate at once | low | `prisma migrate deploy` lock; expand migrations are safe to rerun |

## 10. Wireframe (proposed, not human-approved)

**WF-10.1 Operations** (`/ops`)
- Header "Operations"; owner only (`ops.read`); button "Export data". Counters live in the DB per day; no paid service.
- Card Status (from `/api/health` and Outbox): chips "DB ok", "Migrations match", "Version a1b2c3d", "Webhook failures: 1".
- Card Delivery, 7 days: table Day | 200 | 304 | 4xx | 5xx | p95 (ms). Rows: 8 Dec 412, 9 840, 3, 0, 210; 7 Dec 380, 9 102, 0, 0, 190; 6 Dec 401, 8 760, 12, 1, 260. p95 is measured from logs and recorded per day; thresholds are proposals.
- Card TiDB size (estimate): ItemBlob 1 240 rows about 18 MB; AuditLog 22 000 rows about 9 MB; Release 13 rows small. Never auto-delete releases or audit; cleanup only with owner approval; warn at 70% of the free quota (proposed).
- Card Last export: "1 Dec 21:00 (7 days ago)", chip "due this week" (reminder after 7 days, P10.1).
- States: DB error (red banner, Studio read-only; delivery returns 503, projects keep last good copy); migration mismatch (banner: code newer than DB; check the build log or a pending breaking migration); editor and viewer do not see the menu.
- Modal Export data: downloads one JSON of releases, channels, projects, drafts and audit; no tokens, secrets, sessions or hashed IPs. Buttons Download (audit `ops.export`), Cancel.

## 11. Build order

Part of this is in S0 (CI, variables, log, health) because every later step needs it; the Operations screen, data export and full headers are in S9, after Pages (S8) and before lil.p goes live (S10). Every step touching real Vercel or the real DB needs owner approval each time.

## 12. ADRs (all proposed)

- **ADR-40 Only expand migrations auto-run; breaking ones are manual.** Decision: per S (decided) and W (default pending): expand in the Production build, breaking by hand after exporting data. Alternatives: auto-run everything (TiDB cannot roll back DDL); run everything manually (against S). Trade-off: CI must classify migrations.
- **ADR-41 Monitoring through logs, health and counters.** Decision: P10.2. Alternative: paid monitoring (against $0). Trade-off: no proactive alerts in v1.
- **ADR-42 Backup by owner-downloaded JSON export.** Decision: P10.1. Alternative: rely only on TiDB (unclear whether the free plan has point-in-time restore). Trade-off: depends on the owner downloading regularly.
- **ADR-43 Preview isolated from the Production DB.** Decision: Preview never has the Production DB variable. Alternative: share for convenience (data exposure and accidental writes). Trade-off: previewing on Preview deployments is limited.

## 13. Open questions

P10.1 (backup by export), P10.2 (no paid monitoring), P10.3 (MySQL 8 in Docker locally plus one TiDB local run before big migrations), P10.4 (default `*.vercel.app` domain): all default pending; see [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). W (breaking migrations by hand) is also here. WF-10.1 is proposed.

## 14. Part 10 acceptance checklist (for reviewers)

- [ ] Every item here fits free tiers (Vercel Hobby, TiDB free, GitHub free); flag anything that does not.
- [ ] P10-R4, ADR-40: the expand versus breaking classifier is mechanical and CI-enforced.
- [ ] P10-T1, ADR-43: no path gives Preview the Production DB URL.
- [ ] P10-T2: logs and export are tested for secrets, raw IPs and hashed IPs.
- [ ] Variable names are consistent with Parts 2, 8, 9.
