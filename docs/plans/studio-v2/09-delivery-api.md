# Part 9: Delivery to projects (read API, read tokens, webhooks)

Status: PROPOSAL, not approved. Part 9 of 10. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Revision notes. 8 Dec 2026: round-2 review fixes (R1 to R6). 8 Dec 2026: round-1 review fixes (F1 to F14).

## 1. Summary and scope

- **P9-R1** A project (such as lil.p) **reads** published releases through `GET /api/delivery/v1/{project}/{channel}` from its own server, with a **per-project read token**. Responses carry an ETag. After the 60 s TTL the project sends a conditional GET and gets 304 when the per-project content checksum is unchanged.
- **P9-R2** A signed webhook only signals "refresh". The cms-core package ships a read client that verifies checksums and falls back to the last good copy, then to the bundled snapshot, on failure. lil.p refreshes that bundled snapshot at lil.p build time (step S10). This part also takes over the **read token** that Part 2 deferred.

| Based on | Source | Consequence |
|---|---|---|
| Pull with ETag, webhook only refreshes, bundled snapshot when API fails | ADR-05 (Part 1) | Detailed here |
| O void: projects never write into Studio | Part 1 | Read-only tokens; no write path |
| Delivery has its own wrapper ignoring cookies; `delivery.manage` is owner-only | Part 2 (section 9) | Two surfaces, two credential kinds |
| Channels, pointer, `NO_RELEASE`; archived projects keep serving | Part 3, P3.2 (default pending) | Error codes and behavior match Part 3 |
| Full-snapshot release, ItemBlob, Outbox in the transaction | Part 8 | Delivery is read-only; Outbox defined here |
| Dependency direction lil.p to cms-core | rule t46u | Read client lives in cms-core `./release`; lil.p imports it |

| In scope | Out of scope |
|---|---|
| Endpoint, envelope, ETag, error codes, rate limits, API versioning | Delivery of drafts (P9.4: not in v1) |
| Read tokens: create, store hash, rotate, revoke; signed webhook; Outbox | Projects writing into Studio (O void) |
| Read client in the package; project Delivery screens | Infrastructure, shared CSP, monitoring (Part 10) |

## 2. Release read flow

Figure (proposed): project server (`createDeliveryClient`) -> Delivery v1 (token, ETag) -> Release + ItemBlob (read-only). After publish, Outbox -> signed webhook -> project refresh. On failure the project keeps its last good copy, then the bundled snapshot.

| ID | Topic | Proposal |
|---|---|---|
| P9-R3 | Envelope content | Shared items plus that project's own items; pages already fragment-expanded and sample data stripped; no user ids, drafts or internal fields. Includes the image host allowlist for CSP (P5-R8) |
| P9-R4 | ETag | Strong. Publish computes the per-project content checksum once per (release, project) and stores it on `ReleaseProjectChecksum` (`releaseId`, `projectKey`, `checksum`), a new expand table (Part 8). The checksum covers items whose `scope` is `shared` or this project key. Delivery reads that stored checksum for 304 and does not load item bodies. The ETag is that checksum plus the channel name. It does not include the release `seq`. A publish that does not change those items leaves the ETag unchanged (P3-E14). Matching `If-None-Match` returns 304 with no body. **As built (S5 D1, 25 Dec 2026):** publish writes one row per project, archived projects included, and one row with `projectKey = 'shared'` per release, which covers shared items only. A project with no row (created after that release) uses the `shared` row, which is correct because that release holds none of the project's items. The delivery routes that read these rows are not built (S6). |
| P9-R5 | Cache | `Cache-Control: private, no-cache`: CDN keeps nothing. The project caches for 60 s, then sends a conditional GET. 304 is cheap |
| P9-R6 | Ordering | Client never accepts a lower `seq` or `channelRevision` than the copy it holds, unless the channel was just rolled back (revision rose): prevents replay of old versions |
| P9-R7 | API version | `/v1` in the URL; additive changes are compatible; removing a field ships `/v2` while `/v1` stays with a `Sunset` header |
| P9-R8 | Size | Max 1 MiB before compression (per release); Vercel compresses gzip or br |
| P9-R9 | Package version | Project sends `X-CMS-Package`. Studio updates `lastPackage` together with `lastUsedAt`, at most every 5 minutes, to display and warn, never to block (P9.3). The project screen shows this reported version first and the typed value as fallback |

## 3. Read tokens (P9.1, P9.2, P9.5: default pending)

| ID | Property | Proposal | Reason |
|---|---|---|---|
| P9-R10 | Form | `cmsd_` plus 32 random bytes (CSPRNG) base62 | Prefix helps secret scanners if committed by mistake |
| P9-R11 | Storage | Only sha256 of the token and the first 12 chars (for lookup); compare with `timingSafeEqual` | High-entropy token so plain sha256 suffices; unlike IPs (need HMAC, Part 2) |
| P9-R12 | Scope | One project; optionally one channel | A leaked token exposes one project's releases only |
| P9-R13 | Display | Exactly once at creation; afterwards only the prefix | Part 2 secret rule |
| P9-R14 | Rotation | Several tokens active at once: create new, change the project env var, see the new token used, revoke the old | No downtime |
| P9-R15 | Expiry | No automatic expiry; prompt to rotate after 180 days; rotate at once on suspected leak | Auto-expiry would silently stop a project from getting new releases |
| P9-R16 | Last use | A malformed token (wrong prefix or length) is rejected before any DB access. A valid token lookup is cached in instance memory for about 60 s. `lastUsedAt` and `lastPackage` update together, at most every 5 minutes, inside `after()` | See dead tokens. No DB write on the request path for a normal read |
| P9-R17 | Rate limit | Per-instance in-memory limiter first (about 60 requests per minute per token). `RateLimitBucket` is written only for auth failures past a threshold, keyed by the IP HMAC. S2 checks whether Vercel Firewall rate-limit rules exist on Hobby and uses them if they are free | Stops unauthenticated callers from burning a DB write per request. No Redis |
| P9-R18 | Never in browsers | No CORS headers; docs forbid `NEXT_PUBLIC_` variables | Token stays server-side |
| P9-R19 | Revoked token use | 401 like a wrong token; audit `delivery.token.revoked_use` with frequency limiting | Leak signal |

## 4. Webhook and Outbox

- **P9-R20 Create**: the Outbox row is written in the same transaction as publish or `channel.move` (Parts 3, 8), one row per channel whose project has a webhook enabled.
- **P9-R21 Send**: right after commit using Next `after()` (runs after the response). A worker claims a row with a conditional update (`status` from `pending` to `sending`, and `lockedUntil`). A row that is `sending` and not yet expired is not taken again. Retries run at the next request to Studio or delivery (max 5 rows per time) with backoff 1, 5, 30 min, 2, 12 h, max 8 attempts. **Does not rely on Hobby cron.**
- **P9-R22 Stale**: before sending, compare `channelRevision` with the current pointer; older rows become `stale` and are not sent (lesson already in the repo).
- **P9-R23 Signature**: `X-CMS-Signature: t=<seconds>,v1=<HMAC-SHA256(secret, t.body)>`; the project verifies with `verifyWebhook`; drift above 300 s is dropped.
- **P9-R24 Secret**: random, shown once, stored encrypted with AES-256-GCM. The key is `WEBHOOK_KEY_<n>` selected by `WEBHOOK_KEY_CURRENT`, the same pattern as the audit pepper (ADR-39). It must be read back to sign, so it cannot be hashed. Rotation keeps the previous secret valid for a short overlap window (proposed 24 hours, confirm in S2).
- **P9-R25 URL**: `https` only. Resolve DNS, then connect to the resolved and checked IP (custom `lookup` on the HTTP agent). Block loopback, link-local, IPv4-mapped IPv6, `0.0.0.0/8`, `100.64.0.0/10` and metadata addresses. No redirects. 5 s timeout.
- **P9-R26 Body** carries no release data, only the event; the project must still GET delivery.

## 5. Data and API sketch

Three new tables (pure expand): `DeliveryToken`, `ProjectWebhook`, `Outbox`. The read client and `verifyWebhook` go into the package `./release` (contract change, v0.2.0).

```text
// ===== HTTP (own route handler, NOT through Studio defineRoute, ignores cookies) =====
GET /api/delivery/v1/{project}/{channel}
  Authorization: Bearer cmsd_<32 bytes base62>      // required (P9.1); token in query is not accepted
  If-None-Match: "<etag>"                           // optional
  X-CMS-Package: 0.2.0                              // optional (P9.3)
200 OK
  ETag: "lil-p.production.<content8>"               // per-project content checksum, not the release seq (P3-E14)
  Cache-Control: private, no-cache                  // project caches 60 s, then conditional GET
  Content-Type: application/json; charset=utf-8
  { "schemaVersion": 1, "project": "lil-p", "channel": "production",
    "release": { "id": "01J...", "seq": 13, "checksum": "...", "minPackage": "0.2.0", "createdAt": "..." },
    "channelRevision": 7,
    "items": [ { "kind": "tokens", "scope": "shared", "key": "default", "doc": {...} },
               { "kind": "tokens", "scope": "lil-p", "key": "default", "doc": {...} },
               { "kind": "page",   "scope": "lil-p", "key": "home",    "doc": {...} } ] }   // fragments expanded, no sample
304 Not Modified   (ETag matches)
401 { "error": { "code": "UNAUTHORIZED", "message": "..." }, "requestId": "..." }   // missing, wrong, revoked
404 { "error": { "code": "NOT_FOUND" } }     // unknown project, unknown channel, or token not for this project
404 { "error": { "code": "NO_RELEASE" } }    // only an authorized token of this project, and the channel has no pointer
429 { "error": { "code": "RATE_LIMITED" } }  Retry-After: 30
500 { "error": { "code": "INTEGRITY" } }     // wrong checksum: never serve corrupted data
503 { "error": { "code": "UNAVAILABLE" } }   // DB outage (Part 10 P10-R23). Project keeps last good copy or snapshot
```

```prisma
// Prisma sketch, not runnable
model DeliveryToken {
  id          String    @id                  // ULID
  projectId   String
  prefix      String    @unique @db.VarChar(16)   // first 12 chars, for lookup and leak scanning
  hash        String    @db.VarChar(64)      // sha256(token): 32 random bytes so no pepper needed
  label       String    @db.VarChar(60)
  channelName String?   @db.VarChar(30)      // P9.5: null = all channels of the project
  createdById String
  createdAt   DateTime  @default(now())
  lastUsedAt  DateTime?                       // with lastPackage, at most every 5 min, in after()
  lastPackage String?   @db.VarChar(20)      // from X-CMS-Package, updated with lastUsedAt (P9.3)
  revokedAt   DateTime?
  @@index([projectId])
}
model ProjectWebhook {
  projectId   String   @id
  url         String   @db.VarChar(500)      // https, no internal IPs
  secretCipher String  @db.VarChar(200)      // AES-256-GCM, key WEBHOOK_KEY_<n> via WEBHOOK_KEY_CURRENT
  keyVer      Int
  previousSecretCipher String? @db.VarChar(200)  // overlap window, then cleared
  enabled     Boolean  @default(true)
  updatedAt   DateTime @updatedAt
}
model Outbox {                                // created in the publish or channel.move transaction
  id           String   @id
  projectId    String
  channelName  String   @db.VarChar(30)
  releaseId    String
  channelRevision Int
  event        String   @db.VarChar(30)     // release.published | channel.moved
  status       String   @db.VarChar(10)     // pending | sending | sent | failed | stale
  lockedUntil  DateTime?                    // claim: pending -> sending where lock expired
  attempts     Int      @default(0)
  nextAttemptAt DateTime
  lastError    String?  @db.VarChar(300)     // truncated, no secrets
  createdAt    DateTime @default(now())
  sentAt       DateTime?
  @@index([status, nextAttemptAt])
}
```

```text
// ===== Webhook sent to the project =====
POST <project webhook url>
  X-CMS-Signature: t=1733650000,v1=<hex HMAC-SHA256(secret, t + "." + body)>
  { "event": "release.published", "project": "lil-p", "channel": "production", "releaseSeq": 13, "channelRevision": 7 }
// Project: verify signature, |now - t| <= 300 s, then only refresh its cache (still GETs delivery for the data).

// ===== Package: @parker2808/cms-core/release (ADR-38) =====
export function createDeliveryClient(opts: {
  baseUrl: string; token: string; project: string; channel: string;
  packageVersion: string; fetch?: typeof fetch; bundledSnapshot: ReleaseEnvelope;
}): { get(): Promise<{ envelope: ReleaseEnvelope; source: 'network' | 'cache' | 'bundled' }> };
// - validates the envelope with readRelease (zod + checksum); never accepts a lower seq or channelRevision than held
// - minPackage > packageVersion -> keep the nearest compatible copy, log a warning
// - network error, 5xx, 401 -> keep the last good copy, then bundledSnapshot
export function verifyWebhook(req: { headers; rawBody: string }, secret: string, nowSec: number): boolean;

// ===== Studio management (through defineRoute, permission delivery.manage) =====
GET  /api/studio/projects/{key}/delivery-tokens
POST /api/studio/projects/{key}/delivery-tokens          { label, channelName? }  -> token shown ONCE
POST /api/studio/projects/{key}/delivery-tokens/{id}/revoke
PUT  /api/studio/projects/{key}/webhook                  { url, rotateSecret? }   -> secret shown ONCE on create or rotate
POST /api/studio/projects/{key}/webhook/test
GET  /api/studio/projects/{key}/outbox?cursor=
POST /api/studio/projects/{key}/outbox/resync            // resend the latest event
```

## 6. Permissions

| Operation | Action or credential | owner | editor | viewer |
|---|---|---|---|---|
| Read a release via delivery | Project read token (not a session) | n/a | n/a | n/a |
| View, create, revoke tokens; configure webhook; test; resync | `delivery.manage` (defined in Part 2) | yes | no | no |
| View webhook delivery status on the Dashboard | `project.read` | yes | yes (status only) | yes (status only) |

- **P9-R27** Audit events: `delivery.token.create`, `delivery.token.revoke`, `delivery.token.revoked_use`, `delivery.webhook.change`, `delivery.webhook.rotate_secret`, `delivery.webhook.test`, `delivery.resync`. Never log a token or secret value.

## 7. Edge cases

| ID | Situation | Proposed handling |
|---|---|---|
| P9-E1 | Channel has no pointer, token authorized for this project | 404 `NO_RELEASE`; client uses the bundled snapshot (Part 3). Other missing cases stay `NOT_FOUND` |
| P9-E2 | Archived project | Still 200 with the frozen release (P3.2) |
| P9-E3 | Token of project A calls project B | 404 `NOT_FOUND`, same as a missing project |
| P9-E4 | Channel-limited token calls another channel | 404 |
| P9-E5 | Token revoked while the project runs | 401; client keeps last good copy and warns; owner sees it in audit |
| P9-E6 | Release needs a newer package than the project | Client keeps the nearest compatible copy; Studio sees it via `lastPackage` |
| P9-E7 | Wrong checksum in the DB | 500 `INTEGRITY`, not served, flagged on the Operations screen |
| P9-E8 | Webhook keeps failing | After 8 attempts `failed`, banner on the Dashboard, Resend button; project still refreshes by TTL |
| P9-E9 | Rotate webhook secret while rows pending | The previous secret stays valid for a short overlap window. Pending rows are signed with the current secret at send time. The project accepts either secret during the window |
| P9-E10 | Project clock skew | Beyond 300 s the webhook is dropped; project still refreshes by TTL |
| P9-E11 | Request bursts (many project instances) | 304 is cheap; limit 60 per minute; docs advise a 60 s cache |

## 8. Threats

| ID | Threat | Level | Mitigation |
|---|---|---|---|
| P9-T1 | Read token leak (commit, log) | high | Scannable prefix, hash storage, revoke and rotate, one-project scope, never in browsers, never in query |
| P9-T2 | SSRF via webhook URL | high | https only, connect to the checked IP, block mapped and metadata ranges (P9-R25), no redirects, timeout |
| P9-T3 | Probing which projects and channels exist | mid | Identical 404 for every unauthorized case; failed-auth rate limits |
| P9-T4 | Forged or replayed webhook | mid | HMAC with timestamp, 300 s window; body has no data |
| P9-T5 | Webhook secret leak from the DB | mid | Encrypted with an env-var key, versioned, rotatable |
| P9-T6 | CDN caches a response that carried a token | mid | `private, no-cache`; no `s-maxage` |
| P9-T7 | Replaying an old release to a project | low | Client rejects lower seq or revision |
| P9-T8 | Delivery overload | mid | ETag and 304, per-token limits, envelope max 1 MiB |

## 9. Wireframes (proposed, not human-approved)

**WF-9.1 Delivery tokens** (`/projects/lil-p/delivery`)
- Header "Delivery · lil.p"; owner only (`delivery.manage`); buttons "Create token" and "Webhook". Token is read-only and project-bound; value shown once at creation.
- Card Address (no CORS; tokens never in browsers): `GET /api/delivery/v1/lil-p/production`, `GET /api/delivery/v1/lil-p/staging`; header `Authorization: Bearer <token>`; call from the project's server, not the browser.
- Card Tokens (2 active): table Label | Prefix | Channel | Created | Last used | Package reported | Revoke. Rows: "lil.p production" `cmsd_7Hq2…` all channels, 1 Dec, 2 minutes ago, 0.2.0; "lil.p new (rotating)" `cmsd_k9Pa…` all channels, today, never used, -; "old" `cmsd_a1Bc…` staging, 2 Jun, 190 days, 0.1.0, chip "should rotate". Rotation: create a new token, update the project's env var, see the new one used, then revoke the old (P9.2).
- States: 0 tokens (project cannot read releases; create the first token); token just created (shown once, Copy button, warning it cannot be shown again); editor and viewer do not see this screen; archived project (tokens still work).
- Modal Create read token: Label (`lil.p production`), Channel limit chips all, production, staging; token display `cmsd_k9Pa••••` with Copy; suggested env var name `CMS_DELIVERY_TOKEN` (never shown again); button "Saved, close" (audit `delivery.token.create`, no value).
- Modal Revoke token: "The project using this token gets 401 and keeps its last good copy until a new token arrives." Buttons Revoke (audit `delivery.token.revoke`), Cancel.

**WF-9.2 Webhook and send status** (`/projects/lil-p/delivery/webhook`)
- Header "Webhook · lil.p"; note that the webhook only signals refresh; the source of truth is GET delivery; without a webhook the project refreshes by TTL.
- Card Configuration: URL `https://lil-p.example/api/cms/revalidate` (https only, no internal IP), toggle enabled, buttons "Rotate secret" (new secret shown once; the previous secret stays valid for a short overlap window) and "Send test" (signed ping, shows response code). Secret stored encrypted by `WEBHOOK_KEY_CURRENT` (ADR-39).
- Card Recent sends: table When | Event | Channel | Release | Status | Attempts. Rows: today 21:10 `release.published` production r13 sent 200, 1; 3 Dec 21:09 `release.published` production r12 sent 200, 2; 1 Dec 10:30 `channel.moved` staging r11 skipped: stale, 0; 28 Nov 09:00 `channel.moved` production r10 failed: 502, retry 12:00, 3, with button "Resend latest" (resync: creates a new Outbox row for the current pointer). Sent right after commit; retried at the next request with backoff 1, 5, 30 min, 2, 12 h, max 8; no cron.
- States: not configured (project still works via TTL; add a webhook to see releases sooner); persistent failure (red banner on Dashboard, Resend button); internal URL (rejected at save: address not allowed).

## 10. Tests, impact and order

| Test | Where |
|---|---|
| 200, 304, 401, 404 `NOT_FOUND`, 404 `NO_RELEASE` only for an authorized token, 429, 500 INTEGRITY, 503 `UNAVAILABLE` | route test with disposable DB |
| Token: hash, constant-time compare, revoke, channel limit | service test |
| Webhook: signature, time window, stale, SSRF (internal IP, redirect) | service test with fake DNS |
| Client: checksum, lower seq, minPackage, fallback to last good copy and snapshot | package test |
| k6 smoke and load: p95 200 under 300 ms, 304 under 100 ms, errors under 1% (proposed, unmeasured) | local or disposable DB; never production |

| Impact | Part |
|---|---|
| `createDeliveryClient`, `verifyWebhook`, `ReleaseEnvelope` in `./release` | Part 1 (v0.2.0) |
| `lastPackage` supplements hand-typed `packageVersion` | Part 3 (P3.4) |
| Outbox created in publish and channel.move transactions | Parts 3, 8 |
| Webhook encryption key, CSP, logs | Part 10 |
| lil.p uses the client and adds a webhook receiver route (PR in the lil.p repo) | Step S10 |

Order: S6, right after publish (S5). lil.p reads releases at S10 through a separate PR in the lil.p repo, needing owner approval.

## 11. ADRs (all proposed)

- **ADR-36 Pull with ETag, no CDN caching.** Decision: `private, no-cache` plus a strong ETag; the project caches itself. Alternative: CDN `s-maxage` caching (must vary by token, risks leaks, hard to refresh immediately). Trade-off: every poll hits a function, but 304 is cheap.
- **ADR-37 Per-project Bearer read token stored as sha256, with a prefix.** Decision: P9.1. Alternatives: rely on an unguessable URL (leaks via logs, not separately revocable); mTLS (unavailable on Hobby). Trade-off: the project must hold one secret.
- **ADR-38 The read client lives in the cms-core package.** Decision: `createDeliveryClient` in `./release`. Alternative: each project writes its own (forgets checksum and last-good fallback). Trade-off: more public package contract; correct dependency direction.
- **ADR-39 Webhook secret encrypted at rest; signature with timestamp.** Decision: AES-256-GCM with `WEBHOOK_KEY_<n>` and `WEBHOOK_KEY_CURRENT`. Rotation keeps the previous secret valid for a short overlap. Signature is `t` and `v1`. Alternatives: store plain (DB leak leaks secrets); hash (cannot sign); invalidate the old secret immediately (in-flight sends fail). Trade-off: one more key to rotate (Part 10).

## 12. Risks

| ID | Risk | Level | Mitigation |
|---|---|---|---|
| P9-K1 | `after()` and function runtime limits on Hobby | mid | Verify in S2; retry path at the next request |
| P9-K2 | DNS resolution for blocking internal IPs on Vercel | mid | Verify in S6; if not workable, allow only allowlisted hosts |
| P9-K3 | IP header and rate limiting | low | Reuse Part 2 approach (verify headers in S2) |

## 13. Open questions

P9.1 (read token required), P9.2 (no expiry; remind at 180 days), P9.3 (`X-CMS-Package`), P9.4 (no draft delivery), P9.5 (per project, optional channel limit): all default pending; see [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). WF-9.1 and WF-9.2 are proposed.

## 14. Part 9 acceptance checklist (for reviewers)

- [ ] P9-R11, P9-T1: tokens are stored only as hashes and never logged.
- [ ] P9-R25, P9-T2: SSRF controls cover redirects and DNS rebinding.
- [ ] P9-T3, P9-E3: every unauthorized or missing case returns an identical 404.
- [ ] P9-R21: no mechanism depends on Hobby cron.
- [ ] ADR-38: dependency direction is lil.p to cms-core only.
