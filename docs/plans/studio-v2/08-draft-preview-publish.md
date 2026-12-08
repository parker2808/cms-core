# Part 8: Review, publish, releases, preview, rollback

Status: PROPOSAL, not approved. Part 8 of 10. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

## 1. Summary and scope

- **P8-R1** Common backbone for Parts 4 to 7: **one shared draft** (question B), a **Review** with diff and checks, **publish** as one transaction that creates an **immutable release** and moves `latest` channels, an **isolated preview iframe**, and **rollback**.
- **P8-R2** A release is a full snapshot of every published item; identical content is merged by checksum (`ItemBlob`).

| Based on | Source | Consequence |
|---|---|---|
| One shared release line, scoped items; immutable release | decided N, ADR-04 | One release holds shared and all projects' items |
| One shared draft, compare-and-swap `revision` | question B (default pending) | No branches; two editors on one item meet 409 |
| `latest` channels follow, `pinned` hold | question E (default pending), Part 3 | Publish moves latest channels in the same transaction |
| Archived project: channels frozen, drafts not released | P3.2 (default pending) | Publish skips items of archived projects |
| Only owner publishes and rolls back | decided (Part 2, `release.*`) | Editor can view Review but not publish |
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
- **P8-R13 Double-click and races**: `Idempotency-Key` (duplicate returns the already created release) plus `draftSetChecksum` (draft changed after opening Review gives 409). `Release.seq` is unique so of two concurrent publishes only one wins (ADR-35).
- **P8-R14 TiDB** uses optimistic transactions: on a write conflict retry once then return 409.
- **P8-R15** Release notes optional; Studio suggests notes from the diff (P8.3).
- **P8-R16** After commit: the Outbox row is already in the same transaction; webhook delivery per Part 9.

## 4. Preview and rollback

| ID | Topic | Proposal |
|---|---|---|
| P8-R17 | Preview iframe | `/preview` in an iframe with `sandbox="allow-scripts"` (no `allow-same-origin`): opaque origin, no cookies, cannot call APIs. Studio sends data by `postMessage`; the iframe accepts messages only from `window.parent`, validates with zod, then `renderTree` (ADR-33) |
| P8-R18 | `/preview` CSP | `frame-ancestors 'self'`; all other routes `'none'` (Parts 2, 10) |
| P8-R19 | "View as project" | Applies the project's Studio overrides; no code overrides or project-specific blocks (U); slots show a sample frame. The screen states this limit |
| P8-R20 | Modes | Draft, Draft vs release, a past release; 390, 768, 1440 px; light and dark |
| P8-R21 | Channel rollback | Move the channel pointer to an older release, write `ChannelMove` reason rollback (Part 3). A `latest` channel advances again at the next publish; the dialog suggests switching it to `pinned` (P8.1) |
| P8-R22 | Restore to draft | Copy a release's items into draft (overwrites, needs confirmation, compares `draftSetChecksum`), then publish normally. This is the "rollback creates a new release" path from the older UX plan |

## 5. Data and API sketch

```prisma
// prisma sketch, not runnable. All tables new -> expand migration (question S).
model Draft {
  id         String   @id                   // ULID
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
  id          String   @id                  // ULID
  seq         Int      @unique              // r12, r13
  checksum    String   @db.VarChar(64)      // sha256 of sorted manifest (kind, scope, key, blobChecksum)
  notes       String?  @db.VarChar(2000)
  minPackage  String   @db.VarChar(20)
  itemCount   Int
  sizeBytes   Int
  idempotencyKey String @unique @db.VarChar(64)
  createdById String
  createdAt   DateTime @default(now())
  items       ReleaseItem[]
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
// Outbox: defined in Part 9 (same transaction as publish).
```

```text
Publish (one transaction; TiDB optimistic: on write conflict retry once then 409)
 1. check release.publish, CSRF (P2.6), Idempotency-Key (duplicate -> return previous result)
 2. read all Drafts differing from the latest release; compare draftSetChecksum = sha256(sorted (id, revision)) with the client value -> mismatch 409
 3. expandFragments (Part 6), strip sample (Part 7), validate everything: zod, readTree, validateTreeForPublish, policy,
    SEO in two languages, contrastReport per active project (Part 4), sizes (doc 256 KiB, release 1 MiB)
 4. upsert ItemBlob; create Release (seq = max + 1, protected by unique) and ReleaseItem for EVERY published item (full snapshot)
 5. move Channel latest of active projects (Part 3), write ChannelMove, Outbox (Part 9), AuditLog release.publish

GET  /api/studio/drafts?changed=1                 -> changes vs the latest release
POST /api/studio/drafts/:kind/:scope/:key/revert   { expectedRevision }  -> back to the latest release's version
GET  /api/studio/review                           -> { changes[], diffs, checks[], affects[], draftSetChecksum }
POST /api/studio/releases   Idempotency-Key: <uuid> { draftSetChecksum, notes? }   -> 201 { id, seq }
GET  /api/studio/releases?cursor=&limit=20         -> { data, nextCursor, hasMore }
GET  /api/studio/releases/:id   |   GET /api/studio/releases/:a/diff/:b
POST /api/studio/releases/:id/restore-to-draft     { expectedDraftSetChecksum }   (P8.1)
Channel rollback = POST /api/studio/projects/:key/channels/:name/move { releaseId, reason: 'rollback', expectedRevision } (Part 3)
```

## 6. Permissions (mapped to Part 2)

| Operation | Part 2 action | owner | editor (project) | viewer (project) |
|---|---|---|---|---|
| Edit draft, revert a project item | `draft.edit` | yes | yes | no |
| Edit, revert a shared item | `draft.edit.shared` | yes | no | no |
| View Review, history, preview | `project.read` (filtered by assigned projects) | yes | yes | yes |
| Publish | `release.publish` | yes | no | no |
| Channel rollback | `release.rollback` (calls `channel.move` with reason rollback) | yes | no | no |
| Restore to draft | `release.rollback` and `draft.edit.shared` | yes | no | no |

- **P8-R23** Audit events: `release.publish` (seq, item count, moved channels), `release.rollback`, `release.restore_to_draft`, `draft.revert`. Audit stores keys and checksums, never doc content.

## 7. Edge cases

| ID | Situation | Proposed handling |
|---|---|---|
| P8-E1 | Draft changed after Review opened | 409 by `draftSetChecksum`; reload Review |
| P8-E2 | Publish clicked twice, flaky network | Same `Idempotency-Key` returns the created release |
| P8-E3 | Two owners publish at once | Unique `seq` plus write conflict: one wins, other gets 409 |
| P8-E4 | No changes | Publish button locked |
| P8-E5 | Release would exceed 1 MiB | Block, name the largest items |
| P8-E6 | Item of an archived project | Not released; release keeps its previous version |
| P8-E7 | Override remains after its shared item was removed (orphan) | Warn; excluded from the release |
| P8-E8 | Roll back a latest channel then publish | Channel advances; dialog warned and suggests pinned |
| P8-E9 | Restore to draft with unpublished changes | Warn about overwrite, list items lost; needs confirmation |
| P8-E10 | Wrong checksum when reading a release | Do not serve; coded 500, audit, flag on Operations screen |

## 8. Threats

| ID | Threat | Level | Mitigation |
|---|---|---|---|
| P8-T1 | Forged publish from another site (CSRF) | high | Per-session CSRF token (P2.6), SameSite Lax, Origin check |
| P8-T2 | Modifying a published release (in DB or via bug) | high | Repository has no update; checksum verified on read; optional DB grant without UPDATE on release tables (verify in S2) |
| P8-T3 | Script injected into preview reads the Studio session | high | Opaque-origin cookieless iframe; only `postMessage` from parent, zod-validated |
| P8-T4 | Double publish or race skews channels | mid | Idempotency-Key, `draftSetChecksum`, unique `seq` |
| P8-T5 | XSS in the diff screen (shows user-entered values) | mid | Show as text, not HTML; Markdown rendered only inside the iframe |
| P8-T6 | Very large draft hangs Review | low | Size limit at save; diff limits visible lines |

## 9. Wireframes (proposed, not human-approved)

**WF-8.1 Review and publish** (`/review`)
- Header "Review and publish"; chip "draft r37". No publish button in editors; all publishes go through here.
- Card Changes (4): table Item | Scope | Revert: `tokens/default` shared; `component/button` shared; `tokens/default` lil-p; `page/home` lil-p. Publish is all-at-once (P8.2).
- Card Diff for `component/button` (canonical JSON): Field | Before (r12) | After: `variants.primary.tone` accent -> brand; `defaults.label.vi` "Liên hệ" -> "Liên hệ ngay"; `variants.subtle` (absent) -> added. Toggle Before, After, Side by side; before and after preview images.
- Card Checks: schema pass; h1 pass; "SEO VI missing in page/about: blocks"; "lil.p contrast 2.1:1: blocks"; "lil.p declares 0.1.0, needs 0.2.0: warning". Blocking errors lock Publish with a text reason; warnings still allow publish.
- Card Impact: lil-p production (latest) r12 -> r13; lil-p staging (pinned) stays r11; site-hai production (pinned) stays r11. Optional release notes ("Change tone of button; lil.p tokens."). Buttons "Publish r13", "Back to editing".
- States: 0 changes ("Nothing to publish"); 409 (draft changed after opening Review: reload); publishing (button locked "Publishing"; clicking again creates no second release); editor (view only).
- Modal Confirm: "Publish r13? Creates immutable release r13, moves 1 latest channel, sends a webhook to 1 project." Buttons Publish (audit `release.publish`), Cancel.

**WF-8.2 Release history** (`/releases`)
- Header "Releases"; button "Compare two". Shared release line (N); each release immutable with checksum; rollback moves a channel pointer; "Restore to draft" for lasting edits (P8.1).
- Timeline table: Release | When | Who | Items changed | Channels pointing | Notes | Open or Rollback. Rows: `r13` today 21:10 owner, 4 items, lil-p production, "Change button tone"; `r12` 3 Dec 21:09 owner, 2, none, "New tokens", Rollback channel; `r11` 1 Dec 10:30 owner, 7, lil-p staging and site-hai production. Cursor pagination, 20 rows.
- Card Detail of r12: chips checksum `9f2c…a1`, minPackage 0.1.0, 38 items, 212 KiB; buttons "Restore to draft" (copies r12 into draft, overwriting changes after confirmation, then publish normally; still goes through Review) and "Download JSON".
- States: rollback of a latest channel (warning: next publish moves it again; switch to pinned to hold); release needs newer package than the project declares (warning, not blocking); bad checksum on read (critical error, not served).
- Modal Roll back channel to r12: channel options lil-p production, lil-p staging; text "This channel is latest: the next publish will advance it again. Switch to pinned to hold at r12?" with chip "switch to pinned". Buttons Roll back (writes `ChannelMove` reason rollback, audit `release.rollback`), Cancel.

**WF-8.3 Preview** (`/preview?project=lil-p`)
- Header "Preview"; select "View as lil.p" or "Shared only"; mode buttons Draft, "Draft vs r13", "Release r12"; widths 390, 768, 1440; Light, Dark. Iframe `/preview` rendered with `renderTree`; sandbox allow-scripts only; data only via `postMessage` validated by zod (ADR-33).
- Card Preview limits: applies the project's Studio overrides; does not apply code-level project overrides and has no project-specific blocks (U): slots show sample frames. The real site may differ there.
- States: iframe unresponsive (after 3 seconds "Preview failed to load", Reload button); bad data (the iframe ignores messages failing zod, shows a generic error).

## 10. Tests, impact and order

| Test | Where |
|---|---|
| Publish is all or nothing (a mid-way failure leaves no Release) | service test with disposable DB |
| Idempotency, `draftSetChecksum`, two parallel publishes | service test, parallel |
| Full snapshot, ItemBlob merging, checksum matches on read | service test |
| Channel rollback, restore to draft | service test |
| Iframe: foreign messages dropped, no cookies | Playwright |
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
- **ADR-33 Preview in an opaque-origin iframe, `postMessage` only.** Decision: `sandbox="allow-scripts"` without `allow-same-origin`. Alternatives: same-origin iframe (preview scripts could read the session); Shadow DOM (cannot emulate media queries). Trade-off: the iframe does not fetch data itself; the parent must send everything.
- **ADR-34 Rollback moves a pointer; lasting edits go through restore to draft.** Decision: P8.1. Alternative: rollback always creates a new release (slower, extra duplicate; still available via restore to draft). Trade-off: latest channels advance again; the dialog must say so.
- **ADR-35 Publish uses an Idempotency-Key and a draft-set comparison.** Decision: the client sends `Idempotency-Key` and the `draftSetChecksum` from Review. Alternative: a global DB lock (needs cleaning stale locks; Hobby has no reliable cron). Trade-off: the client holds two values from opening Review.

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
