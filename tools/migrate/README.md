# CMS database split — migration kit foundation (draft)

**Design only.** This directory has no database driver, credentials, export/import runner, or production command. `verify.mjs` compares in-memory snapshots; its tests use synthetic rows. No production connection or mutation is authorized by this PR. A reviewed split plan, disposable-MySQL rehearsal and a separate cutover grant are required before implementation.

## Source inventory and bounded transfer

Pinned to `lil.p` `main` `517105a9d36856dc60b14cd1348b37642266f44f`, `apps/api/prisma/schema.prisma` plus SQL migrations. The plan owner selected **only three Page tables** for the first transfer; current admin-managed ownership is **not** permission to export other rows. Preserve source IDs and all columns in the approved set; no real data or metadata manifest is committed here.

| Scope | Prisma models / physical tables | Decision |
| --- | --- | --- |
| Bundle v1 (approved *design scope*, not production approval) | `Page`/`page`, `PageVersion`/`page_version`, `PageBlock`/`page_block` | Includes `page.draftTree`, `draftTreeRevision`, `publishedVersionId`, `page_version.snapshot`, and legacy block props. |
| CMS-managed candidates, **not exported** in v1 | `SiteSettings`/`site_settings`, `Profile`/`profile`, `NavItem`/`nav_item`, `SocialLink`/`social_link`, `ContactTopic`/`contact_topic` | Editable site/profile/navigation/taxonomy; future API and DB ownership requires explicit plan. |
| CMS-managed candidates, **not exported** in v1 | `Experience`/`experience`, `Education`/`education`, `Principle`/`principle`, `ProfileStat`/`profile_stat`, `ProcessStep`/`process_step`, `Domain`/`domain`, `Project`/`project`, `ProjectMetric`/`project_metric` | Portfolio data; do not silently migrate during the Page pilot. |
| CMS-managed candidates, **not exported** in v1 | `SkillCategory`/`skill_category`, `Skill`/`skill`, `Tag`/`tag`, `Post`/`post`, `Media`/`media`, `ProjectImage`/`project_image` | Taxonomy/media metadata. Actual media bytes live outside this database. |
| Admin/security, **not exported** in v1 | `User`/`user`, `AuditLog`/`audit_log` | Auth credentials, roles, authorship and audit history remain in source pending a separate auth/retention design. |
| Not in CMS content bundle | `ContactMessage`/`contact_message`, `PageView`/`page_view` | Visitor submission/inbox and telemetry; proposed to stay lil.p-side, pending inbox ownership decision. |
| Physical join tables, **not exported** in v1 | `_ExperienceToSkill`, `_ProjectToSkill`, `_PostToTag` | Implicit Prisma many-to-many tables, columns `(A,B)`; future migration must include and verify them. |

The schema has **26 Prisma models and three implicit join tables**. Bundle v1 transfers **3** physical tables only; the other **26** are inventory, not payload. `_prisma_migrations` is schema history, not business-data export.

### Cross-boundary relations and blockers

- **Bundle v1 → source:** `page_version.createdById → user.id` is a nullable SQL FK. `user` is explicitly excluded; **block target import** until the plan specifies a non-lossy author identity/reference design (e.g. target auth mapping or nullable FK plus preserved original author ID). Never invent a user, silently null the value, or copy password hashes to satisfy this FK.
- **Bundle v1 internal:** `page_version.pageId → page.id`, `page_block.pageId → page.id`, and `page.publishedVersionId → page_version.id` (cyclic, nullable pointer). Preserve all original IDs, pointer integrity and deletion behavior. `draftTree`, version snapshots and block props are JSON payloads; references inside them are **not SQL FKs**. Validate any embedded media/content IDs against the agreed API boundary rather than rewriting them silently.
- **Possible future split → source:** `contact_message.topicId → contact_topic.id` (`ON DELETE SET NULL`) would cross databases **if** topics later move while visitor messages stay. Resolve with a stable replicated topic catalog or approved snapshot field; no FK deletion in this kit.
- **Other current FKs (within unexported data):** `media.uploadedById`, `audit_log.userId → user.id`; `site_settings.ogImageId`, `profile.avatarId/resumeEnId/resumeViId`, `project.coverId`, `post.coverId`, `project_image.mediaId → media.id`; `project_image.projectId`, `project_metric.projectId → project.id`; `project.domainId → domain.id`, `project.experienceId → experience.id`, `skill.categoryId → skill_category.id`; three join tables link experience/project ↔ skill and post ↔ tag. These edges inform later phases, **not** bundle v1.

## Proposed versioned read-only export

1. The separate plan decides source freeze and routing; do not assume a consistent snapshot while writes continue. Give the source exporter a **SELECT-only DB identity** scoped to the three physical Page tables; never INSERT/UPDATE/DELETE/DDL/GRANT on source. A snapshot/transaction command is allowed only if confirmed compatible with the source engine, and never changes source records.
2. Pin schema and cut marker, obtain one consistent read snapshot covering all three Page tables, and fail closed if stable snapshot semantics or privileges cannot be demonstrated (TiDB Starter compatibility to be validated). Bounded keyset `SELECT` by `id` must stay in that same snapshot. Do not access `user` or other excluded tables, even for counts, in this bundle.
   The planned query shape per table is `SELECT <approved columns> FROM <approved table> WHERE id > ? ORDER BY id LIMIT ?`; bind values, allowlist table/column names and retain the same snapshot session across all pages.
3. Emit an encrypted, access-controlled, **versioned bundle**: manifest (`schema/version`, source commit, cut/snapshot marker, row counts and SHA-256 checksums) plus one NDJSON file per approved table, sorted by ID. Encode dates, BIGINT, decimals and binary losslessly as explicit typed strings; preserve JSON/nulls and original IDs. No export files, raw rows, PII, credentials or sensitive digests in Git, CI artifacts, PR comments or stdout. Bundle retention/ACL and transport require a separate review.

## Proposed import and verification

1. Create/migrate an **empty target CMS DB** under a separately approved plan. Preserve IDs, nulls and timestamps. Insert pages with nullable `publishedVersionId`, then versions and blocks; restore published pointers on **target only** after versions exist. Do not disable FKs to hide unresolved `createdById → user`; block until target schema/auth mapping is reviewed. No import runner is implemented here.
2. Compare count and per-row SHA-256 of canonical typed contents for **each of the three tables**; additionally compare each published tree hash selected by its page pointer. `draftTree` and block props are included in the per-row checksum. Verify pointer-to-page correspondence and referential integrity. `verifySnapshots()` is a pure offline helper: it rejects unapproved tables (including `user`), missing tables, duplicate IDs, invalid published pointers and lossy numeric input. It reports only table names, counts and mismatch counts—no row values, IDs, hashes or PII. A future runner needs paginated/streaming verification against the versioned NDJSON manifest.
3. Test export/import against disposable local MySQL **only after a reviewed driver is added**. Reconcile embedded media references and target public/preview parity in a separately scoped test; neither is proved by these synthetic unit tests.

## Rollback boundary

Before traffic switch, leave lil.p DB untouched; discard only the target copy if verification fails. After an approved cutover, stop new CMS writes before routing reads back to source, or reconcile the write delta first; otherwise rollback loses accepted writes. Do not delete the old DB, alter production secrets, or change public routing in this kit. Record operator approvals, maintenance window, backup/recovery plan and reconciliation ownership in the separate rollout plan.
