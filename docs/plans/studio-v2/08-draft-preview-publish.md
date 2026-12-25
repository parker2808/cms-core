# Part 8: Review, publish, releases, preview, rollback

Status: PROPOSAL, not approved. Part 8 of 10. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

Revision notes. 8 Dec 2026: round-2 review fixes (R1 to R6). 8 Dec 2026: round-1 review fixes (F1 to F14).

## 1. Summary and scope

- **P8-R1** Common backbone for Parts 4 to 7: **one shared draft** (question B), a **Review** with diff and checks, **publish** as one transaction that creates an **immutable release** and moves `latest` channels, an **isolated preview iframe**, and **rollback**.
- **P8-R2** A release is a full snapshot of every published item; identical content is merged by checksum (`ItemBlob`).

| Based on | Source | Consequence |
|---|---|---|
| One shared release line, scoped items; immutable release | decided N, ADR-04 | One release holds shared and all projects' items |
| One shared draft, compare-and-swap `revision` | question B (default pending) | No branches; two editors on one item meet 409 |
| `latest` channels follow, `pinned` hold | question E (default pending), Part 3 | Publish moves latest channels in the same transaction |
| Archived project: channels frozen, drafts not released | P3.2 (default pending) | Publish skips items of archived projects |
| Only owner publishes and rolls back | decided (Part 2, `release.*`) | Review is owner only in v1 (P8-R24). Editors and viewers have no access |
| Per-session CSRF token on all writes | decided P2.6 | Publish and rollback go through `defineRoute` |

| In scope | Out of scope |
|---|---|
| Draft, revert, Review, diff, checks, publish, history, compare, rollback, restore-to-draft, preview | Sending releases to projects, webhooks (Part 9) |
| Tables Draft, ItemBlob, Release, ReleaseItem; locks and conflicts | Backup and export (Part 10) |

## 2. Draft and release rules

Figure (proposed): only Draft and channel pointers are mutable. Publish copies every item into a new Release; identical content shares an `ItemBlob`. Entities: Draft (kind, scope, key, doc, revision), Release (immutable: seq, checksum, notes, minPackage), ReleaseItem (immutable: kind, scope, key, blobChecksum), ItemBlob (by checksum), Channel (Part 3: releaseId, policy).

| ID | Rule | Proposal | Reason |
|---|---|---|---|
| P8-R3 | One draft per (kind, scope, key) | Unique; saved by compare-and-swap on `revision` | Matches `DraftAutosave`; no silent overwrite |
| P8-R4 | What counts as a change | Draft checksum differs from the item's checksum in the latest release | No separate dirty flag |
| P8-R5 | Full snapshot | Every release lists **all** published items, not only changed ones | One release is enough to read; rollback and diff simple |
| P8-R6 | Merge duplicates | `ItemBlob` keyed by sha256 of canonical JSON (ADR-32) | No data duplication per publish; fits TiDB free |
| P8-R7 | Immutability | The repository exposes only create and read for Release, ReleaseItem, ItemBlob; checksum re-verified on read | Part 1 |
| P8-R8 | Limits | Doc 256 KiB, 500 nodes; release 1 MiB (proposed, unmeasured) | Part 1; TiDB JSON column limits verified in S2 |
| P8-R9 | Retention | Keep everything in v1 (P8.4) | Roll back to any version |

## 3. Review and publish

- **P8-R10 Review** computes the change list, a per-field diff (canonical JSON plus `microdiff`), before and after preview, checks, per-channel impact, and `draftSetChecksum` (hash of the sorted id and revision list).
- **P8-R11** **Publish all** changes at once (P8.2). To leave an item out, **Revert** it to its version in the latest release.
- **P8-R12 Blocking checks**: zod, `readTree`, `validateTreeForPublish` (exactly one h1, counts `providesH1`), policy, SEO in two languages, body-text contrast per project (P4.4), size limits, fragment expansion (Part 6). **Warnings**: `minPackage` above a project's declared version, UI-component contrast.
- **P8-R13 Double-click and races**: `Idempotency-Key` plus a hash of the request body. The same key and the same body return the already created release. The same key with a different body returns 422. `draftSetChecksum` still returns 409 when the draft changed after Review opened. `Release.seq` is unique so of two concurrent publishes only one wins (ADR-35).
- **P8-R14** Publish relies on unique `Release.seq` and compare-and-swap. That works under TiDB pessimistic mode (the default `tidb_txn_mode` since 3.0.8) and under optimistic mode. S2 verifies `tidb_txn_mode`. On a write conflict or a lock timeout, retry once, then return 409. As built the retry is narrower (busy codes 1205, 1213, 9007 and P2034 only, within 15 s, never P2028); see the drift list in section 5. Concurrency and migration tests run on a TiDB container (P10.3).
- **P8-R15** Release notes optional; Studio suggests notes from the diff (P8.3).
- **P8-R16** After commit: the Outbox row is already in the same transaction; webhook delivery per Part 9.

## 4. Preview and rollback

| ID | Topic | Proposal |
|---|---|---|
| P8-R17 | Preview iframe | `/preview` in an iframe with `sandbox="allow-scripts"` (no `allow-same-origin`): opaque origin, no cookies, cannot call APIs. Handshake: each load has a nonce. The iframe sends `ready`. The parent posts only to `iframe.contentWindow`, and only after a `ready` whose `event.source === iframe.contentWindow`. A second `load` makes the parent stop and reload the frame. Anchors are inert in preview (clicks are intercepted). The parent listener accepts a message only when `event.source` is the frame and `event.origin === 'null'`. The iframe validates with zod, then `renderTree` (ADR-33) |
| P8-R18 | `/preview` CSP | `frame-ancestors 'self'`, `script-src 'self'` with no nonce (as built: the shell has no inline code), `form-action 'none'`, `connect-src 'none'`. All other routes use `frame-ancestors 'none'` (Parts 2, 10) |
| P8-R19 | "View as project" | Applies the project's Studio overrides; no code overrides or project-specific blocks (U); slots show a sample frame. The screen states this limit |
| P8-R20 | Modes | Draft, Draft vs release, a past release; 390, 768, 1440 px; light and dark. **As built:** Draft, Draft vs the latest release (before and after) and the latest release; a past release is not built |
| P8-R21 | Channel rollback | Move the channel pointer to an older release, write `ChannelMove` reason rollback (Part 3). A `latest` channel advances again at the next publish; the dialog suggests switching it to `pinned` (P8.1) |
| P8-R22 | Restore to draft | Copy a release's items into draft (overwrites, needs confirmation, compares `draftSetChecksum`), then publish normally. This is the "rollback creates a new release" path from the older UX plan |

## 5. Data and API sketch

```prisma
// prisma sketch, not runnable. All tables new -> expand migration (question S).
model Draft {
  id         String   @id @default(cuid())  // cuid as built
  kind       String   @db.VarChar(16)       // tokens | component | fragment | page
  scope      String   @db.VarChar(40)       // 'shared' | projectKey
  key        String   @db.VarChar(64)
  doc        Json
  checksum   String   @db.VarChar(64)       // sha256 of canonical JSON
  revision   Int      @default(0)           // compare-and-swap (question B)
  updatedAt  DateTime @updatedAt
  updatedById String
  @@unique([kind, scope, key])
  @@index([scope])
}
model ItemBlob {                            // content shared by checksum (ADR-32)
  checksum  String   @id @db.VarChar(64)
  doc       Json
  sizeBytes Int
  createdAt DateTime @default(now())
}
model Release {                             // append-only
  id          String   @id @default(cuid())
  seq         Int      @unique              // r12, r13
  checksum    String   @db.VarChar(64)      // sha256 of the canonical manifest { schemaVersion: 1, items: [kind, scope, key, checksum] }, sorted
  notes       String?  @db.VarChar(2000)
  minPackage  String   @db.VarChar(20)
  itemCount   Int
  sizeBytes   Int
  idempotencyKey String @unique @db.VarChar(64)
  bodyHash       String @db.VarChar(64)     // sha256 of the request body stored with the key (P8-R13)
  createdById String
  createdAt   DateTime @default(now())
}
model ReleaseProjectChecksum {              // written once per (release, project) at publish (P9-R4)
  releaseId  String
  projectKey String @db.VarChar(40)
  checksum   String @db.VarChar(64)         // sha256 of items whose scope is shared or this project; the 'shared' row covers shared items only
  @@id([releaseId, projectKey])
}
model ReleaseItem {                         // append-only
  releaseId    String
  kind         String @db.VarChar(16)
  scope        String @db.VarChar(40)
  key          String @db.VarChar(64)
  blobChecksum String @db.VarChar(64)
  @@id([releaseId, kind, scope, key])
  @@index([blobChecksum])
}
// Outbox: defined in Part 9. S5 writes no Outbox row; S6 adds it to publish and to channel moves.
// Channel.releaseId: no SQL foreign key (as built; relationMode = "prisma"). Services check that a release exists.
// Release rows are never deleted. The migration has no guard query and no -- fk-check note (see section 5 drift).
model ReleaseHead {                         // as built (S5 D1, not in the first sketch): the publish serialisation point, one row id 'head'
  id        String  @id @db.VarChar(16)
  releaseId String?
  seq       Int     @default(0)
}
```

```text
Publish (as built, S5 P7 and P9b: one transaction; unique seq and key, compare-and-swap; a busy error is retried once within 15 s, then 409 busy)
 1. can(release.publish) before any read (owner only); strict body { draftSetChecksum, notes? }; Idempotency-Key is a lowercase UUID (422 otherwise); CSRF and Origin as on every write
 2. lock ReleaseHead (INSERT ... ON DUPLICATE KEY UPDATE, then FOR UPDATE); locking read of the release by Idempotency-Key: the same body hash returns { id, seq } (201, replayed), another body 422 idempotency_mismatch; then locking reads of projects, latest channels of active projects, drafts, and the latest release with its items (each doc must hash to its blobChecksum)
 3. snapshot: each draft sanitised (orphans only warn; an unreadable or partly invalid value blocks); archived scopes copied from the previous release; draftSetChecksum mismatch 409 stale; a blocking check 422 checks_failed; no change 422 no_changes
 4. ItemBlob createMany(skipDuplicates); Release create (seq = head.seq + 1; a unique violation is 409 stale); ReleaseItem createMany for EVERY published item (full snapshot); read back every item with a locking read (each doc re-hashed, manifest compared); ReleaseProjectChecksum createMany (one row per project, archived included, and 'shared'); head advanced by a raw UPDATE with the affected-row count checked
 5. audit release.publish { releaseId, seq, itemCount, movedChannels }; then the latest channels of active projects move (one raw UPDATE with the locking read's predicate, affected rows checked against the locked rows) and get one ChannelMove createMany. No Outbox row in S5 (S6 adds it). Any error after the first write rolls the whole transaction back.

GET  /api/studio/review                            -> { head, canPublish, draftSetChecksum, releaseChecksum, itemCount, sizeBytes, changes, diff, checks, channels } (owner only; replaces the removed GET /api/studio/drafts?changed=1)
POST /api/studio/drafts/tokens/:scope/default/revert   { expectedRevision }   -> the latest release's document; :scope is a project key, or the /shared/ route; 422 no_release before the first release
POST /api/studio/releases   Idempotency-Key: <uuid> { draftSetChecksum, notes? }   -> 201 { id, seq }
GET  /api/studio/releases?cursor=                  -> { releases, nextCursor }, newest first, 20 per page (no limit parameter)
GET  /api/studio/releases/:id   |   GET /api/studio/releases/:id/diff/:other
POST /api/studio/releases/:id/restore-to-draft     { expectedDraftSetChecksum }   (owner: release.rollback and draft.edit.shared)
Channel rollback = POST /api/studio/projects/:key/channels/:name/move { toReleaseId, reason: 'rollback', expectedRevision } (Part 3; the move route)
  reason 'rollback' requires release.rollback. Any other reason requires channel.move.
```

- **P8-R24** For a non-owner, every release detail, diff, review, preview-of-release and download response contains only items whose `scope` is `shared` or one of the caller's assigned project keys. Download JSON and Review are owner-only in v1. A viewer of project A sees none of project B's items in any release response.

### S5 as built: drift from this part (D1, 25 Dec 2026)

Checked against `main` at 74a8e83 (PRs #194 to #214). Where the text above and the code differ, the code ships; this list says how.

- **No SQL foreign key.** `Channel.releaseId`, and every relation in `prisma/schema.prisma`, has no SQL foreign key: `relationMode = "prisma"`, and no migration on `main` has `FOREIGN KEY`. Services check existence; release rows are never deleted. Parts 3 and 10 say the same.
- **`ReleaseHead`** is in the S5 migration and is not in the first sketch. It has one row, `id = 'head'`, with `releaseId` and `seq` (default 0). It is the publish serialisation point. The lock helper creates it with `INSERT ... ON DUPLICATE KEY UPDATE` and then takes `FOR UPDATE`; only a raw `UPDATE` with an affected-row check writes it, and no Prisma delegate exists for it. Without this row, `max(seq) + 1` can miss a release published while a project or channel is being created.
- **Head-first order.** Create project, add channel and change policy take the head lock first (`ReleasePort.lockNewest`), then their project. Revert takes the head lock first as well, because it must name the latest release. Move and rollback take no head lock (they read the release by exact id): releases are immutable.
- **Checksums.** The release checksum is sha256 of the canonical manifest `{ schemaVersion: 1, items: [{ kind, scope, key, checksum }] }`, items sorted. `ReleaseProjectChecksum` has one row per project (archived included) and one row with `projectKey = 'shared'` (shared items only). A project with no row, because it was created after that release, falls back to the `shared` row for delivery (Part 9, P9-R4).
- **`draftSetChecksum`** is sha256 of the canonical `{ baseSeq, changes, channels }`. `changes` is `[draftId, revision]` for each changed, non-archived draft; `channels` is `[projectKey, channelName, releaseId]` for each `latest` channel of an active project. It is not `sha256(sorted (id, revision))`. A channel added or repointed after Review opened therefore answers 409 `stale` (the confirm dialog names those channels).
- **Busy and timeouts.** A busy error (1205, 1213, 9007, P2034) is retried once, only when less than 15 s have passed since the first attempt. P2028 is never retried. A busy error that remains answers 409 `busy`. The size counted before the transaction is the previous release's items, plus all drafts, plus the latest channels of active projects. The transaction timeout is `min(18000, 10000 + 10 × size)` with `maxWait` 5000. The route sets `maxDuration = 60`. The duration at 200 items is not measured on Hobby (P8-K1; owner run V1, Part 12).
- **Checks.** Blocking: an unparseable or invalid stored value, an item kind or key the release does not know, a render failure, body text under 4.5:1 for the shared layer and each active project in light or dark, a document over 256 KiB, a release over 1 MiB (the largest items are named), and no change. Warnings: orphan names, UI contrast under 3:1, and a project whose declared `packageVersion` is missing, not plain semver, or below `0.2.0`. Only token drafts exist; the page, component, fragment, SEO and h1 checks come with S7, S8 and S11.
- **Integrity (P8-E10).** A stored checksum that does not match answers 500 with no internal text. The failed transaction rolls back first. Then one `OpsError` row (route `releases`, code `RELEASE_INTEGRITY`) and the audit row `release.integrity_failed` with meta `{ seq }` are written. Publish, the history reads, restore and revert use this path. The review route and the owner-actions reads only write a structured log line: they write no `OpsError` row and no audit row. The Operations-screen flag is not built (S9).
- **Audit.** `draft.revert` and `release.restore_to_draft` are in `AUDIT_ACTIONS`. The `release.publish` meta is `{ releaseId, seq, itemCount, movedChannels }`, with no document and no notes.
- **Review route.** `GET /api/studio/review` replaces `GET /api/studio/drafts?changed=1`, which does not exist. Its body is the review object itself: `{ head, canPublish, draftSetChecksum, releaseChecksum, itemCount, sizeBytes, changes, diff, checks, channels }`. The before and after sample is not in this response; the `/review` page builds it on the server.
- **Release list.** `GET /api/studio/releases?cursor=` returns `{ releases, nextCursor }`, newest first, 20 per page. There is no `limit` parameter and no `hasMore`.
- **Revert.** Both revert routes take `{ expectedRevision }`. Before the first release the answer is 422 `no_release` and nothing is written. An archived project is 409. An item absent from the release becomes an empty document. A stored blob that fails its checksum is recorded as an integrity failure, as restore and publish record theirs.
- **Restore.** `POST /api/studio/releases/:id/restore-to-draft` takes `{ expectedDraftSetChecksum }`. Archived scopes are skipped and listed. The orphan and invalid names dropped from each restored document are returned. An unknown release id is 404, whatever the checksum.
- **Non-owner reads** omit `notes`, `checksum` and `createdById`. Every release read verifies blob checksums and the manifest checksum.
- **Preview.** `/preview` is a route handler (`app/preview/route.ts`), not a page. Its CSP is `script-src 'self'`, `style-src 'self'`, `connect-src 'none'`, `frame-ancestors 'self'` and `sandbox allow-scripts`, with no nonce: the shell has no inline code and loads one static script, `/preview-frame.js`. The parent is `/preview-view?project=KEY` (the WF-8.3 path below is not `/preview?project=`). `can(project.read)` runs before any draft or release read; an unknown or not-allowed project is 404. The modes are draft, draft vs the latest release, and the latest release; a past release is not built (P8-R20).
- **Screens.** `/review` has the publish and revert dialogs (owner). `/releases` has compare, and for the owner a release page with "Move a channel to rN" and "Restore rN to drafts" (the wireframe's "Roll back" wording is not used, because a move can point a channel forward or back). After a refused retry of an unknown outcome, the publish dialog offers "Reload the review" and "Send the same request again" (a stale refusal with no held record offers only the reload); a successful publish clears a held revert notice. Download JSON is not built; it is deferred to S9 (WF-8.2 approval). `/review` shows the min-package warning. `/releases` shows the needed package value but no warning.
- **Carried constraints.** `Release` has no manifest `schemaVersion` column: a future manifest version needs an expand column with default 1. S7 and S8 must refuse `__proto__` keys before hashing, because `canonicalStringify` drops them.
- **Wireframe values** (`r12`, `minPackage 0.1.0`, 38 items, the times and names) are examples. The package constant is `MIN_PACKAGE = 0.2.0`.
- **Approval record.** WF-8.1, WF-8.2 and WF-8.3 were approved on 25 Dec 2026 at about 04:33 ICT by the coordinator (lil.T3), relaying Parker's standing authority during the burn, with these choices: token items only; a live sample as the before and after view; Download JSON deferred to S9. This record is that relay, not a message from Parker.
- **Not run.** The publish duration at 200 items (P8-K1); the TiDB rows (R1 to R13) run only in CI, on a TiDB container in the `studio-gate` job; V1 is blocked (run sheet, section 12); the Production migrations have not run, and the Production build runs them once the owner approves S4 and S5 before Production is linked to `main`. See Part 12, S5 status.

## 6. Permissions (mapped to Part 2)

| Operation | Part 2 action | owner | editor (project) | viewer (project) |
|---|---|---|---|---|
| Edit draft, revert a project item | `draft.edit` | yes | yes | no |
| Edit, revert a shared item | `draft.edit.shared` | yes | no | no |
| View release history and a filtered preview | `project.read` plus P8-R24 | yes | yes | yes |
| View Review and download release JSON | owner only in v1 | yes | no | no |
| Publish | `release.publish` | yes | no | no |
| Channel rollback | `POST .../channels/:name/move` with `{ toReleaseId, reason: 'rollback', expectedRevision }` requires `release.rollback`. Other reasons require `channel.move` | yes | no | no |
| Restore to draft | `release.rollback` and `draft.edit.shared` | yes | no | no |

- **P8-R23** Audit events: `release.publish` (seq, item count, moved channels), `release.rollback`, `release.restore_to_draft`, `draft.revert`. Audit stores keys and checksums, never doc content.

## 7. Edge cases

| ID | Situation | Proposed handling |
|---|---|---|
| P8-E1 | Draft changed after Review opened | 409 by `draftSetChecksum`; reload Review |
| P8-E2 | Publish clicked twice, flaky network | Same `Idempotency-Key` and same body return the created release. A different body with that key returns 422 |
| P8-E3 | Two owners publish at once | Unique `seq` and compare-and-swap. One retry on write conflict or lock timeout, then 409 |
| P8-E4 | No changes | Publish button locked |
| P8-E5 | Release would exceed 1 MiB | Block, name the largest items |
| P8-E6 | Item of an archived project | Not released; release keeps its previous version |
| P8-E7 | Override remains after its shared item was removed (orphan) | Warn; excluded from the release |
| P8-E8 | Roll back a latest channel then publish | Channel advances; dialog warned and suggests pinned |
| P8-E9 | Restore to draft with unpublished changes | Warn about overwrite, list items lost; needs confirmation |
| P8-E10 | Wrong checksum when reading a release | Do not serve; coded 500 with no internal text; one `OpsError` row and audit `release.integrity_failed` (built in S5), written by publish, the history reads, restore and revert (the review route and owner-actions reads only log); Operations-screen flag not built (S9) |

## 8. Threats

| ID | Threat | Level | Mitigation |
|---|---|---|---|
| P8-T1 | Forged publish from another site (CSRF) | high | Per-session CSRF token (P2.6), SameSite Lax, Origin check |
| P8-T2 | Modifying a published release (in DB or via bug) | high | Repository has no update; checksum verified on read; optional DB grant without UPDATE on release tables (verify in S2) |
| P8-T3 | Script injected into preview reads the Studio session | high | Opaque-origin cookieless iframe; only `postMessage` from parent, zod-validated |
| P8-T4 | Double publish or race skews channels | mid | Idempotency-Key, `draftSetChecksum`, unique `seq` |
| P8-T5 | XSS in the diff screen (shows user-entered values) | mid | Show as text, not HTML; Markdown rendered only inside the iframe |
| P8-T6 | Very large draft hangs Review | low | Size limit at save; diff limits visible lines |

## 9. Wireframes (WF-8.1 to WF-8.3 approved 25 Dec 2026; see the approval record in section 5)

**WF-8.1 Review and publish** (`/review`)
- Header "Review and publish"; chip "draft r37". Review is owner only in v1 (P8-R24). Editors and viewers do not open this screen. All publishes go through here.
- Card Changes (4): table Item | Scope | Revert: `tokens/default` shared; `component/button` shared; `tokens/default` lil-p; `page/home` lil-p. Publish is all-at-once (P8.2).
- Card Diff for `component/button` (canonical JSON): Field | Before (r12) | After: `variants.primary.tone` accent -> brand; `defaults.label.vi` "Liên hệ" -> "Liên hệ ngay"; `variants.subtle` (absent) -> added. Toggle Before, After, Side by side; before and after preview images.
- Card Checks: schema pass; h1 pass; "SEO VI missing in page/about: blocks"; "lil.p contrast 2.1:1: blocks"; "lil.p declares 0.1.0, needs 0.2.0: warning". Blocking errors lock Publish with a text reason; warnings still allow publish.
- Card Impact: lil-p production (latest) r12 -> r13; lil-p staging (pinned) stays r11; site-hai production (pinned) stays r11. Optional release notes ("Change tone of button; lil.p tokens."). Buttons "Publish r13", "Back to editing".
- States: 0 changes ("Nothing to publish"); 409 (draft changed after opening Review: reload); publishing (button locked "Publishing"; clicking again creates no second release); editor and viewer: no access to Review (owner only in v1, P8-R24).
- Modal Confirm: "Publish r13? Creates immutable release r13 and moves these live channels: lil-p production." The dialog names every live channel that will move (P3.1). Buttons Publish (audit `release.publish`), Cancel.

**WF-8.2 Release history** (`/releases`)
- Header "Releases"; button "Compare two". Shared release line (N); each release immutable with checksum; rollback moves a channel pointer; "Restore to draft" for lasting edits (P8.1).
- Timeline table: Release | When | Who | Items changed | Channels pointing | Notes | Open or Rollback. Rows: `r13` today 21:10 owner, 4 items, lil-p production, "Change button tone"; `r12` 3 Dec 21:09 owner, 2, none, "New tokens", Rollback channel; `r11` 1 Dec 10:30 owner, 7, lil-p staging and site-hai production. Cursor pagination, 20 rows.
- Card Detail of r12: chips checksum `9f2c…a1`, minPackage 0.1.0, 38 items, 212 KiB. A non-owner sees only `shared` items plus items of assigned projects (P8-R24). Buttons "Restore to draft" (copies r12 into draft, overwriting changes after confirmation, then publish normally; still goes through Review) and "Download JSON" (owner only in v1; not built, deferred to S9).
- States: rollback of a latest channel (warning: next publish moves it again; switch to pinned to hold); release needs newer package than the project declares (warning, not blocking); bad checksum on read (critical error, not served).
- Modal Roll back channel to r12: channel options lil-p production, lil-p staging; text "This channel is latest: the next publish will advance it again. Switch to pinned to hold at r12?" with chip "switch to pinned". Buttons Roll back (writes `ChannelMove` reason rollback, audit `release.rollback`), Cancel.

**WF-8.3 Preview** (`/preview-view?project=lil-p`; the frame it embeds is `/preview`)
- Header "Preview"; select "View as lil.p" or "Shared only"; mode buttons Draft, "Draft vs r13", "Release r12"; widths 390, 768, 1440; Light, Dark. Iframe `/preview` rendered with `renderTree`; sandbox allow-scripts only. Data only after the `ready` handshake, posted to `iframe.contentWindow`, validated by zod (ADR-33, P8-R17). A release preview for a non-owner includes only allowed scopes (P8-R24).
- Card Preview limits: applies the project's Studio overrides; does not apply code-level project overrides and has no project-specific blocks (U): slots show sample frames. The real site may differ there.
- States: iframe unresponsive (after 3 seconds "Preview failed to load", Reload button); bad data (the iframe ignores messages failing zod, shows a generic error).

## 10. Tests, impact and order

| Test | Where |
|---|---|
| Publish is all or nothing (a mid-way failure leaves no Release) | service test with disposable DB |
| Idempotency, `draftSetChecksum`, two parallel publishes | service test, parallel |
| Full snapshot, ItemBlob merging, checksum matches on read | service test |
| Channel rollback, restore to draft | service test |
| Iframe: foreign messages dropped, no cookies. A navigated preview frame receives no draft data | Playwright |
| Two projects: a viewer of A sees none of B's items in release detail, diff, review, preview-of-release or download | route contract test (P2-R36, P8-R24) |
| Publish time with 200 items: measure p95 (proposed target under 3 s, unmeasured) | disposable DB, not production |

| Impact | Part |
|---|---|
| Moving latest channels, `ChannelMove` | Part 3 |
| Contrast, config, page, fragment checks | Parts 4 to 7 |
| Outbox in the transaction; delivery reads Release and ItemBlob | Part 9 |
| Release export, checksum error monitoring | Part 10 |

Order: S5, right after the Tokens screen (S4), for the earliest end-to-end path (tokens reach lil.p at S6 and S10).

## 11. ADRs (all proposed)

- **ADR-32 A release is a full snapshot; content merged by checksum.** Decision: `ReleaseItem` lists every item and points to `ItemBlob` by sha256. Alternatives: store deltas (reads must stitch many versions); copy docs each time (wasteful). Trade-off: one more table and an upsert step.
- **ADR-33 Preview in an opaque-origin iframe, `postMessage` only.** Decision: `sandbox="allow-scripts"` without `allow-same-origin`. The parent sends draft data only after `ready` from that frame's `contentWindow`, stops on a second `load`, and checks `event.origin === 'null'`. `/preview` CSP uses `script-src 'self'` with no nonce (as built) and `form-action 'none'`. Anchors are inert. Alternatives: same-origin iframe (preview scripts could read the session); posting with no handshake (a navigated frame would receive the draft). Trade-off: the iframe does not fetch data itself. The parent must send everything.
- **ADR-34 Rollback moves a pointer; lasting edits go through restore to draft.** Decision: P8.1. Alternative: rollback always creates a new release (slower, extra duplicate; still available via restore to draft). Trade-off: latest channels advance again; the dialog must say so.
- **ADR-35 Publish uses an Idempotency-Key, a body hash and a draft-set comparison.** Decision: the client sends `Idempotency-Key` and the `draftSetChecksum` from Review. The server stores a hash of the body with the key. Unique `Release.seq` and compare-and-swap cover TiDB pessimistic mode (default) and optimistic mode. S2 verifies `tidb_txn_mode`. Alternative: a global DB lock (needs cleaning stale locks). Trade-off: the client holds two values from opening Review.

## 12. Risks

| ID | Risk | Level | Mitigation |
|---|---|---|---|
| P8-K1 | Publish exceeds function runtime on Hobby | mid | Measure in S5; the snapshot writes only ids and checksums; verify the limit in S2 |
| P8-K2 | TiDB JSON column and transaction size limits | mid | Verify in S2; docs max 256 KiB |
| P8-K3 | Older UX plan promised rollback creates a new release | low | Kept via restore to draft; P8.1 pending |

## 13. Open questions

P8.1 (rollback = pointer move), P8.2 (publish all), P8.3 (notes optional), P8.4 (keep all), P8.5 (500 ms autosave), B (one shared draft): all default pending; see [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). WF-8.1 to WF-8.3 are proposed.

## 14. Part 8 acceptance checklist (for reviewers)

- [ ] P8-R7, P8-T2: no code path updates or deletes Release, ReleaseItem or ItemBlob rows.
- [ ] P8-R13, ADR-35: concurrent publish yields exactly one release and no partial state.
- [ ] P8-R17, ADR-33: preview iframe has no cookie access and accepts only validated parent messages.
- [ ] P8-R12 and Part 4/6/7: every blocking check named exists and runs in the transaction path.
- [ ] Transaction size and function runtime on Hobby plus TiDB free are verified (P8-K1, P8-K2).
