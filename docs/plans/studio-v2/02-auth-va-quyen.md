# Part 2: Authentication and permissions (rev3)

Status: PROPOSAL, not approved. Part 2 of 10 of the cms-core Studio v2 plan set. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Item status vocabulary: **decided**, **default pending**, **proposed**.

## 1. Summary

- **P2-R1** Only accounts in the Studio allowlist enter, keyed by the immutable numeric GitHub id (not name, not email).
- **P2-R2** Sign-in is GitHub OAuth through Auth.js; sessions live in the DB so they can be revoked immediately.
- **P2-R3** Two permission tiers: workspace `owner` and `member` (project-scoped `editor` or `viewer`). v1 has one owner; the model already supports more people.
- **P2-R4** Every route and server action is authorized by one mandatory wrapper, with a script check in the gate.
- **P2-R5** CSRF defense: SameSite Lax, exact Origin check, and a **per-session CSRF token** (DB stores a hash).
- **P2-R6** Audit is append-only, written in the same transaction as the action, with a **peppered HMAC IP** in a separate table.
- **P2-R7** Delivery read tokens were deferred here; Part 9 now designs them. O is void so there is no write token.

Revision notes. 9 Dec 2026: phased plan and round-3 follow-ups. 8 Dec 2026: round-2 review fixes (R1 to R6). 8 Dec 2026: round-1 review fixes (F1 to F14). rev3 (8 Dec): P2.9 marked default pending (90 days, rotate pepper every 12 months or on suspected leak); delivery token design now in [Part 9](09-delivery-api.md). rev2 (t48u, 8 Dec): P2.1 to P2.8 recorded; P2.6 and P2.7 differ from the proposed defaults; ADR-10 and ADR-13 became decided; ADR-14 (CSRF token) and ADR-15 (hashed IP) added; schema adds `Session.csrfHash` and `AuditIp`; threats T6, T9, T12 changed and T19, T20 added.

## 2. Decisions and scope

| ID | Decision | Status | Consequence |
|---|---|---|---|
| P2.1 | Keep Auth.js, wrapped behind `server/auth` | decided | ADR-13; library-specific code only in `server/auth` |
| P2.2 | `Member` table; first owner from an env var | decided | ADR-10; `STUDIO_OWNER_GITHUB_ID` |
| P2.3 | No member invites in v1; hide the button | decided | Model and `can()` exist; "Add member" UI hidden |
| P2.4 | Editors do not edit shared data; owner only | decided | `draft.edit.shared` is owner-only |
| P2.5 | Session 7 days sliding, 30 days absolute cap | decided | Section 5 |
| P2.6 | Add a per-session CSRF token | decided (differs from default) | Section 7, ADR-14, `Session.csrfHash` |
| P2.7 | Audit stores a hashed IP | decided (differs from default) | Section 8, ADR-15, `AuditIp` table, pepper in env |
| P2.8 | Sign-in disabled on previews | decided | T9; previews have no auth env vars |
| P2.9 | Hashed-IP retention and pepper rotation | default pending | 90 days; rotate every 12 months or on suspected leak. Daily Hobby cron also deletes expired rows. Correct if the cron never runs |

Inherited decisions: Studio is `apps/studio` (Next.js 16, Vercel Hobby), own TiDB via Prisma 7, free services only (Part 1); Auth.js with GitHub OAuth first (question C keeps this); new Vercel project (Q) so one OAuth callback URL for production; migrations auto-run expand-only (S, ADR-09) so the first auth migration (new tables only) is valid; one shared release line with scoped items (N) so publish is owner-only in v1; no project write path (O void) and Studio does not know project blocks (U); thin route handlers (ADR-06).

| In scope | Out of scope |
|---|---|
| Sign-in flow, allowlist, roles, project permissions, sessions | Project and Channel model (Part 3; only references `projectId`) |
| Route handler, server action and preview route protection | Delivery read tokens (Part 9; section 9 only draws the boundary) |
| CSRF and session-related response headers | Full CSP, env inventory, backup, monitoring (Part 10) |
| Audit log model, events, write rules | Publish and rollback event content (Part 8 uses this skeleton) |
| Prisma schema for auth and audit, threats, 3 wireframes | Email/password, enterprise SSO, multi-workspace, self-made MFA (rely on GitHub) |

| Related part | Part 2 needs there | That part needs from Part 2 |
|---|---|---|
| 3 Projects and channels | `Project.id` for `ProjectMember` | `can()` with `projectId` |
| 8 Publish and rollback | Release entity; audit written in the same transaction | `release.publish`, `release.rollback`, `AuditLog.append` |
| 9 Delivery | How a project authenticates reads | Separate wrapper, no session; `delivery.manage` is owner-only |
| 10 Infrastructure | Env vars, OAuth App, audit backup, full CSP | Env var list and manual owner steps (section 13) |

## 3. Sign-in flow and allowlist

Studio has **one sign-in method: GitHub OAuth**. No passwords, no emails. The decision to admit is **not** GitHub's (anyone has a GitHub account) but the **Studio allowlist**, keyed by the numeric GitHub id. Any failure, including DB outage, leads to denial (fail closed).

Figure (proposed). Nodes: Browser, `/login`, GitHub OAuth, Callback, Studio, Session, TiDB, `/denied`. Edges: browser opens `/login`; user clicks to GitHub; GitHub returns `code` to callback; callback looks up id in TiDB; valid -> Session -> Studio; not found -> `/denied`.

| Step | What happens (proposed) | On failure |
|---|---|---|
| 1 | Open `/login`. Visitors without a cookie are redirected here (convenience, not a security layer) | - |
| 2 | Button: the auth library creates `state` and a check cookie and redirects to GitHub with scope `read:user` (set explicitly; the provider default also asks for email) | GitHub cancel: back to `/login` with a friendly message |
| 3 | GitHub returns `code` to `/api/auth/callback/github`; the library exchanges it for a profile and gets the **numeric id** | Bad state: deny, write failure audit |
| 4 | `signIn` looks up `Member` by `githubId`. P2-R12 runs first for the env owner id. Any other id must exist with `status = active`. Otherwise deny and write `auth.login.denied` (max one row per id per hour) | DB error: **deny** (fail closed) |
| 5 | Create or link `User` and `Account`, **drop the GitHub token** before writing, update `Member.login` and `lastLoginAt` | Write error: deny |
| 6 | Create `Session` in the DB (stores hash of token), set cookie, write `auth.login.ok` | - |
| 7 | Redirect to destination. The return parameter accepts **relative in-Studio paths only**; anything else is dropped | Go to Dashboard |
| Sign-out | POST, delete `Session` row, clear cookie, write `auth.logout` | - |

| ID | Allowlist rule | Reason |
|---|---|---|
| P2-R8 | Key is `githubId` (numeric), not GitHub name, not email | Names can change and be re-registered; emails can change or be unverified. The auth library had an email check before Unicode normalization (security advisory 7/2026), so email is not used |
| P2-R9 | Default deny: no active `Member` row means no entry | Everyone has GitHub; OAuth proves identity, not authorization |
| P2-R10 | Never enable account linking by email | Prevents account takeover via duplicate email |
| P2-R11 | Adding a member: owner types a GitHub name, server calls GitHub's public API for the id, **shows a preview (name, id, avatar)**, owner confirms, id is stored | Avoids typos of similar names; the id is what is stored |
| P2-R12 | A sign-in whose numeric id equals `STUDIO_OWNER_GITHUB_ID` is always made or kept an active owner, even when another owner already exists. Optional `STUDIO_OWNER_RESET=1` (Production env, the owner sets it and removes it after that sign-in) disables every other owner and deletes their sessions in one audited transaction | Recovery does not need a hand edit of `Member`. Agents never set the env var |
| P2-R13 | The denial screen uses one generic sentence for every reason | Strangers cannot probe who is a member; real reason is in audit |
| P2-R14 | The owner enables GitHub 2FA or passkey on GitHub | Studio cannot verify it; listed in threat T3 |

## 4. Roles and permissions

Workspace roles: `owner`, `member`. Project roles: `editor`, `viewer` via `ProjectMember`. Owner has every permission in every project. A member has rights only in assigned projects. Permissions are computed **per request** from the DB, never stored in the cookie, so revocation is immediate.

| Action (code name) | owner | editor (project) | viewer (project) | Notes |
|---|---|---|---|---|
| `project.read`: view project, drafts, releases | yes | yes | yes | Without permission return 404 so existence is not leaked. Release reads are filtered by P8-R24 |
| `project.manage`: create, rename, note, package version, archive, restore, image host allowlist | yes | no | no | Part 3. Allowlist feeds CSP `img-src` (Part 5 P5-R8) |
| `channel.manage`: add, delete, change policy | yes | no | no | Part 3 |
| `channel.move`: move a pointer when `reason` is not `rollback` | yes | no | no | Body `{ toReleaseId, reason, expectedRevision }` on `POST /api/studio/projects/:key/channels/:name/move` |
| `draft.edit`: edit project-scoped draft | yes | yes | no | One shared draft (B), so two people editing concurrently get 409 |
| `draft.edit.shared`: edit tokens, base components (shared scope) | yes | no | no | Shared scope affects every project (N); decided P2.4 owner only |
| `release.publish` | yes | no | no | One shared release line. Part 8 |
| `release.rollback`: `reason: 'rollback'` on the move route | yes | no | no | Same route and body as `channel.move`. Other reasons use `channel.move` |
| `members.manage` | yes | no | no | Part 2 |
| `delivery.manage` | yes | no | no | Part 9 |
| `settings.manage` | yes | no | no | Studio settings that are not project or delivery |
| `audit.read` | yes | no | no | Opening project audit to editors is post-v1 |
| `ops.read` | yes | no | no | Part 10 Operations screen |
| `ops.export` | yes | no | no | Part 10 paged export |

- **P2-R15** `can(actor, action, resource)` is a pure function: no DB reads, default deny, table-tested (role x action x resource kind). The Members screen **draws its matrix from this function** so UI and real permissions cannot diverge.
- **P2-R16** Invariants: at least one active owner always remains (checked in a transaction when demoting, disabling, deleting). A member cannot change their own role. Only owner changes roles. Every change is audited.
- **P2-R17** Extension: adding a role is a zod change on the `String` column, one matrix row, and a test group. No migration. Studio stores no DB enums (Part 10).
- **P2-R18** v1 has a single owner: the Add member button is hidden by default (decided P2.3). Model, `can()` and tests exist from day one.

**Implementation decision (10 Dec 2026, S2d fix r2, plan drift):** For `project.read` with `scope: 'shared'`, code grants any active member who has **at least one** `ProjectMember` assignment (unassigned members stay denied). Section 4 table rows describe per-project `project.read` with a `projectId`; shared-scope reads are specified in P2-R63. WF-2.3 matrix rows use the Members screen resource shape (`draft.edit.shared` uses shared only). Keep this code behavior unless the owner narrows shared reads in a future decision.

```ts
// server/auth/policy.ts: pure function, no DB reads, default deny.
type Actor = { memberId: string; role: 'owner' | 'member'; projects: Record<string, 'editor' | 'viewer'> }
type Action =
  | 'project.read' | 'project.manage' | 'channel.manage' | 'channel.move'
  | 'draft.edit' | 'draft.edit.shared'
  | 'release.publish' | 'release.rollback'
  | 'members.manage' | 'delivery.manage' | 'settings.manage' | 'audit.read'
  | 'ops.read' | 'ops.export'
type Resource = { projectId?: string; scope?: 'shared' | 'project' }

export function can(actor: Actor, action: Action, res: Resource = {}): boolean {
  if (actor.role === 'owner') return true                     // v1: one owner
  const pr = res.projectId ? actor.projects[res.projectId] : undefined
  switch (action) {
    case 'project.read': return pr !== undefined
    case 'draft.edit':   return pr === 'editor' && res.scope === 'project'
    default:             return false                          // everything else owner-only
  }
}
// Every service takes (actor, input). Without an actor it cannot be called (type-enforced).
```

## 5. Sessions

DB-stored sessions (not stateless JWT) so the owner can revoke a session or member immediately. Trade-off: one indexed TiDB query per request.

| ID | Property | Proposal | Reason |
|---|---|---|---|
| P2-R19 | Storage | `Session` table; cookie holds only a random token; DB stores **sha256 hash** | A leaked DB cannot replay tokens; revoke by deleting the row |
| P2-R20 | Cookie name and flags | `__Host-studio.session` in production; `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`. Plain name on local http | `__Host-` forces host-only and Secure; JS cannot read; Lax blocks cross-site POST |
| P2-R21 | CSRF token | Second cookie `__Host-studio.csrf` (HttpOnly, Secure, SameSite=Lax, Path=/, same lifetime); DB stores only `Session.csrfHash` | Section 7 (decided P2.6) |
| P2-R22 | Lifetime | 7 days sliding (refresh at most every 12 h) and **30 days absolute cap** from `createdAt` (decided P2.5) | Single-person tool: convenient without immortal sessions |

S2e note (10 Dec 2026): Auth.js may extend the session cookie `Expires` on session reads without applying the 30-day cap in application logic. Studio still enforces the cap in TiDB (`createdAt` plus 30 days): expired sessions are rejected and deleted even when the cookie looks fresh.
| P2-R23 | Per request | One joined query: Session, User, Member and assigned projects; **memoized per request** via React `cache()`; `disabled` or expired state is 401 | Revocation immediate; target at most +30 ms p95 (proposed, unmeasured) |
| P2-R24 | Revocation | Disabling or removing a member deletes all their `Session` rows in the **same transaction**. Owner has "sign out other devices" | No ghost-session window |
| P2-R25 | Expired-session cleanup | Delete at most 100 expired rows on each sign-in, and the same delete from the daily Hobby cron (Part 10). The design stays correct if the cron never runs | Do not depend on cron for correctness |
| P2-R26 | Not stored in `Session` | No IP (IP exists only in `AuditIp` as HMAC, section 8), no GitHub token; only a coarse device label such as "Chrome on macOS" | Less personal data (T12) |
| P2-R27 | Secret | `AUTH_SECRET` only in the Vercel Production env; never `NEXT_PUBLIC_`; never logged | `secrets-hygiene`. Sessions are in the DB so rotating the secret should only break in-flight sign-ins (verify in S2) |

## 6. Route handler and server action protection

Principle: **every route handler and every server action is a public endpoint and authorizes itself.** Do not rely on layouts or on `proxy.ts`. A server action is just a POST anyone can call; and middleware-bypass bugs (Next.js, 2025) and fail-open misconfiguration (Auth.js v5, advisory 7/2026) show that an edge filter must not be the only boundary.

Figure (proposed). Every request to `/api/studio/*` passes one wrapper `defineRoute`: 1 session (401), 2 Origin (403), 3 CSRF token (403), 4 strict zod (422), 5 `can()` (403 or 404); then `server/` service; then TiDB. `proxy.ts` sits in front but is not a boundary. The wrapper is separate from delivery (Part 9); credentials are not shared.

| ID | Rule | Enforcement (proposed) |
|---|---|---|
| P2-R28 | Wrapper `defineRoute({ action, input, handler })` for every `app/api/studio/**/route.ts`; `defineAction` for server actions | Fixed order: requestId, session (401), Origin and CSRF token for write methods (403), strict zod parse rejecting unknown fields (422), `can()` with the resource derived from input (403, or 404 if the project may not be seen), call service, map errors without stack traces |
| P2-R29 | Services take `actor` as a mandatory first parameter | The type blocks calling a service without an actor; no service reads the session implicitly |
| P2-R30 | `proxy.ts` only redirects cookie-less visitors to `/login` for UI pages | Not a security boundary. Matcher excludes `_next`, `/api/auth`, `/api/delivery`, `/api/health`, `/api/cron`, `/login`, `/denied`. No Prisma calls here |
| P2-R31 | Layouts and server components read the session to render | UI never decides permissions; a disabled button is convenience only, the server still checks |
| P2-R32 | Status codes: 401 not signed in or dead session; 403 lacks permission for something they know exists; 404 when the project may not be seen | No existence leaks; generic messages, details only in audit and logs |
| P2-R33 | Authenticated responses carry `Cache-Control: no-store` | CDN and bfcache do not keep session data |
| P2-R34 | `/preview/*` (iframe) also needs a session | Not an unauthenticated read path; `frame-ancestors 'self'` |
| P2-R35 | **`check-routes` script in the gate** lists every Studio route and server action and fails if one does not use the wrapper. `GET /api/cron/housekeeping` is the explicit allowlist exception (P2-R64) | Forgetting to protect a new route turns the gate red |
| P2-R35 (S2f2b C1b, deviation) | `app/api/auth/[...nextauth]/route.ts` (GET, POST): Auth.js CSRF (P2-R44, ADR-12) and unauthenticated sign-in; `defineRoute` would 401 before the handler without a session. `app/api/studio/session/csrf/route.ts` (GET, POST): `buildCsrfIssueResponse` and `checkStudioCsrfRouteOrigin` (ADR-14); partial deviation from P2-R28 as the only `/api/studio/**` route not using `defineRoute`; R6 enforced (`'use server'` exports must be single-declarator `export const` `defineAction` results with exactly one argument; multi-declarator exports fail; function-level directives rejected; no server-action allowlist). Action scan skips top-level `test/` and `scripts/`, dot directories, nested `node_modules`, and `src/generated`. Threat model: closed against inline function-level directive, non-wrapper export, `deps` injection through the second argument of `defineAction` (whose `DefineActionDeps` fields are `db`, `now`, `studioOrigin`, `headersForTest`, `logWrite`), a file in a scanned root the walker would otherwise skip, and CommonJS assignments (=, compound, destructuring targets, for-in/of heads, and the first argument of Object.assign) whose target is rooted at module or exports after unwrapping parentheses, type assertions, satisfies and non-null are rejected in use-server files; other ways to write to module.exports are not recognised (for example roots that are not a plain member chain such as comma or conditional operands, a wrapped Object callee, spread in Object.assign arguments, bracket callee, or postfix increment on module.exports; not an exhaustive list); not closed against the content of `config`, runtime behaviour of an action, or a file that is not a `'use server'` file. Explicit gate step `Studio check-routes` in studio-gate job gate (C2b); no cron allowlist entry because the route does not exist (P2-R64, P10-R28 (10-ha-tang-van-hanh.md)) | real-tree test run by pnpm studio:test (CI step Studio unit tests); explicit gate step done (step `Studio check-routes`) and enforcement is also the real-tree test |
| P2-R36 | **Contract test:** (route, method) x (anonymous, viewer, editor, owner) must equal the full matrix above, including `project.manage`, `channel.manage`, `ops.read` and `ops.export`. Includes the two-project release test (P8-R24) and the scope-resolution test (P2-R63) for token import, `GET /api/studio/tokens?scope=`, `GET /api/studio/components/:type?scope=` and `GET /api/studio/fragments?scope=` | Catches a wrapper that is present but declares the wrong action, and a release response that leaks another project |
| P2-R36 (S2f2b E, partial) | Synthetic-route matrix exists (14 actions plus a shared-scope project.read route x anonymous, owner assigned and unassigned, editor, viewer, unassigned member, member assigned elsewhere; handler runs only on allow). Real project and channel routes are covered since S3 P18 (`apps/studio/test/routes-permission-matrix.test.ts`: every method x anonymous, unassigned, viewer, editor, owner and a member assigned only to another project, with the rollback move reason and an archived restore included; discovery imports every route file under app/api and compares exported methods with the table). NOT proven: real route action declarations for the release, token, component and fragment routes (pending), swaps among owner-only actions (equivalent by construction; the matrix does not separate them), a write action weakened to `project.read` where the service repeats its check (survives), the two-project release test (P8-R24) and the P2-R63 token, component, fragment and token-import scope routes (pending until those routes exist), defineAction actions, which resource shape a real workspace route resolves | real test run by pnpm studio:test (CI step Studio unit tests) |
| P2-R37 | Delivery API does not use this wrapper and **ignores cookies**; conversely a delivery token cannot call `/api/studio/*` | Two surfaces, two credential types (Part 9) |
| P2-R63 | Scope or project in the path or query is resolved to a project id, then `can()`, then 404 if that project is not visible. Scope and project are never taken from the body | Shared rule for Parts 4, 5 and 6. `shared` is not a project id. It is the shared scope and uses `draft.edit.shared` or `project.read` as the route says |
| P2-R63 (S2f2a r4, structural) | `defineRoute` input is `{ query, params, body }`. `resolveResource` receives only `{ query, params }` so body keys cannot influence authz. Compile-time traps in `apps/studio/test/types/studio-route-resolve-traps.ts` plus `pnpm studio:typecheck:traps` enforce the split | Replaces the string contract test; same security intent as the row above. S2f2b K1: `defineRoute` rejects a body that declares `projectId` and any non-strict route part at definition time; query and params may declare it |
| P2-R43 (actions, r4) | `defineAction` may accept `projectId` inside parsed input for handler convenience, but membership is checked against that id **before** `can()`. `resolveResource` must not treat body `projectId` as the authz project unless the route already put it in query/path | Prevents smuggling a visible project id in JSON/FormData while `resolveResource` reads a hidden id from query |
| P2-R64 | `GET /api/cron/housekeeping` is the daily Vercel Hobby cron. It is not behind `defineRoute`. It accepts only `Authorization: Bearer <CRON_SECRET>`, compared with `timingSafeEqual`, otherwise 401. Deletes are bounded and idempotent: expired `Session`, old `RateLimitBucket`, `AuditIp` past retention, and `OpsError` beyond N. `check-routes` allowlists this route. A test rejects a missing or wrong secret. The route is excluded from the P2-R30 proxy matcher | Gate test. Correctness does not depend on the cron running (P2-R25, P2-R57) |

## 7. CSRF and response headers

**Decided P2.6 (differs from default):** add a **per-session CSRF token** (synchronizer token) alongside SameSite Lax and Origin checks. The server generates it, the DB stores only a hash, `defineRoute` and `defineAction` verify it on every write. Lesson kept from lil.p: compare Origin with **strict equality** against the configured address; no `startsWith`, no regex.

| ID | Layer | Applies to | How |
|---|---|---|---|
| P2-R38 | Cookie `SameSite=Lax` | all requests | Browser does not send the cookie on cross-site POST |
| P2-R39 | `Origin` check | POST, PUT, PATCH, DELETE to `/api/studio/*` | `Origin` must be present and **exactly equal** env `STUDIO_ORIGIN`; missing `Origin` is rejected |
| P2-R40 | `Sec-Fetch-Site` | same | If present it must be `same-origin` |
| P2-R41 | **Per-session CSRF token** | every write: route handlers and server actions | Random token bound to the session, DB stores a hash, compared with `timingSafeEqual` (tables below) |
| P2-R42 | No CORS, JSON | `/api/studio/*` | Custom header `X-Studio-Csrf` forces preflight; without CORS cross-site fetch is blocked |
| P2-R43 | Server actions | all actions | Next compares `Origin` with `Host`; still go through `defineAction`, token check and `can()` |
| P2-R44 | Auth library endpoints | `/api/auth/*` | Use the library's own CSRF token; do not mix with Studio's |
| P2-R45 | State-free GET | all routes | Sign-out is POST; an automated test blocks GETs with side effects. Exception: `GET /api/cron/housekeeping` (P2-R64) deletes expired rows because Vercel Cron only calls GET. It requires `CRON_SECRET` and is idempotent. The side-effect GET test allowlists only this route. |

| Token lifecycle | Design |
|---|---|
| Generate | At session creation (sign-in callback): 32 CSPRNG bytes, base64url. One token per session |
| Store | DB stores `Session.csrfHash` = sha256(token). The **raw token is not in the DB** so a DB leak does not leak tokens |
| Deliver | Cookie `__Host-studio.csrf` (HttpOnly, Secure, SameSite=Lax, Path=/, same lifetime as session). The authenticated layout server component reads it via `cookies()` and passes it into `CsrfProvider` (React context). The token never goes through URL, localStorage or logs; authenticated pages are `no-store` |
| Verify | The wrapper hashes the received token and compares with the `csrfHash` of the **current session**. The cookie is only a carrier; the decisive match is the DB hash, so an attacker who plants a cookie (cookie tossing, network attacker) cannot create a valid pair |
| Rotate | New at each sign-in (new session). On demand when the cookie is lost or desynced (below). A revoked session kills its token. **Not rotated per request** because multiple tabs would break |
| Reject | 403 `CSRF_INVALID`, audit `csrf.reject` (rate-limited), no detailed reason |

| Operation path | How the token arrives (proposed) |
|---|---|
| Route handler (fetch) | Header `X-Studio-Csrf` required on POST, PUT, PATCH, DELETE. **Not** accepted via query or body so it cannot leak into logs and referers. Client `apiFetch()` attaches it from `CsrfProvider` |
| Server Action from client code | Next does not allow custom headers on action calls, so the token is the **mandatory first parameter**: `defineAction` returns `(csrf, input)`. Hook `useAction(action)` passes it from `CsrfProvider`. TypeScript makes a missing token a compile error; the runtime still checks |
| Server Action via `<form action>` (no JS) | `<CsrfField />` adds hidden `_csrf`; `defineAction` reads `_csrf` from FormData |
| One verification function | Both paths use `verifyCsrf(session, token)`. `check-routes` guarantees every write route and action goes through `defineRoute` or `defineAction` |
| Desync (old tab, cleared cookie, rotated in another tab) | Server returns 403 `CSRF_INVALID`. Client calls `POST /api/studio/session/csrf` (Origin and session checked; returns a new token and resets the cookie) and retries **once**. A second failure shows a reload banner; unsaved changes are kept locally |
| Why the refresh path is safe | Cross-site POST carries no session cookie (Lax) and the attacker cannot read the response (no CORS) |
| Delivery and GET | No CSRF token (delivery uses no cookie; GET writes nothing) |

| Header | Proposed value | Notes |
|---|---|---|
| `Cache-Control` | `no-store` for authenticated responses | pages containing a token must not be cached |
| `Content-Security-Policy: frame-ancestors` | `'none'` everywhere, `'self'` on `/preview/*` | anti-clickjacking; full CSP in Part 10 |
| `X-Content-Type-Options` | `nosniff` | - |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | no internal path leaks to GitHub |
| `Access-Control-Allow-*` | not set | Studio serves no other site |

## 8. Audit log

Audit answers **who did what, when, with what result**. `AuditLog` is append-only: never updated or deleted. It is written **in the same transaction** as the change (publish, member change) so no change lacks a trace. **Decided P2.7 (differs from default):** store an HMAC-hashed IP; do not store user agent.

| Event group | Example `action` | Written when | Notes |
|---|---|---|---|
| Sign-in | `auth.login.ok`, `auth.login.denied`, `auth.logout` | every time | `denied` is at most one row per id per hour to avoid flooding |
| Session and CSRF | `session.revoke`, `session.revoke_all`, `csrf.reject` | every time | `csrf.reject` is rate-limited |
| Members | `member.add`, `member.role.change`, `member.disable`, `member.enable`, `project.member.set` | every time | `meta` holds old and new role |
| Release | `release.publish`, `release.rollback`, `channel.move` | every time | Content set by Part 8; same transaction |
| Settings | `settings.change`, `delivery.token.*` (Part 9) | every time | Never record secret values |
| Draft import | `draft.import` | when the owner writes an accepted token import into the shared draft | Not written for the preview-only call. `meta` holds accepted and ignored counts, never the CSS body |
| **Not written** | each draft autosave | - | Too many; drafts have `updatedBy` and `updatedAt`; publish records the changed item list |

| ID | Rule | Enforcement (proposed) |
|---|---|---|
| P2-R46 | Append-only | `AuditLog` repository has only `append` and `list`; eslint blocks `auditLog.update`, `updateMany`, `delete`, `deleteMany`; test. DB-permission enforcement is verified in S2 |
| P2-R47 | Minimal data | No user agent, no token, no secret value. `meta` max 2 KB, validated by a per-action zod schema |
| P2-R48 | On write failure | Written inside the change transaction: failure aborts the change (fail closed). Sign-in events are written outside the transaction: failure logs a warning and sign-in proceeds |
| P2-R49 | Who reads | Owner only. Audit screen filters by action, person, project, date; cursor pagination, 50 rows per page; every string escaped on display |
| P2-R50 | `AuditLog` retention | Never deleted in v1; JSON export to the owner's machine on a schedule (Part 10) |

Hashed IP design (P2.7):

| ID | Topic | Design (proposed) |
|---|---|---|
| P2-R51 | Where stored | Separate table `AuditIp(auditId, ipHmac, keyVer, at)`, 1-1 with `AuditLog`. Split so `AuditLog` stays immutable while personal data (even hashed) can be deleted by retention |
| P2-R52 | Hashing | `HMAC-SHA256(pepper, normalizedIp)`, hex. **Not a plain hash:** the IPv4 space is about 4.3 billion values, trivially reversible; an HMAC with a secret pepper is not, while the pepper stays secret |
| P2-R53 | Normalization | IPv4 as is. IPv6 truncated to the /64 prefix so temporary addresses of one device give one value |
| P2-R54 | Source of IP | Only headers set by Vercel, only when running on Vercel (which header Vercel guarantees to overwrite is verified in S2). Empty locally and in tests; never trust client-sent headers |
| P2-R55 | Pepper | Env vars `AUDIT_IP_PEPPER_1`, `AUDIT_IP_PEPPER_2`, ... and `AUDIT_IP_PEPPER_CURRENT`; values are **trimmed lowercase hex** decoding to at least 32 random bytes; Production only, **never** in DB, repo, logs or previews. Each row records the `keyVer` used |
| P2-R56 | Rotation | Add a new version and set `CURRENT`; old rows keep their old `keyVer`. When comparison is no longer needed **delete the old pepper**: old HMACs become unlinkable (privacy benefit, but cross-version comparison is lost). On suspected leak: rotate now and delete old `AuditIp`. Proposed schedule every 12 months (P2.9) |
| P2-R57 | Retention | Proposed **90 days** for `AuditIp` (P2.9). Opportunistic cleanup on sign-in (max 500 rows each time) and the same delete from the daily Hobby cron. The design stays correct if the cron never runs. `AuditLog` is untouched |
| P2-R58 | Use | Recognize sign-in from an unusual place (compare HMAC), incident investigation, and rate-limit key (`RateLimitBucket` uses the HMAC itself so **no raw IP is needed anywhere**) |
| P2-R59 | Privacy | An HMAC is still pseudonymous personal data. Only owner reads; the export **omits** `AuditIp` by default; no user agent in audit (sessions keep only a coarse device label so a person recognizes their sessions) |

## 9. Delivery API tokens: deferred to Part 9

How a project reads releases (read token or other) belongs to the delivery design. Part 2 only draws the boundary so Part 9 plugs in without reworking auth. O is void, so **there is no token for a project to write into Studio**.

| Part 2 guarantees | Part 9 decides |
|---|---|
| Delivery has its own wrapper, ignores cookies, cannot call `/api/studio/*` | Whether a read token is needed or an unguessable address suffices |
| `delivery.manage` is owner-only; every change writes audit `delivery.token.*` | `DeliveryCredential` model and its migration |
| Secret rule: secret values shown once, never in logs or audit | Expiry, rotation, prefix for leak scanning, rate limit |

Hint for Part 9 (not decided): read-only token tied to one project, shown exactly once at creation, stored hashed, with an identifying prefix, revocable and rotatable, with last-used time. Part 9 adopted this (see [09-delivery-api.md](09-delivery-api.md)).

## 10. Prisma schema sketch

Sketch for shape review, **not executed**. Every table is **new**, so the first migration is pure expand and fits S (auto-run on production deploy). Real schema is written in S2 with tests.

```prisma
// SKETCH, not runnable. Names and types are fixed when the migration is written in S2.
// No DB enums. WorkspaceRole, ProjectRole and MemberStatus are zod unions on String columns.
// Adding a value is a zod change, no migration.

// Auth library adapter tables (little data)
model User {
  id String @id @default(cuid())
  name String? @db.VarChar(120)
  image String? @db.VarChar(300)
  createdAt DateTime @default(now())
  accounts Account[]
  sessions Session[]
  member Member?
}
model Account {
  id String @id @default(cuid())
  userId String
  provider String @db.VarChar(40)            // "github"
  providerAccountId String @db.VarChar(40)   // NUMERIC GitHub id, immutable
  // No access_token / refresh_token columns: the adapter wrapper drops tokens before writing,
  // because Studio does not call GitHub after sign-in.
  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@unique([provider, providerAccountId])
  @@index([userId])
}
model Session {
  id String @id @default(cuid())
  tokenHash String @unique @db.VarChar(64)   // sha256 of the session cookie token
  csrfHash String @db.VarChar(64)            // sha256 of the CSRF token (raw token only in the CSRF cookie)
  userId String
  expires DateTime                            // sliding, max 7 days
  createdAt DateTime @default(now())          // anchor for the 30-day absolute cap
  lastSeenAt DateTime @default(now())
  uaLabel String? @db.VarChar(80)            // "Chrome on macOS", no IP
  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId])
  @@index([expires])
}

// Studio domain
model Member {                                // allowlist keyed by numeric id
  id String @id @default(cuid())
  githubId String @unique @db.VarChar(20)
  login String @db.VarChar(64)               // display only, refreshed at sign-in
  role String @default("member") @db.VarChar(16)   // zod: owner | member
  status String @default("active") @db.VarChar(16) // zod: active | disabled
  userId String? @unique                      // linked at first sign-in
  addedById String?
  createdAt DateTime @default(now())
  disabledAt DateTime?
  lastLoginAt DateTime?
  user User? @relation(fields: [userId], references: [id])
  projects ProjectMember[]
  @@index([status, role])
}
model ProjectMember {                         // per-project role (Part 3 defines Project)
  memberId String
  projectId String
  role String @db.VarChar(16)                     // zod: editor | viewer
  createdAt DateTime @default(now())
  member Member @relation(fields: [memberId], references: [id], onDelete: Cascade)
  @@id([memberId, projectId])
  @@index([projectId])
}
model AuditLog {                              // append-only
  id String @id @default(cuid())
  at DateTime @default(now())
  actorId String?                             // Member.id; null for system or strangers
  actorLogin String? @db.VarChar(64)         // snapshot of the name at that time
  action String @db.VarChar(60)              // "member.disable", "auth.login.denied"...
  targetType String? @db.VarChar(40)
  targetId String? @db.VarChar(64)
  projectId String? @db.VarChar(64)
  outcome String @db.VarChar(10)             // ok | denied | error
  requestId String? @db.VarChar(40)
  meta Json?                                  // max 2 KB, zod per action
  ip AuditIp?
  @@index([at])
  @@index([projectId, at])
  @@index([actorId, at])
  @@index([action, at])
}
model AuditIp {                               // separate: deleted by retention, AuditLog stays immutable
  auditId String @id
  ipHmac String @db.VarChar(64)              // HMAC-SHA256(pepper, normalized ip), not a plain hash
  keyVer Int                                  // pepper version used
  at DateTime @default(now())
  audit AuditLog @relation(fields: [auditId], references: [id], onDelete: Cascade)
  @@index([at])
}
model RateLimitBucket {                       // DB writes only after an auth-failure threshold
  key String @id @db.VarChar(120)            // "login:<ipHmac>" or "member.write:<id>", never a raw IP
  windowStart DateTime
  count Int
}
// A per-instance in-memory limiter runs first. A successful request does not write this table.
// Malformed delivery tokens are rejected before any DB access (Part 9). Housekeeping deletes old rows.
```

| Topic | Proposal |
|---|---|
| Auth library tables | `User`, `Account`, `Session` in adapter form. Wrap the adapter so `Session` stores a token hash and `linkAccount` drops the GitHub token. `VerificationToken` is not needed (no email sign-in) |
| Changes from t48u | `Session.csrfHash` (section 7) and table `AuditIp` (section 8). Both are new columns or tables so migrations stay expand |
| Foreign keys | Real foreign keys if TiDB free supports them stably; otherwise `relationMode = prisma` with the indexes above. **Verify in S2** |
| Enums | Studio uses no DB enums. These columns are `String @db.VarChar`. Adding a value is a zod change, no migration. Renaming or removing a value is an application change (question W) |
| Indexes | `Member.githubId` unique (hot sign-in path); `Session.tokenHash` unique (hot per-request path); four `AuditLog` indexes for the section 8 filters; `AuditIp.at` for retention cleanup |
| Sample data | Only clearly fake data (`@owner-demo`), local DB and tests only; never seed real people |
| `Project` | Defined in Part 3; `ProjectMember.projectId` references it |

## 11. Threats

Following `web-api-security-review`. **High** means a mitigation must exist before real users.

| ID | Threat | Mitigation (proposed) | Level |
|---|---|---|---|
| P2-T1 | A stranger with a GitHub account signs in | Numeric-id allowlist, default deny, fail closed; test | high |
| P2-T2 | GitHub name changed or reclaimed; duplicate email | Key by numeric id; no email; no linking by email | high |
| P2-T3 | Owner's GitHub account taken over | 2FA or security key on GitHub; session 7 days sliding, 30 days cap; revoke button; audit. A sign-in whose id equals `STUDIO_OWNER_GITHUB_ID` becomes the active owner. `STUDIO_OWNER_RESET=1` disables other owners and deletes their sessions in one audited transaction. Studio cannot verify 2FA itself | high |
| P2-T4 | A route or server action forgets the permission check (BFLA, IDOR) | Mandatory wrapper, `check-routes` in gate, contract test, services need `actor` | high |
| P2-T5 | Proxy or middleware bypass; misconfiguration opens access | Proxy is not a boundary; every route self-checks; pin a library version patched for the 7/2026 advisory | high |
| P2-T6 | CSRF against write routes and server actions | SameSite Lax, strict Origin equality, **per-session CSRF token (P2.6)** verified by wrapper, no CORS; tests for cross-site POST, missing Origin, missing or wrong token | high |
| P2-T7 | DB leak exposes sessions | DB stores token hashes only; DB URL Production only; short TTL | mid |
| P2-T8 | Open redirect after sign-in | Only relative in-Studio paths; test | mid |
| P2-T9 | Sign-in on preview deployments with wrong callback or leaked secrets | **Decided P2.8: sign-in off on previews.** The GitHub OAuth App has one callback; previews have no auth env vars or production DB URL. The fake sign-in this row once described (refused when `VERCEL_ENV` is set) is not built; the CI e2e harness uses a seeded session cookie instead, pending owner decision (see the E2E row) | high |
| P2-T10 | Secret leak (`AUTH_SECRET`, client secret, DB URL) | Production env only; no `NEXT_PUBLIC_`; no logging; agents never see values; rotation procedure in Part 10 | high |
| P2-T11 | Audit edited or deleted | Append-only repository, eslint, tests; DB permission check in S2; export to owner's machine | mid |
| P2-T12 | Audit holds personal data or injected strings | No user agent; IP only as peppered HMAC in `AuditIp` deletable by retention; `meta` through zod; escape on display | low |
| P2-T13 | Member list probed through error messages | One generic denial sentence; 404 instead of 403 for unseeable projects | mid |
| P2-T14 | Last owner locked out or self-escalation | Owner-remains invariant; only owner changes roles; no self role change; audit | mid |
| P2-T15 | Flooding audit or sign-in with denied attempts | One row per id per hour; `RateLimitBucket` rate limits at callback and member operations | low |
| P2-T16 | Credential mix-up between Studio and delivery | Two wrappers; delivery ignores cookies; delivery token unusable on `/api/studio/*` | mid |
| P2-T17 | Clickjacking of sign-in or write actions | `frame-ancestors 'none'`, `'self'` only on `/preview/*` | low |
| P2-T18 | Disabled member keeps an old session | Delete sessions in the same transaction as disabling; DB-checked session per request | mid |
| P2-T19 | CSRF token planted from outside (cookie tossing) or leaked | `__Host-` host-only cookie; verify by the **DB hash bound to the session**, not cookie-vs-header only; token never in URL, logs, referer; `no-store` pages; rotate at sign-in | mid |
| P2-T20 | Hashed IPs reversed after pepper or DB leak | Secret pepper HMAC (not plain hash); pepper Production only, versioned and rotated; 90-day retention; separate table deletable independently; on leak rotate and delete old `AuditIp` | mid |

## 12. Wireframes (proposed, not human-approved)

Three grey screens; data is fake. Approval state: WF-2.1, WF-2.2, WF-2.3 are all **proposed**.

**WF-2.1 Sign-in** (`/login`)
- Layout: centered card; title "cms-core Studio"; one-line note "internal tool, only authorized accounts"; single full-width primary button "Sign in with GitHub" (min height 44 px, visible focus, Enter activates); small print "reads public profile only (`read:user`); Studio does not read your repos and stores no GitHub token".
- No email or password fields (nothing to guess or stuff).
- States, each with one sentence and one action, no technical errors and no GitHub detail:

| State | Content | Action |
|---|---|---|
| Redirecting to GitHub | Button disabled "Redirecting..."; after 10 s show Retry | Retry |
| Cancelled at GitHub | No red error: "You cancelled sign-in. Press the button to try again." | Sign in with GitHub |
| Session expired | Top banner "Session expired, sign in again to continue. Local draft kept." | Sign in again (returns to the previous page) |
| Too many attempts | "Try again in 60 seconds"; countdown is text, not color | none |
| DB unreachable | Cannot check the list, so deny: "Cannot sign in right now, try again in a few minutes." | Retry |
| Odd return address | Return parameter accepts relative in-Studio paths only; anything else dropped, go to Dashboard | none |

- Demo links: allowlisted account goes to Members; non-allowlisted goes to Denied.

**WF-2.2 Access denied** (`/denied`, 403)
- Heading "This account has not been granted access". Same sentence for every reason (not in list, disabled, no project) so strangers cannot probe membership; real reason only in audit. Body: "You are signed in to GitHub as @github-name-demo. This account is not in Studio's list. Ask the owner to add you." Actions: sign out, retry.
- In-app 403 (signed-in member lacking permission): disabled buttons carry a text reason, not only dimming. Example: an editor or a viewer sees "Review & publish" disabled with chip "owner only"; opening the URL directly shows a 403 page inside the shell: "You can view (viewer) in project lil.p. Publish needs owner permission." with button "Back to Dashboard". Review is owner only in v1 (P8-R24).
- Other states: session revoked mid-work (next call 401: banner "Session was revoked", unsaved changes kept locally, no auto-retry, button "Back to sign-in"); member with no project (enters Studio, empty project list: "You are not assigned to any project. Ask the owner."); invalid CSRF token (banner "Request rejected because the security session changed. Reload and retry. Unsaved changes kept locally."; the client first auto-refreshes the token and retries once, banner only if the second attempt fails; no blame, no lost draft); permission lost mid-way (every route of that project returns 404, UI goes to Dashboard with a notice).

**WF-2.3 Members and permissions** (`/settings/members`, owner only)
- Header: "Members and permissions"; button "Add member" (hidden in v1 per P2.3; drawn to fix the shape early); tabs Members, My sessions, Audit.
- Members table columns: Member, Role, Project permissions, Status, Last sign-in, Actions. Sample rows: `@owner-demo` (you, id 1000001) owner, all projects, active, today 18:02, action "Demote"; `@editor-demo` (id 2000002) member, lil.p editor, active, 3 Dec 21:09, actions Edit and Disable; `@viewer-demo` (id 3000003) member, lil.p viewer, disabled, 28 Nov, action Enable (writes audit).
- Worst-case data: 30 members; 39-character GitHub name (ellipsis, full in tooltip); zero members besides owner; deleted project with a dangling permission (chip "project deleted"); horizontal scroll inside the table frame on narrow screens.
- Read-only permission matrix generated from `can()` (not hand-written). Rows, owner / editor / viewer: `project.read` yes, yes, yes; `draft.edit` yes, yes, no; `draft.edit.shared` yes, no, no; `project.manage`, `channel.manage`, `channel.move`, `release.publish`, `release.rollback`, `members.manage`, `delivery.manage`, `settings.manage`, `audit.read`, `ops.read`, `ops.export` are yes, no, no.
- My sessions table: Device (coarse label, no IP), Started, Last used, action Revoke; button "Sign out other devices".
- Modals: Add member (GitHub username input, avatar preview "GitHub id 2000002; Studio stores the id, not the name", role select member or owner, per-project role editor/viewer/none, buttons Add and Cancel; writes `member.add`); Disable `@viewer-demo` ("All their sessions are revoked immediately. They cannot sign in until you re-enable. Recorded in audit"; writes `member.disable`); "Cannot demote the last owner" ("At least one active owner must remain. Assign another owner first").

## 13. Tests, configuration and build order

| Type | What is checked | When |
|---|---|---|
| Unit, table-driven | `can()` for every role x action x resource kind; owner-remains invariant; return-parameter normalization | local gate |
| Route contract | Each Studio route x role returns exactly 401, 403, 404 or 2xx; `check-routes` | local gate |
| CSRF (P2.6) | Missing token, wrong token, another session's token, token after sign-out; server action without `_csrf`; cleared cookie then refresh; two tabs; a self-built cookie+header pair not matching the DB hash | local gate |
| Hashed IP (P2.7) | Same IP and pepper give same HMAC; different `keyVer` differs; IPv6 truncated to /64; no raw IP in DB, logs or `meta`; retention cleanup | local gate |
| Security | Cross-site POST, missing Origin, GET with side effects, disabled member's session, DB down means deny, odd return address | local gate |
| Owner recovery | Sign-in with `STUDIO_OWNER_GITHUB_ID` creates or keeps an active owner. `STUDIO_OWNER_RESET=1` disables other owners and deletes their sessions in one transaction and writes audit | local gate, disposable DB |
| Cron auth | `GET /api/cron/housekeeping` with a missing or wrong secret returns 401. A matching `CRON_SECRET` runs only the bounded deletes (P2-R64) | local gate |
| Integration | Sign-in, revoke, add and disable member on a disposable DB; migration from empty | local gate and path-filtered CI |
| E2E (Playwright) | Built as a **seeded session cookie**, not a test-only fake sign-in (no fake sign-in code in the app). Axe at 430 px on login, members and tokens. No screenshots and no 1280 px in CI. Deviation from this plan, owner decision pending (see 12 section 1) | `e2e` job in `studio-gate.yml` only (Part 10, item 4) |
| UI | Min 44 px buttons, `:focus-visible`, errors with `aria-live`, narrow screens scroll inside table frames | `web-interface-review` |

| Env var (names only) | Where | Secret? | Notes |
|---|---|---|---|
| `AUTH_SECRET` | Vercel, Production only | yes | random, long |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | Vercel, Production | secret yes, id no | from the GitHub OAuth App |
| `STUDIO_ORIGIN` | Vercel, Production | no | exactly one origin; used for the Origin check |
| `STUDIO_OWNER_GITHUB_ID` | Vercel, Production | no | numeric owner id. A matching sign-in is always an active owner |
| `STUDIO_OWNER_RESET` | Vercel, Production | no | Set to `1` for one owner sign-in, then remove. Disables other owners and deletes their sessions |
| `AUDIT_IP_PEPPER_<n>`, `AUDIT_IP_PEPPER_CURRENT` | Vercel, Production only | pepper yes, CURRENT no | random at least 32 bytes, versioned (section 8); not on previews |
| `CRON_SECRET` | Vercel, Production only | yes | Bearer secret for `GET /api/cron/housekeeping` (P2-R64). Not on previews |
| DB connection URL | Vercel, Production | yes | Part 10; never in repo, logs or previews |

- **P2-R60** Manual owner steps (agents never see values): create the GitHub OAuth App with callback `STUDIO_ORIGIN/api/auth/callback/github`; paste values into Vercel Production. Previews do not have these variables (decided P2.8).
- **P2-R61** S2 build order (proposed): (1) `can()` and tests; (2) auth schema and migration; (3) wire the auth library, wrap the adapter, spike Prisma 7 on TiDB; (4) `defineRoute`, `defineAction`, `check-routes`; (5) audit repository, `AuditIp` and pepper, `CsrfProvider`, `useAction`, `/api/studio/session/csrf`; (6) sign-in and denied screens; (7) Members screen; (8) e2e.
- **P2-R62** Unmeasured: +30 ms p95 session check and LCP at most 2.5 s on sign-in are proposed numbers measured in S2.

## 14. ADRs

Numbering continues after ADR-09 of Part 1.

- **ADR-10 (decided P2.2) Allowlist by numeric GitHub id in table `Member`.** Context: OAuth proves identity only. Decision: admission lives in `Member` keyed by `githubId`, default deny, first owner from an env var. Alternatives: by GitHub name (changeable); by email (untrusted, past bugs); list only in env vars (changes need redeploy). Trade-off: needs a table and screen; people can be added or disabled without deploy. Invite button hidden in v1 (P2.3).
- **ADR-11 (proposed; session lifetime decided P2.5) DB sessions; permissions computed per request by pure `can()`.** Decision: sessions in DB (hashed token), 7 days sliding, 30 days cap; permissions not in the cookie; `can()` pure and default deny; shared data owner-only (P2.4). Alternatives: stateless JWT (cannot revoke immediately); permissions cached in the session (stale after role change). Trade-off: one more query per request; immediate revocation and a single source for the matrix.
- **ADR-12 (proposed) Every route through a wrapper, gate checks it by script.** Decision: `defineRoute` and `defineAction` mandatory for `/api/studio/*`, performing the Origin and CSRF checks; `check-routes` and contract tests in the gate. Alternatives: rely on proxy or layout (bypassable); manual review (forgettable). Trade-off: one more abstraction; forgetting protection is a gate failure.
- **ADR-13 (decided P2.1) Auth library behind `server/auth`, replaceable.** Context: Auth.js v5 has no stable release and only security maintenance; the Better Auth team recommends Better Auth for new projects (read 8 Dec 2026). Decision: keep Auth.js as the owner decided, pin a patched version; all library-specific code in `server/auth`; allowlist, `can()`, audit, CSRF and the wrapper do not depend on the library. Alternatives: switch to Better Auth now; write a thin OAuth. Trade-off: a small wrapper layer; replacing the library touches one directory.
- **ADR-14 (decided P2.6) Per-session CSRF token, DB stores hash, verified in the wrapper.** Context: SameSite Lax plus Origin is enough for modern browsers but the owner chose an independent extra layer. Decision: each session has a random 32-byte token; DB stores sha256 in `Session.csrfHash`; HttpOnly cookie `__Host-studio.csrf` carries it, a server component feeds `CsrfProvider`; route handlers receive it in header `X-Studio-Csrf`, Server Actions as mandatory first parameter (hook passes it) or hidden `_csrf`; verified by comparing the DB hash, not just cookie vs header. Alternatives: Origin plus custom header only (old default); plain double-submit cookie (vulnerable to cookie tossing); token in localStorage (exposed to XSS, unreadable from server components). Trade-off: extra column, cookie, hook and refresh path; an independent CSRF layer that does not depend on browser behavior.
- **ADR-15 (decided P2.7) Audit stores IP as a peppered HMAC in a separate table.** Context: the owner wants IP in audit but not raw IP. Decision: `AuditIp` stores `HMAC-SHA256(pepper, normalized ip)` with `keyVer`; pepper is a versioned secret in the Production env; no user agent; proposed 90-day retention; `AuditLog` stays immutable. Alternatives: plain hash (reversible, IPv4 is small); raw IP (clear personal data); no IP (old default). Trade-off: one more table, pepper management and rotation; a trace of where sign-ins happen without raw IPs.

## 15. Risks and items to verify

| ID | Risk or unknown | Level | Mitigation |
|---|---|---|---|
| P2-K1 | Auth.js v5 still beta (5.0.0-beta.32 per 21 Jul 2026 notice), security maintenance only; past fail-open misconfiguration warning in v5 middleware. **Owner decided to keep it (P2.1)** | mid | Pin patched version, wrap behind `server/auth`, every route self-checks, behavior tests; library replaceable later |
| P2-K2 | Library Prisma adapter with Prisma 7 driver adapter on TiDB untried | mid | Spike in S2; if it fails write a small self-managed adapter (a few functions) |
| P2-K3 | TiDB free: foreign keys, secondary DB account (to block UPDATE on audit), regional latency unverified | mid | Verify in S2; design does not depend on them: audit immutability by code and tests, `relationMode` fallback |
| P2-K4 | Vercel Hobby limits (runtime, request count) with one session query per request unchecked | low | Memoize per request; measure in S2 |
| P2-K5 | GitHub OAuth App has one callback URL so previews cannot sign in | low | Decided P2.8: sign-in off on previews, protect previews with Vercel. Deviation, owner decision pending: e2e uses a seeded session cookie in CI only, and no fake sign-in is built (see the E2E row in the test table) |
| P2-K6 | IP pepper management: forgotten rotation, lost pepper (old HMACs unverifiable) or leak | mid | Versioned pepper in Vercel Production, rotation schedule in Part 10, 90-day retention bounds damage |
| P2-K7 | Multiple tabs and CSRF desync cause confusing 403s | low | Cookie shared across tabs; refresh and retry exactly once; clear banner; two-tab test |
| P2-K8 | Owner loses GitHub access (lost 2FA) | mid | Recover the account at GitHub, or set `STUDIO_OWNER_GITHUB_ID` to a new numeric id and sign in. If a hostile owner row remains, set `STUDIO_OWNER_RESET=1`, sign in once, then remove it. Export audit and releases to the owner's machine (Part 10) |
| P2-K9 | A single owner is a single point of failure | low | Accepted in v1 (solo); a second owner can be added, the model is ready |

### Decision notes (10 Dec 2026, S2e implementation)

- **P2-K1 / version pin:** `next-auth@5.0.0-beta.32` (ISC license) is the latest `beta` dist-tag on npm
  and the first patched release for fail-open misconfiguration
  [GHSA-8fpg-xm3f-6cx3](https://github.com/advisories/GHSA-8fpg-xm3f-6cx3) (fixed in beta.32; beta.0
  through beta.31 vulnerable). Transitive `@auth/core@0.41.3`. Peers accept Next 16 and React 19.
  Studio does not rely on middleware existence checks; wrappers and services remain the real boundary (P2-R4).
- **P2-K2 / adapter:** `@auth/prisma-adapter` is not used. A small adapter in
  `apps/studio/src/server/auth/studio-adapter.ts` maps Auth.js session APIs to the S2d Prisma schema
  (`tokenHash`, no OAuth token columns, placeholder `csrfHash` until S2f).
- **S2e fix r2 / pages.signIn and pages.error:** `pages.signIn` `/login` and `pages.error` `/denied`
  are wired in Auth.js config now; the routes ship in the screens PR (S2g). Until then, denials redirect
  to paths that do not exist yet. That is acceptable: no session is issued on deny.
- **S2e fix r2 / trustHost:** `trustHost: true` relies on Vercel host validation for deployed Studio.
  Pin `AUTH_URL` or `STUDIO_ORIGIN` when the Auth.js version documents safe pinning without breaking
  Preview; otherwise keep trustHost and document the reliance here.
- **S2e fix r2 / denied audit volume:** `auth.login.denied` is capped at one row per GitHub id per hour.
  Volume is bounded by real GitHub numeric ids attempting sign-in; shared `RateLimitBucket` comes in S2f.
- **S2e fix r2 / STUDIO_OWNER_RESET:** `parseOwnerReset` accepts only the exact string `1` (no trim).
  Remove the env var after the one recovery sign-in.
- **S2f1 / P1-a and P1-b:** Owner reset demotions use the same pessimistic owner roster lock as
  `disableMember`, with TiDB integration proofs for post-mutation rollback and owner-reset versus
  disable races.
- **S2f1 / AuditIp header (P2-R54):** `getClientIp` reads the exported constant `VERCEL_TRUSTED_CLIENT_IP_HEADER` (`x-vercel-forwarded-for`,
  not an env var); verify the Vercel-overwritten header name in spike S2h (row I1, checklist procedure).
  Never use `x-forwarded-for` as trusted input.
- **S2f1 / proposed ops defaults (P2.9 pending):** `RateLimitBucket` threshold 5 failures per 15
  minutes (in-memory below threshold); `AuditIp` retention 90 days with batches of 500. Measure in ops.
- **S2f2a / member.remove audit:** Section 8 table omits delete; P2-R16 requires audited deletes. Code
  uses `member.remove` with empty meta (same transaction as `StudioTx.removeMemberRows`).
- **S2f2a / CSRF routes (r2):** `GET /api/studio/session/csrf` is read-mostly bootstrap (P2-R45):
  matching `__Host-studio.csrf` cookie vs `Session.csrfHash` returns the same token without a DB
  write; absent cookie issues once; mismatch returns 403 (client uses POST refresh). On GET, Origin may be absent only
  when Sec-Fetch-Site is exactly `same-origin` (browsers omit Origin on same-origin GET; page script cannot set
  Sec-Fetch-Site, although this GET may write Session.csrfHash on first issue); POST always requires Origin. A present Origin must equal the configured origin, and
  Sec-Fetch-Site, if present, must be `same-origin`. Cookie Max-Age follows session `expires`; cleared on
  sign-out. First plain token after sign-in: adapter stores only the hash; browser receives the
  cookie via GET bootstrap (or POST refresh). `POST .../csrf` rotates once on desync (section 7).
  S2f2b ships `CsrfProvider` auto-retry once.
- **S2f2b H2a / CSRF rotation limit (deviation, section 7):** rotation (`POST` refresh and `GET` first issue) is limited to 5 per member per instance per fixed 15-minute window (key: HMAC of `csrf.refresh:` + memberId). Over the limit: 429 `RATE_LIMITED`, no rotation, cookie or audit row. Limiter error: 503. This is not a global limit. The `csrf.refresh` audit row (section 8) follows in H2b.
- **S2f2b H2b / `csrf.refresh` audit (deviation, section 8):** section 8 does not list `csrf.refresh`; this note records it. Each successful rotation (POST refresh and GET issue) writes one row in the same transaction as the rotation (P2-R48): `actorId`, `actorLogin`, `targetType: session`, `targetId: sessionId`, `outcome: ok`, no meta, no token or hash in the `AuditLog` row. Audit or rotation failure: 503, no cookie, no rotation. Not covered: the first bootstrap after each sign-in spends a slot; a failed upsert, rotation or audit also spends a slot; the cross-instance bound is up to about 5N per window. `csrf.refresh` records no request id. Since S2x-B3 it also writes an `AuditIp` row (IP HMAC) in the same transaction when a trusted IP and the pepper are present; with no pepper only the `AuditLog` row is written (S2x-B1). An `AuditIp` write failure gives 503 like any audit failure.
- **S2x-B1 / audit IP fail-soft (P2-R48, P2-R51 to R58 implementation):** when the pepper is missing or invalid, `appendAuditLog` writes the `AuditLog` row, skips `AuditIp`, and logs one `audit.ip.skipped` warning (`code: pepper_unavailable`). The IP and the error text are never logged. The spec is silent on a missing pepper: P2-R48 covers audit write failure only. The choice is **pending owner confirmation**. A database failure on the `AuditIp` write still throws.
- **S2x-B2 and B3 / member writers:** the S2g PR10 member disable and enable actions call `setMemberStatus` with `clientIp` and `requestId`, so their audit rows carry both (the IP as an HMAC). `disableMember` (`member-status-service.ts`) is still used by tests only. `removeMember` (`member-removal-service.ts`) has no production caller, so no `clientIp` reaches it and it writes no `AuditIp` row. Wire `clientIp` with its route.
- **S2f2a / env owner (P2-R12):** `removeMember` may remove the env-owner member only when another
  active owner remains; sign-in with `STUDIO_OWNER_GITHUB_ID` recreates active owner via existing
  sign-in policy.
- **S2f2b G2 / removeMember actor (Q8):** `removeMember` requires the actor to be an active owner, checked
  inside the transaction under the owner lock; otherwise `RemoveMemberError` code `forbidden` and no
  delete or audit row. The caller-side `members.manage` check (`defineAction`) comes with the Members screen.

## 16. Open questions

P2.9 (default pending): see [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).
Wireframes WF-2.1, WF-2.2, WF-2.3 are proposed.

## 17. Part 2 acceptance checklist (for reviewers)

- [ ] P2-R4, P2-R28 to P2-R37: no write route or action can bypass the wrapper; `check-routes` covers server actions.
- [ ] P2-R41, ADR-14: CSRF verification compares against the DB hash of the current session.
- [ ] P2-R51 to P2-R59: no raw IP stored anywhere, including `RateLimitBucket`, logs and `meta`.
- [ ] P2-R37, P2-T16: delivery credentials cannot reach `/api/studio/*`.
- [ ] Section 3 fail-closed behavior also holds for DB outage and for previews (P2.8).
- [ ] All new tables are expand-only (ADR-09, question W).
