# Part 3: Projects and channels (rev2)

Status: PROPOSAL, not approved. Part 3 of 10. Index: [00-tong-quan.md](00-tong-quan.md). Open questions: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md).

## 1. Summary

A project in Studio is a consuming app (for example lil.p). A channel is a named pointer to an immutable release. Shared data and project overrides stack in layers. Studio stores only what it owns: a project does not push anything into Studio, so Studio **does not know** which package version a project runs or which project-specific blocks it has.

Revision notes. 8 Dec 2026: round-2 review fixes (R1 to R6). 8 Dec 2026: round-1 review fixes (F1 to F14). rev2 (8 Dec 2026): questions D, E, F, P3.1 to P3.4 marked default pending; D is interpreted as "override = project-scoped item with the same (kind, key) as a shared item; read-only on the Project screen, edited on each item's screen"; P3.4 links to Part 9 (project self-reports package version via header, P9.3, display only).

Inherited decisions: one shared release line with scoped items (N) so a project has only a **pointer** (Channel) into the shared line; Studio does not know project blocks and nothing is pushed (U, O void) so overrides in project code are invisible and the package version is typed by the owner; releases immutable, only `Channel.releaseId` and `Draft` mutable, publish is one transaction moving pointers (Part 1); migrations auto-run expand-only (S) so every Part 3 table is new (order vs Parts 2 and 8 in section 10); two-tier roles with owner editing shared and publishing, editors editing project-scoped drafts (Part 2); one shared draft with compare-and-swap `revision` (default of B) so two people editing one project draft meet 409.

| ID | Question | Default (pending) |
|---|---|---|
| D | How are project overrides shown in Studio? An override is a project-scoped item with the **same (kind, key)** as a shared item (section 4) | **Read-only on the Project screen**: list and compare with shared; edit on each item's own screen subject to permissions; overrides in project code are not shown |
| E | After publish, how does a channel get the new release? | A `latest` channel **moves automatically** inside the publish transaction; a `pinned` channel **stays** until the owner moves it |
| F | Is there a special `candidate` channel? | **Later if needed**: v1 has plain channels only (free name, max 5), no separate candidate flow |

| In scope | Out of scope |
|---|---|
| Project and Channel model, lifecycle, key and name rules | Release model, diff, publish, rollback (Part 8; Part 3 only speaks about the pointer) |
| `latest` and `pinned` policies, pointer moves, history | How a project reads releases and authenticates (Part 9) |
| Shared and override data: layers, merge rules, display | Which component fields may be overridden (Part 5), page structure (Part 7) |
| Project and channel permissions and routes; schema; edge cases; threats; 3 wireframes | Env vars, backup, monitoring (Part 10); creating a project from the project side (O void) |

## 2. Project model

A **Project** is an app that reads Studio releases. Studio stores only the **key, name, note, status** and its **channels**. Everything else (content, DB, project blocks, code) is outside Studio.

Entities (figure, proposed): Project(key immutable, name, note, status) 1-n Channel(name, policy, releaseId pointer, revision); Channel points to Release (Part 8, immutable: id, seq, checksum); Project has ProjectMember (Part 2: memberId, projectId, editor or viewer); Channel writes ChannelMove (append-only: from, to, reason, who, when); Project scopes items (Draft, ReleaseItem with `scope` = project key or `shared`).

| ID | Rule | Proposal | Reason |
|---|---|---|---|
| P3-R1 | Key | Lowercase letters, digits, hyphen, 3 to 40 chars, starts with a letter; **immutable**, unique, **never reused** even after archive | The key is the `scope` of items in immutable releases and part of the delivery address; reuse would attach old data to a new project |
| P3-R2 | Reserved keys | `shared`, `studio`, `api`, `preview`, `delivery`, `new`, `admin`, `settings` (list in code) | `shared` is the scope value for common data; the rest collide with Studio paths |
| P3-R3 | Display name and note | Freely editable, max 80 and 300 chars | Not part of a release |
| P3-R4 | Key exposure | UI reminds: no sensitive info in a key | The key is in the delivery URL |
| P3-R5 | Lifecycle | `active`, then `archived`, then restorable. **No delete** in v1 | Immutable releases still contain the project's items; real delete is meaningless |
| P3-R6 | Create | Owner only. Created with channel `production` (policy `latest`), pointer to the newest release if one exists (P3.1). The Review confirm dialog names every live channel that will move | A new project works immediately with shared data |
| P3-R7 | Archive | Owner only, type the key to confirm. Channels are **frozen** at the current release and **still served**; no new releases; the project's drafts are hidden and excluded from new releases (P3.2) | A retired site stays readable at its last version; Studio does not carry dead data |
| P3-R8 | Restore | Owner only. Pointer unchanged (may be old); banner "N releases behind latest" and a move button | No silent jump to a new release on restore |
| P3-R9 | Count | No hard limit; list paginated 25 per page; designed for a few dozen projects | A small team tool |
| P3-R10 | Project package version | Show the reported version (`X-CMS-Package`, P9.3) first. The owner-typed `packageVersion` is the fallback when nothing has been reported. Warnings only (P3.4) | Projects push nothing. The header is the fresh source |

## 3. Channels, pointers, latest and pinned

A **channel** is a name in the project's delivery address (e.g. `production`, `staging`) plus a **policy** and a **pointer** to a release. Releases are immutable; **the pointer is the only thing that changes**. Policies: `latest` (receives new releases automatically) and `pinned` (stays until the owner moves it). This answers E.

Figure (proposed). Publish creates a new Release and, **in the same transaction**, moves the pointer of every `latest` channel of the projects involved. `pinned` channels are untouched; the owner moves them with a separate action.

| Situation | latest | pinned |
|---|---|---|
| Publish new release | Pointer moves to the new release in the same transaction | Unchanged |
| Owner moves to another release | Allowed (rollback is one move); policy stays `latest` so **the next publish moves the pointer again** | Allowed; pointer stays until the next move |
| Change policy `latest` to `pinned` | Freezes at the current pointer | - |
| Change policy `pinned` to `latest` (P3.3) | - | Preview dialog of changes then **move immediately** to the newest release |
| Channel without a release | Empty pointer until the first publish | Empty until the owner moves; delivery returns 404 and the project uses its bundled snapshot |
| Archived project | Skipped on publish, frozen | Frozen |

| ID | Rule | Approach (proposed) |
|---|---|---|
| P3-R11 | Channel name | Lowercase slug, max 30 chars, unique in the project, **immutable after creation** (in the delivery URL); max 5 channels per project |
| P3-R12 | Mutable on `Channel` | `policy` and `releaseId`, each with `revision + 1`. Everything else immutable after creation |
| P3-R13 | Contention | Manual operations send `expectedRevision`; conditional update `WHERE id = ? AND revision = ?`; 0 rows returns 409. Publish updates `latest` channels in one statement and bumps `revision`, so an older manual action gets 409 instead of overwriting |
| P3-R14 | Pre-move checks | Target release must exist; show **this project's changes** between the two releases (shared and project items); warn (not block) when the release requires a newer package than the declared `packageVersion` |
| P3-R15 | History | Each pointer or policy change writes a `ChannelMove` row (reason: create, publish, manual, rollback, policy) in the same transaction and the same audit row. Used to pick a rollback target |
| P3-R16 | Staged rollout with channels | `staging` as `latest` and `production` as `pinned`; a "Use staging's release" button sets the production pointer to staging's. This is the candidate pattern **without a dedicated feature** (F) |
| P3-R17 | Releases are never deleted | The pointer is always valid; storage cleanup is out of v1 |

## 4. Shared data and per-project overrides

Each item (`kind`, `key`) may exist in two scopes: `shared` (owner edits, affects all projects) and a project key. Because Studio does not know project blocks and nothing is pushed (U, O void), Studio controls **three layers** and a fourth lies outside.

Figure (proposed). Later layer wins per field: cms-core defaults, then Shared, then Override in Studio, then Override in project code (outside Studio, unknown to it).

| Term | Definition | Example |
|---|---|---|
| **Shared** | Item with scope `shared`; only owner edits (decided P2.4) | Color tokens, base component config |
| **Override** | Project-scoped item **with** a shared item of the same (kind, key) | A project changes `button`'s default variant |
| **Project-owned** | Project-scoped item with **no** shared counterpart | A project-only page template |
| **Orphan** | Override whose shared item no longer exists | Chip "Orphan"; blocks publish if invalid standing alone |
| **Override in code** | Customization in project code (CSS, props) | Unknown to Studio; not shown or edited |

| ID | Rule | Approach (proposed) |
|---|---|---|
| P3-R18 | Merge | cms-core's layer-merge function (`./release`) runs on the project side when reading: shared then override per field; the result must pass zod. Studio calls the same function when validating at publish and in preview as project |
| P3-R19 | Display (D) | The Project screen has a **read-only** Overrides table: item, number of fields differing from shared, last edited, button "Open in Components or Pages". **Editing is done on each item's own screen** with an "Editing for project X" mode (Parts 5 and 7), by `draft.edit`. No editing on the Project screen |
| P3-R20 | Who edits what | Owner edits shared and every override. A project editor edits only overrides and project-owned items **of their own project**. Viewer reads only |
| P3-R21 | No scope escape | The scope of an edit is derived from the project in the path and checked by `can()`; an arbitrary `scope` in the body is not accepted. An editor cannot write to `shared` even by hand-crafted requests |
| P3-R22 | Overridable fields | Decided by Part 5 (per-component allowed fields); Part 3 defines only the mechanism |
| P3-R23 | Variant keys | Variant keys do not change after publish (I) so an override never points to a vanished variant |
| P3-R24 | Consequence of U and O void | Overrides in project code and the real package version **do not show up**. Showing them would need a read path from the project, which Part 1 dropped; may be reopened together with U |

## 5. Permissions and routes

Reuses all Part 2 mechanics: every route goes through `defineRoute` (session, Origin, **CSRF token**, strict zod, then `can()`). Part 3 adds **two actions** to `can()` (new values, default still deny) and the routes below.

| Action | owner | editor (project) | viewer (project) | Notes |
|---|---|---|---|---|
| `project.read`: view project, channels, history, overrides | all projects | assigned projects | assigned projects | Unassigned project returns 404, existence not leaked |
| `project.manage` (**new**): create, rename, note, `packageVersion`, archive, restore | yes | no | no | Creating a project is an owner job |
| `channel.manage` (**new**): add, delete, change policy | yes | no | no | Delete requires typing the name; `production` cannot be deleted while the project uses it |
| `channel.move` (Part 2): move pointer when `reason` is not `rollback` | yes | no | no | Body `{ toReleaseId, reason, expectedRevision }` |
| `release.rollback` (Part 2): same route when `reason` is `rollback` | yes | no | no | Same body. A different reason uses `channel.move` |
| `draft.edit`: edit overrides and project-owned items | yes | yes | no | Only own project's scope |
| `draft.edit.shared` | yes | no | no | Decided P2.4 |
| `release.publish` (moves latest channels) | yes | no | no | Part 8 |
| Assign member to project (`members.manage`) | yes | no | no | Part 2 Members screen |

| Route (proposed) | Action | Notes |
|---|---|---|
| `GET /api/studio/projects` | `project.read` | Filter by assigned projects in the query itself; cursor pagination |
| `POST /api/studio/projects` | `project.manage` | Validate key (format, reserved, unique); create channel `production`; audit `project.create` |
| `GET /api/studio/projects/:key` | `project.read` | 404 if not allowed to see |
| `PATCH /api/studio/projects/:key` | `project.manage` | Only `name`, `note`, `packageVersion`, `imageHosts`; strict zod rejects `key` and `status`; audit `project.update`. `imageHosts` is an array of lowercase hostnames, max 20, no wildcards, no ports, no paths |
| `POST /api/studio/projects/:key/archive`, `.../restore` | `project.manage` | Body carries the key to confirm archive; audit `project.archive`, `project.restore` |
| `GET /api/studio/projects/:key/channels` | `project.read` | Includes distance to latest and recent history |
| `POST /api/studio/projects/:key/channels` | `channel.manage` | Slug name, max 5; audit `channel.create` |
| `PATCH /api/studio/projects/:key/channels/:name` | `channel.manage` | Only `policy` with `expectedRevision`; switching to latest moves immediately; audit `channel.policy` |
| `POST /api/studio/projects/:key/channels/:name/move` | `release.rollback` when `reason` is `rollback`, otherwise `channel.move` | Body `{ toReleaseId, reason, expectedRevision }`; 409 on mismatch; writes `ChannelMove` and audit `channel.move` or `release.rollback` in one transaction |
| `DELETE /api/studio/projects/:key/channels/:name` | `channel.manage` | Type the name to confirm; audit `channel.delete` |

Every write route needs the CSRF token (header `X-Studio-Csrf`); Server Actions take the token as first parameter as in Part 2. Delivery routes for projects (Part 9) do **not** go through these routes.

## 6. Prisma schema sketch

For shape review, **not executed**. The three tables are all **new** so the migration is pure expand (S). Real schema is written in S2 with tests.

```prisma
// SKETCH, not runnable. Names and types are fixed when the migration is written in S2.
// No DB enums. ProjectStatus, ChannelPolicy and MoveReason are zod unions on String columns.
// Adding a value is a zod change, no migration.

model Project {
  id String @id @default(cuid())
  key String @unique @db.VarChar(40)        // immutable slug, never reused
  name String @db.VarChar(80)
  note String? @db.VarChar(300)
  packageVersion String? @db.VarChar(40)    // typed fallback; reported version is shown first
  imageHosts Json                           // zod: lowercase hostnames, max 20, no wildcards, no ports, no paths
  status String @default("active") @db.VarChar(16) // zod: active | archived
  createdAt DateTime @default(now())
  createdById String?
  archivedAt DateTime?
  channels Channel[]
  members ProjectMember[]                    // Part 2
  @@index([status])
}
// key = ReleaseItem.scope and part of the delivery address.
// Forbidden: "shared" and the reserved list. Enforced by regex + reserved list + unique.

model Channel {
  id String @id @default(cuid())
  projectId String
  name String @db.VarChar(30)               // "production", "staging"
  policy String @default("latest") @db.VarChar(16) // zod: latest | pinned
  releaseId String?                          // pointer; null = no release yet
  revision Int @default(1)                   // compare-and-swap for every change
  sortOrder Int @default(0)
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  updatedById String?
  project Project @relation(fields: [projectId], references: [id])
  // releaseId: no SQL foreign key (relationMode = "prisma", as built in S5; see section 6). Services check existence.
  @@unique([projectId, name])
  @@index([releaseId])
  @@index([policy])
}
// Only two mutable things on Channel: policy and releaseId (with revision + 1).
// Max 5 channels per project (a code constant, not a DB constraint).

model ChannelMove {                          // history, append-only
  id String @id @default(cuid())
  at DateTime @default(now())
  projectKey String @db.VarChar(40)          // snapshot so history outlives channel deletion
  channelName String @db.VarChar(30)
  fromRelease String?
  toRelease String?
  reason String @db.VarChar(16)                   // zod: create | publish | manual | rollback | policy
  actorId String?                            // Member.id (Part 2); null if system
  auditId String?
  @@index([projectKey, channelName, at])
  @@index([toRelease])
}
// Part 2: ProjectMember.projectId now references Project.id.
// Part 8: Release / ReleaseItem (ReleaseItem.scope = "shared" or Project.key).
```

| Topic | Proposal |
|---|---|
| Unique keys | `Project.key` unique; `(projectId, name)` unique on `Channel` |
| Indexes | `Channel.releaseId` (find channels using a release), `Channel.policy` (publish finds latest channels), `ChannelMove (projectKey, channelName, at)` for the history screen |
| Compare-and-swap | `Channel.revision` like `Draft.revision` of Part 1; update `WHERE revision = ?` |
| No FK to Release | **As built (D1, 25 Dec 2026): no foreign key.** `Channel.releaseId` is a plain indexed column. The S5 migration `20261225000000_s5_release` is CREATE TABLE only, so it has no `ADD FOREIGN KEY`, no `-- fk-check` note and no guard query. Existence is checked by the services: `ReleasePort.exists` is a locking read by id, compared exactly (`releases` are never deleted). This is the `relationMode = "prisma"` fallback in the last row. The original plan put the FK in the S5 migration with `-- fk-check: empty`; that is superseded, and Part 10 section 3 is updated to match |
| Part 2 foreign key | `ProjectMember.projectId` references `Project.id` in Prisma only. **As built:** no migration on `main` has a SQL foreign key, so this is the same `relationMode = "prisma"` fallback as the Channel row |
| `ChannelMove` has no FKs | Stores `projectKey` and `channelName` as a snapshot so history survives channel deletion |
| Real FKs or not | Depends on the TiDB free check in S2 (as in Part 2); fallback `relationMode = prisma` with indexes. **Result on `main`:** `relationMode = "prisma"` for every table; the owner-run foreign-key check (S2h row T8) is not recorded in this repository |
| Sample data | Fake only (`demo-site`) for local DB and tests; never seed real projects |

## 7. Edge cases

| ID | Situation | Proposed behavior | Decided in part |
|---|---|---|---|
| P3-E1 | Project created before any release | Empty pointer; delivery 404 `NO_RELEASE`; project uses its bundled snapshot; UI shows "No release yet". First publish moves the latest channels | 3, 9 |
| P3-E2 | Project created when releases exist | `latest` channel gets the newest release immediately; the project sees shared data only until project items exist | 3 |
| P3-E3 | Key equals `shared`, is reserved, or was used (even by an archived project) | Reject with a clear message; never reuse a key | 3 |
| P3-E4 | Rename project | Display name only; key unchanged; scope in old releases still matches | 3 |
| P3-E5 | Publish while the owner is moving a channel | Publish wins; the manual action gets 409 "Channel changed, reload" | 3, 8 |
| P3-E6 | Roll back a latest channel then publish again | Pointer auto-advances to the new release (possibly re-including the rolled-back changes). Whether a hold flag after rollback is needed is decided by Part 8 | 8 |
| P3-E7 | Target release needs a newer package than declared `packageVersion` | Warn, do not block (Studio does not really know) | 3 |
| P3-E8 | Project archived during publish | Skipped; its items do not enter the new release; channels frozen and still served | 3, 8 |
| P3-E9 | Restore project | Pointer unchanged; banner "N releases behind latest"; owner chooses to move | 3 |
| P3-E10 | Orphan override (shared item gone) | Chip "Orphan"; if invalid standing alone, block publish and name the item | 5 |
| P3-E11 | Two editors edit the same project draft | 409 by `Draft.revision` (keep, reload, export to file) | 1, 5 |
| P3-E12 | Member removed from the project mid-edit | Next request returns 404; local draft kept in the browser | 2 |
| P3-E13 | Delete a channel a site is using | Type the name to confirm; delivery returns 404 and the project falls back to its bundled snapshot; `production` cannot be deleted while the project uses it | 3, 9 |
| P3-E14 | Publish where one project's data is unchanged | Pointer still moves. That project's ETag is the checksum of items with `scope` in `shared` plus that project key, so it stays the same and the project need not refresh. The release `seq` is not part of the ETag (Part 9) | 8, 9 |
| P3-E15 | Many projects and channels | Publish moves pointers in one statement filtered by `policy` and `status`; paginated lists; max 5 channels per project | 3 |
| P3-E16 | Two channels pointing at one release | Valid; pointers independent | 3 |

## 8. Threats

Following `web-api-security-review`. General authentication threats are in Part 2.

| ID | Threat | Mitigation (proposed) | Level |
|---|---|---|---|
| P3-T1 | Member views or edits an unassigned project (IDOR) | Every query filters by assigned projects; no permission means 404; route x role contract test | high |
| P3-T2 | Editor moves production or edits shared | `channel.move`, `channel.manage`, `draft.edit.shared` owner-only; scope derived from path, not body | high |
| P3-T3 | Mass assignment when editing a project (`key`, `status`, `releaseId`) | Strict zod, each route accepts only listed fields; status and pointer changes via their own routes | high |
| P3-T4 | Publish vs manual move race leaves a wrong pointer | Compare-and-swap on `revision` for every change; publish bumps `revision`; concurrency test | mid |
| P3-T5 | Project key collides with `shared` or a reused key mixes data | Regex, reserved list, unique, key never released; test | high |
| P3-T6 | Dangerous action by mis-click (archive, delete channel, switch to latest) | Type key or name to confirm; change-preview dialog; audit | mid |
| P3-T7 | Existence of a project or channel leaks via delivery | Unknown project, unknown channel, and a token that is not for this project all return 404 `NOT_FOUND`. `NO_RELEASE` is only for an authorized token of that project when the channel exists and has no pointer (Part 9) | mid |
| P3-T8 | Project key reveals sensitive info because it is in the URL | UI reminder; keys are not secrets; authorization never relies on key obscurity | low |
| P3-T9 | Pointer change without a trace | `ChannelMove` and audit in the same transaction; write failure aborts the change | mid |
| P3-T10 | Override exceeds its scope (writes a disallowed field or writes to shared) | Overridable-field check by schema (Part 5); scope check in `can()`; strict zod | high |

## 9. Wireframes (proposed, not human-approved)

Three grey screens with fake data: WF-3.1 Project list, WF-3.2 Project settings, WF-3.3 Project channels. All **proposed**.

**WF-3.1 Project list** (`/projects`)
- Header "Projects"; button "Create project" (owner only); search box; filter chips "Active (3)" and "Archived".
- Visibility: owner sees every project; a member sees only assigned projects (others absent, not searchable).
- Table columns: Project (name and key), Channels and release, Package, Overrides, Your role, Status, Open. Rows: `lil.p / lil-p`: production r12 latest, staging r11 pinned (1 behind latest), package v0.1.0, 4 overrides, owner, active; `Second site / site-hai`: production r11 pinned (1 behind), v0.1.0, 0, owner, active; `New project / du-an-moi`: production "no release yet", package not declared, 0, owner, active; archived `Old project (very long name to test truncation on narrow screens) / project-cu-key-dai-40-ky-tu-abcdefghijk`: production r8 pinned, v0.0.9, 2, owner, archived.
- Worst-case data: names and keys truncate with ellipsis (full text in tooltip); channel cell can hold up to 5 channels; table scrolls horizontally inside its frame on narrow screens.
- States: 0 projects and owner ("No projects yet. Create the first project."); 0 projects and member ("You are not assigned to any project. Ask the owner."); loading (skeleton 4 rows tall).
- Modal Create project: fields Display name, Key (note: goes into the delivery address, immutable, never reused; lowercase letters, digits, hyphen, 3 to 40 chars; forbidden: shared, studio, api, preview, delivery, new, admin, settings), live key validation, button Create (audit `project.create`; also creates channel `production` with policy `latest`).

**WF-3.2 Project settings** (`/projects/lil-p/settings`)
- Only the owner edits; editor and viewer see everything read-only with locked fields and the text "Needs owner permission".
- Card General: Display name (editable), Key (disabled; "cannot change: the key is the scope of items in releases and part of the delivery address; no sensitive data in keys"), Note, Package version (reported version first, typed value as fallback; warning only).
- Card Image hosts: the owner edits `imageHosts` (lowercase hostnames, max 20, no wildcards, no ports, no paths). Editors and viewers see the list read-only. Save uses `PATCH /api/studio/projects/:key` and writes audit `project.update`.
- Card Project overrides (read-only; D): table Item | Differs from shared | Last edited | Action. Rows: component `button`, 2 fields (default variant, corner radius), 3 Dec by editor, "Open in Components" (project mode); page `home`, project-owned (no shared version), 2 Dec by owner, "Open in Pages"; component `hero-card`, chip "Orphan" (shared version is gone), 20 Nov, "View". Footnote: read from the current draft, not from a release. Overrides in project code are unknown to Studio and not listed.
- Card Danger zone (owner only; no Delete in v1): "Archive project" stops new releases but keeps serving the current ones. Archived projects show an "Archived" banner on every screen and a Restore button. Modal Archive: explains frozen channels, still served, drafts hidden and excluded from new releases, key never reused, restorable; input "type the key to confirm"; button Archive (audit `project.archive`).

**WF-3.3 Project channels** (`/projects/lil-p/channels`)
- Two sample channels: `production` (pinned, r11, 1 behind latest) and `staging` (latest, r12). Each shows policy, current release, distance to latest, and actions: Move pointer, Change policy, history list (recent `ChannelMove` rows), and Delete (type the name; `production` not deletable while used). "Add channel" button.
- Modal Move production to another release: select target release (r12 3 Dec latest; r11 1 Dec; r10 28 Nov); preview "Changes for lil.p, r11 to r12: 3 items: component button (shared), page home (project), color token (shared)"; package warning line "Requires at least v0.1.0, project declares v0.1.0"; conflict message "Channel changed, reload and choose again (409)" if someone just changed the channel or published; note: the move uses revision compare so it writes only if revision is unchanged since the dialog opened; buttons Move (audit `channel.move` and history row), Cancel.
- Modal Change staging to latest: "The channel moves now to the newest release (r12) and from now on receives every new release. Preview of changes: r11 to r12, 3 items differ for lil.p." Buttons Change to latest (audit `channel.policy`), Cancel.
- Modal Add channel: Name input (lowercase letters, digits, hyphen; max 5 channels per project; immutable after creation because it is in the delivery address), Policy toggle latest or pinned, buttons Add channel (audit `channel.create`), Cancel.
- Role-dependent states: editor and viewer see the channel list read-only with locked action buttons carrying a text reason.

## 10. Tests, impact on other parts, build order

| Type | What is checked | When |
|---|---|---|
| Unit | Key format and reserved words; channel name; pointer-move function by policy; `can()` for `project.manage` and `channel.manage` | local gate |
| Unit | `imageHosts` zod is strict: lowercase hostnames, max 20, rejects a wildcard, an IP literal, and a path | local gate |
| Integration (disposable DB) | Create project with channel; publish moves exactly the latest channels and skips pinned and archived; manual move with right and wrong `revision`; migration from empty | local gate and path-filtered CI |
| Concurrency | Publish and manual move in parallel: no silent overwrite; two editors on one draft | local gate |
| Route contract | Route x (anonymous, viewer, editor, owner) equals the section 5 matrix; Part 2 `check-routes` | local gate |
| Security | IDOR across projects, mass assignment, key `shared`, missing CSRF token, typed-key confirmation | local gate |
| E2E (Playwright) | Create project, add channel, move pointer, archive and restore; screenshots of the 3 wireframes at 1280 and 430 px | on a locally run production build |
| UI | Min 44 px buttons, `:focus-visible`, `aria-live` errors, tables scroll in frame, worst-case data | `web-interface-review` |

| Part | Impact of Part 3 |
|---|---|
| 1 (Architecture) | The Dashboard wireframe's Channel column becomes **channel name plus policy** (done in rev4). No architecture change |
| 2 (Auth) | Add two values to `Action` (`project.manage`, `channel.manage`) and two rows to the displayed matrix; add audit events `project.*`, `channel.*` |
| 5, 7 (Components, Pages) | "Editing for project X" mode; list of overridable fields; slot node unchanged from Part 1 |
| 8 (Publish) | Publish moves latest channels, writes `ChannelMove`, skips archived projects; decide the hold-after-rollback flag and per-project Outbox |
| 9 (Delivery) | URL `/api/delivery/v1/:projectKey/:channelName`; uniform 404; per-project ETag; read authentication |
| 10 (Infrastructure) | No new env vars from Part 3 |

- **P3-R25** S2 build order (proposed): (1) constants and key and channel-name validation; (2) schema and migration of the three tables; (3) project and channel services (take `actor`); (4) extend `can()` and tests; (5) routes via `defineRoute`; (6) function that moves latest channels, called by Part 8 inside the publish transaction; (7) 3 screens; (8) e2e.
- **P3-R26** Migration order: Project, Channel, ChannelMove first; no FK to Release (as built, section 6: the S5 migration adds none); the `ProjectMember` relation is Prisma-only, with no SQL FK (section 6).
- **P3-R27** Unmeasured: project and channel list query time (proposed p95 at most 100 ms with 200 projects); measured in S2.

## 11. ADRs

Numbering continues after ADR-15 of Part 2. All **proposed**.

- **ADR-16 (proposed) A project is only a key and pointers into the shared release line.** Context: one shared release line with scoped items (N). Decision: a project stores an immutable key, name, status; no own release line; per-project differences live in project-scoped items. Alternatives: a release line per project (rejected in ADR-04). Trade-off: publish touches every project that uses shared data; shared data stays consistent.
- **ADR-17 (proposed) Channels have a `latest` or `pinned` policy and a compare-and-swap pointer.** Context: question E. Decision: each channel has `policy` and `releaseId`; publish moves latest channels in the same transaction; pinned channels are moved only by the owner with `expectedRevision`; every change writes `ChannelMove` and audit. Alternatives: every channel needs per-publish confirmation (slow, many actions); two separate tables for latest and pinned (duplication). Trade-off: publish writes multiple channel rows; there is no limbo state between publish and pointer move.
- **ADR-18 (proposed) An override is an item of the same key in project scope; displayed read-only on the Project screen.** Context: question D; Studio does not know overrides in code (U, O void). Decision: override = project-scoped item with the same (kind, key) as a shared item; merged by cms-core's function; the Project screen lists them read-only; editing happens on each item's screen under `draft.edit`. Alternatives: edit directly on the Project screen (two places to edit one thing); a separate override structure (extra model duplicating scope). Trade-off: overrides in project code do not show; one source of truth for overrides.
- **ADR-19 (proposed) A project key is never reused and there is no delete in v1.** Decision: key immutable and permanently unique, `shared` and reserved words forbidden; projects are only archived and restored. Alternatives: allow delete and reuse (attaches old release items to a new project); rename keys (breaks scope of immutable releases). Trade-off: a used key is occupied forever; no data mix-ups.

## 12. Risks

| ID | Risk or unknown | Level | Mitigation |
|---|---|---|---|
| P3-K1 | Publish auto-moving a `latest` `production` channel can put changes on the live site immediately | mid | Owner-only publish; per-project change preview; use `production` pinned and `staging` latest for a gate; default is `production` latest (P3.1) |
| P3-K2 | Overrides in project code are invisible so the owner may think Studio holds all config | mid | Clear note on the Overrides card; U and O can be reopened |
| P3-K3 | Hand-typed `packageVersion` goes stale and misleads warnings | low | Show the reported version first. Typed value is the fallback. Warning only, never blocks |
| P3-K4 | TiDB free foreign keys and queries unchecked for the new tables | mid | Check in S2 with Part 2; fallback `relationMode = prisma` |
| P3-K5 | Roll back then publish can re-introduce the changes just rolled back | mid | Part 8 decides a hold flag; Part 3 records only the default behavior |

## 13. Open questions

D, E, F, P3.1, P3.2, P3.3, P3.4 (all **default pending**): [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). Wireframes WF-3.1 to WF-3.3 are proposed.

## 14. Part 3 acceptance checklist (for reviewers)

- [ ] P3-R1, P3-R2, ADR-19: a key can never be reused or collide with `shared`.
- [ ] P3-R12, P3-R13, P3-T4: pointer changes are compare-and-swap in both publish and manual paths.
- [ ] P3-R20, P3-R21, P3-T10: no path writes shared scope from a project editor request.
- [ ] P3-E1, P3-E13: an unreachable channel or release degrades to the project's bundled snapshot.
- [ ] Tables are all new and expand-only; the Release FK waits for Part 8.
