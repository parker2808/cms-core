# Studio v2: open questions (45), each with a default

Status: every question below is **default pending**: the plan proceeds on the default, and nothing is decided until the owner confirms. Index: [00-tong-quan.md](00-tong-quan.md).

Revision notes. 8 Dec 2026: round-1 review fixes (F1 to F14).

Notes for the reviewer:
- Question IDs are stable: A, B, C, W, P2.9, D, E, F, P3.1 to P3.4, P4.1 to P4.5, P5.1 to P5.5, P6.1 to P6.4, P7.1 to P7.5, P8.1 to P8.5, P9.1 to P9.5, P10.1 to P10.4 (45 in total).
- Question D is read as: an override is a project-scoped item with the same (kind, key) as a shared item.
- The infrastructure constraint applies to every answer: free tiers only (Vercel Hobby, TiDB Serverless free, GitHub free, no paid services).

## Part 1: overall architecture and scope ([01-kien-truc-tong.md](01-kien-truc-tong.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| A | Allow creating new components from primitives from the start? | Phase 2; v1 only edits configuration of existing components. When built, as fragments (Part 6) | Yes from the start; never | Affects Part 6 |
| B | One shared draft or multiple drafts (branches)? | One shared draft; publish is one transaction; compare-and-swap on `revision` | Multiple drafts | Affects Part 8 |
| C | What to sign in with? | GitHub OAuth first (Part 2 decided Auth.js, P2.1), passkey later | Passkey first; both now | Part 2 already decided Auth.js with GitHub; only passkey timing remains |
| W | May breaking migrations (drop, rename, type change) auto-run on deploy? | No. Only expand migrations auto-run. Breaking SQL stays in `prisma/manual/` and the owner applies it after an export. The same classifier runs in CI and in the Vercel Production build | Yes, auto-run all | previous default: No. Only expand migrations auto-run; breaking ones run by hand with owner approval, because TiDB cannot roll back DDL. Enforcement is described in Part 10. Required checks apply while the repo is public |

## Part 2: auth and permissions ([02-auth-va-quyen.md](02-auth-va-quyen.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| P2.9 | How long to keep hashed IPs and when to rotate the pepper? | Keep `AuditIp` 90 days; rotate pepper every 12 months or on suspected leak; delete old pepper when no longer needed for matching. The daily Hobby cron also deletes expired rows. Correct if the cron never runs | 30 days; 1 year | previous default: Keep `AuditIp` 90 days; rotate pepper every 12 months or on suspected leak; delete old pepper when no longer needed for matching |

## Part 3: projects and channels ([03-project-va-kenh.md](03-project-va-kenh.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| D | How are project overrides shown in Studio? | An override is a project-scoped item with the same (kind, key) as a shared item. Read-only on the Project screen (list, compared with shared); edited on each item's screen by permission; overrides in project code are not shown | Allow editing directly on the Project screen | |
| E | After publish, how does a channel receive the new release? | `latest` channels follow within the publish transaction; `pinned` channels stay until the owner moves them | Every channel needs confirmation each time | |
| F | A special `candidate` channel? | Later if needed; v1 has general channels only, max 5 per project | Build the candidate flow now; never | |
| P3.1 | Channels created with a project? | Only `production` with policy `latest`. The Review confirm dialog names every live channel that will move | `production` (pinned) and `staging` (latest); none | previous default: Only `production` with policy `latest` |
| P3.2 | Is an archived project still served? | Yes; channels frozen at the current release, no new releases, restorable | Stop serving (404) | |
| P3.3 | When does a channel switched from pinned to latest get the new release? | Moves immediately to the newest release after a change-preview dialog | Wait until the next publish | |
| P3.4 | Where does a project's `packageVersion` come from? | Show the reported version (`X-CMS-Package`) first. The owner-typed value is the fallback. Warnings only | Drop the field in v1 | previous default: Owner types it, only for warnings; Part 9 adds a project-reported version via header (P9.3) for display |

## Part 4: theme tokens and design system ([04-theme-tokens.md](04-theme-tokens.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| P4.1 | May Studio add new tokens (new names)? | Not in v1. The token name set is defined in cms-core code; Studio edits values only | Yes, free addition | |
| P4.2 | May projects override tokens? | Yes, sparse per token; project editors may edit; shared tokens owner-only | Owner-only overrides; no overrides | |
| P4.3 | Dark mode in v1? | Light and dark; an empty dark cell falls back to the light value | Light only in v1 | |
| P4.4 | Failing contrast: block publish or only warn? | Block when body-text pairs are under 4.5:1; warn only for UI-component pairs under 3:1 | Warn only; block all pairs | |
| P4.5 | How to import initial tokens? | Owner pastes a CSS variable block; Studio accepts only names in the package token set; lil.p code is not read | Start from package defaults | |

## Part 5: components ([05-components.md](05-components.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| P5.1 | Markdown pipeline for the `prose` block? | remark and rehype with a strict rehype-sanitize allowlist, no raw HTML, in a server-only entry (`./react/server` or `./blocks/server`). A relative link starts with `/` and the next character is not `/` or `\` | Another library | previous default: remark and rehype with a strict rehype-sanitize allowlist, no raw HTML, links only `https` or relative; server-side render |
| P5.2 | Variant and size limits? | Max 12 variants per component; sizes fixed `sm`, `md`, `lg`, each toggleable | No limit | |
| P5.3 | How far may a project override component config? | Only change values of defaults and of existing variants; cannot add or delete variants or toggle components | Allow own variants | |
| P5.4 | Which image sources? | Only `https` URLs to allowlisted hosts. The allowlist is a per-project Studio setting under `project.manage`, shipped in the envelope, and it feeds CSP `img-src`. Studio does not upload | Allow upload | previous default: Only `https` URLs to allowlisted hosts (project image hosts and known hosts); Studio does not upload |
| P5.5 | Previewing component states? | default, focus, disabled via forced-state classes; hover only by pointer | All states including loading | |

## Part 6: composite fragments ([06-composite-fragments.md](06-composite-fragments.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| P6.1 | How do fragments enter a release? | Expanded into plain nodes at publish; projects need not know fragments | Ship fragments and let the project assemble | |
| P6.2 | Nested fragments? | Not in v1 (one level), with a cycle check | Yes, max 2 levels | |
| P6.3 | May an instance be detached from its fragment? | Yes, one-way: becomes plain nodes, cannot re-link | No | |
| P6.4 | Fragment scopes? | Both shared (owner) and per project (project editors) | Shared only | |

## Part 7: pages ([07-pages.md](07-pages.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| P7.1 | Page templates shared or per project? | Per project; shared page templates later | Shared templates now | |
| P7.2 | Extended SEO (canonical, OG image, robots) in v1? | No; v1 has only title and description in EN and VI; extending needs a snapshot version bump, later | Build it fully now | |
| P7.3 | "Exactly one h1" rule when the h1 is inside a slot? | Slot flag `providesH1`; Studio counts it as one h1; the project checks its own content | Forbid h1 in slots | |
| P7.4 | Deleting pages? | A never-published page may be deleted; published pages can only be archived | Archive only | |
| P7.5 | What does a slot accept? | Studio does not restrict types; the project decides content or its own block (U); Studio sees only name, required flag, sample data | Declare a type per slot | |

## Part 8: draft, preview, diff, publish, rollback ([08-draft-preview-publish.md](08-draft-preview-publish.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| P8.1 | How does rollback work? | Channel rollback moves the pointer to an older release (fast, has history); for lasting edits use Restore to draft then publish a new release | Always create a new release | Differs from the older UX plan (rollback creates a new release); that path remains via Restore to draft |
| P8.2 | Publish all changes or pick items? | Publish all changes at once (one shared draft); to omit an item, Revert it | Pick items | |
| P8.3 | Release notes required? | Optional; Studio suggests notes generated from the diff | Required | |
| P8.4 | Release retention? | Keep all in v1; duplicate content merged by checksum; paged NDJSON export and an owner logical backup (P10.1) | Keep only the latest 100 | previous default: Keep all in v1; duplicate content merged by checksum; JSON export to the Mac (Part 10) |
| P8.5 | Draft autosave delay? | 500 ms like the existing `DraftAutosave` | 2 s | |

## Part 9: delivery API ([09-delivery-api.md](09-delivery-api.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| P9.1 | Does delivery need a read token? | Yes: per-project Bearer token, stored hashed, prefix `cmsd_`, shown once, rotation with overlap, revocable, last-used recorded | Only an unguessable URL | |
| P9.2 | Do read tokens expire? | No automatic expiry; Studio reminds to rotate after 180 days; rotate at once on suspected leak | Expire after 90 days | |
| P9.3 | Do projects report their package version? | Yes via header `X-CMS-Package`. Update `lastPackage` together with `lastUsedAt`, at most every 5 minutes. Display and warn only, never block | No | previous default: Yes via header `X-CMS-Package`; Studio only records it to display and warn, never block |
| P9.4 | Delivery for drafts (preview on the project's site)? | Not in v1; published releases only | Yes, a separate draft channel | |
| P9.5 | Token bound to a project or per channel? | Per project, with an optional single-channel limit | Required per channel | |

## Part 10: infrastructure and operations ([10-ha-tang-van-hanh.md](10-ha-tang-van-hanh.md))

| ID | Question | Default | Alternatives | Notes |
|---|---|---|---|---|
| P10.1 | Backup approach? | Paged per-table NDJSON with a cursor and a sha256 manifest that `ops:restore` checks, plus an owner-run full logical backup from the Mac with a read-only DB user (`mysqldump` or Dumpling). Agents never run it | Rely only on TiDB backups | previous default: Owner "Export data" button downloads release and audit JSON (no hashed IPs); owner stores it on the Mac weekly; restore via a script into an empty DB, run by hand with owner approval |
| P10.2 | Monitoring approach? | No paid monitoring. Histogram buckets in `OpsCounter`, a capped `OpsError` table, and a GitHub Actions health check every 6 hours that calls `/api/health` and fails so GitHub emails the owner. Minute cost is measured job duration times runs per month. Do not assume a number | Paid monitoring | previous default: No paid service; structured logs on Vercel, a health endpoint and the Operations screen; no automatic uptime check in v1 |
| P10.3 | Local test DB? | TiDB in Docker for migration, concurrency and integration tests, locally and in CI. MySQL 8 is optional for fast unit runs only | Local TiDB only, with no MySQL option | previous default: MySQL 8 in Docker for normal tests; one extra run on local TiDB before each large migration |
| P10.4 | Studio domain? | Default `*.vercel.app`, no domain purchase | Use a custom domain | |

## Wireframes awaiting approval (all proposed)

| Part | Wireframes |
|---|---|
| 1 | WF-1.1 App shell |
| 2 | WF-2.1 Sign-in, WF-2.2 Access denied, WF-2.3 Members and permissions |
| 3 | WF-3.1 Project list, WF-3.2 Project settings, WF-3.3 Project channels |
| 4 | WF-4.1 Theme tokens (shared), WF-4.2 Theme tokens (project override) |
| 5 | WF-5.1 Component list, WF-5.2 Edit component |
| 6 | WF-6.1 Fragment list, WF-6.2 Edit fragment |
| 7 | WF-7.1 Page list, WF-7.2 Page composer, WF-7.3 Page settings and SEO |
| 8 | WF-8.1 Review and publish, WF-8.2 Release history, WF-8.3 Preview |
| 9 | WF-9.1 Delivery tokens, WF-9.2 Webhook and send status |
| 10 | WF-10.1 Operations |
