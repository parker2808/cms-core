# cms-core Studio v2: plan overview

Status: PROPOSAL, not approved, except items marked **decided**. This plan set is written for an AI reviewer (Claude), in English. It supersedes the earlier HTML versions of the same files.

Revision notes. 9 Dec 2026: phased plan and round-3 follow-ups. 8 Dec 2026: round-2 review fixes (R1 to R6). 8 Dec 2026: round-1 review fixes (F1 to F14).

## 1. How to review (for Claude)

Read this file first, then Parts 1 to 10 and [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). Do not edit files.

**Invariants to check** (report any violation with the requirement ID):

1. **Dependency direction**: lil.p depends on cms-core only (package imports plus `GET /api/delivery/v1/...`). cms-core, `apps/studio` and the package never import, read code from, or query the DB of lil.p. Check Parts 1, 5, 7, 9 (ADR-23, ADR-38).
2. **Free-tier feasibility**: everything must run on Vercel Hobby, TiDB Serverless free, GitHub free, with no paid service, no reliable cron, no Redis. Flag any item that needs a paid tier and propose a free alternative.
3. **Security**: authentication and authorization (Part 2 `can()` matrix and every route), CSRF token on all writes, Origin checks, hashed IPs and pepper rotation, token and secret storage, SSRF in webhooks, CSS and Markdown injection (Parts 4, 5), IDOR across projects (Parts 3, 7), iframe sandboxing (Part 8).
4. **Migration safety on TiDB**: expand then contract, no DDL rollback, auto-run only for expand migrations, foreign keys and relation mode on TiDB free, JSON column and transaction size limits, order of migrations across Parts 2, 3, 8, 9, 10.
5. **Cross-part consistency**: IDs, names, permission actions, env var names, route paths, table names, ADR numbers, error codes, and step order S0 to S11 must agree across all parts (for example `project.manage`, `channel.manage`, `delivery.manage`, `ops.read`, `ops.export`; `STUDIO_OWNER_GITHUB_ID`, `STUDIO_OWNER_RESET`, `STUDIO_ORIGIN`, `AUDIT_IP_PEPPER_*`, `WEBHOOK_KEY_<n>`, `WEBHOOK_KEY_CURRENT`, `CRON_SECRET`).
6. **Gaps and contradictions**: missing edge cases, unclear ownership, requirements without tests, defaults that are unsafe or unrealistic.
7. **Defaults**: for each of the 45 questions in file 11, say whether you agree with the default, give your own recommendation if it differs, and a one-line reason.

**Output format** (when asked to produce a review): findings ordered by severity (blocker, high, medium, low), each with: ID or file and section, the problem, the evidence, and a suggested fix. Then a table `ID | Default | Reviewer answer | Agree? | Reason` for the 45 questions.

## 2. Conventions

| Item | Rule |
|---|---|
| Status words | **decided** (owner confirmed), **default pending** (the plan proceeds on the default; not confirmed), **proposed** (design or wireframe not human-approved) |
| IDs | Requirements `P<part>-R<n>`; threats `P<part>-T<n>`; risks `P<part>-K<n>`; edge cases `P<part>-E<n>`; NFRs `P1-N<n>`; ADRs `ADR-01..43`; decisions `G..V`, `P2.1..P2.9`; wireframes `WF-<part>.<n>`; questions by their ids (A, B, C, W, D, E, F, P2.9, P3.1..P10.4) |
| Wireframes | Written as structured text (regions, components, states, worst-case data). All are **proposed**. ASCII only where it helps |
| Code blocks | Sketches only, not runnable; real code is written in the build steps |
| Language | English; the old Vietnamese-only labels are not used |

## 3. Scope

Studio is a private Next.js app inside the cms-core repo (`apps/studio`, Vercel Hobby, TiDB, Prisma 7). It manages tokens, component configuration, fragments, page templates and **immutable releases** for projects (first: lil.p). Projects only **read** releases via delivery and **use the cms-core package**. The set has 12 files: this overview, 10 parts, the questions file and the phased implementation plan.

- This PR adds docs only. No T3 delegation yet, no DB, Vercel or deploy change.
- Open questions use the default proposal and are marked default pending.

## 4. Dependency rule (decided)

```text
lil.p (project)  --import-->  cms-core package (./release, ./blocks)
lil.p (project)  --GET delivery-->  apps/studio (cms-core)
apps/studio      --import-->  cms-core package
cms-core never imports, reads code of, or queries the DB of lil.p.
```

## 5. Decided

Questions G to V (Part 1, t47u) and P2.1 to P2.8 (Part 2, t48u). O is void.

| ID | Decision | Status |
|---|---|---|
| G | A page is a template plus slots, with sample data for preview | decided |
| H | Builder UI in `apps/studio` | superseded by T |
| I | Variant keys never change after publish | decided |
| J | Markdown plus preview (no WYSIWYG) | decided |
| K | Reuse lil.p's HTML5 drag | decided |
| L | API is route handlers in the Studio app on Vercel | decided |
| M | Docs PR first (S0) | decided |
| N | One shared release line, items with scope | decided |
| O | Project pushes automatically with its own token | VOID |
| P | `next-intl`, vi default, en scaffold | decided |
| Q | New Vercel project, Root Directory `apps/studio` | decided |
| R | CI job with path filter; local gate still mandatory | decided |
| S | Migrations auto-run on deploy | decided (see W for breaking ones) |
| T | `packages/builder` (workspace package) | decided |
| U | No: Studio does not know project-specific blocks | decided |
| V | 3 clear blocks, 2 boundary blocks later | decided |
| P2.1 | Keep Auth.js, wrap it behind `server/auth` | decided |
| P2.2 | `Member` table; first owner from an env var | decided |
| P2.3 | No member invitations in v1; hide the button | decided |
| P2.4 | Editors cannot edit shared data; owner only | decided |
| P2.5 | Sliding 7-day session, 30-day cap | decided |
| P2.6 | Add a per-session CSRF token | decided, differs from the proposed default |
| P2.7 | Audit stores hashed IPs | decided, differs from the proposed default |
| P2.8 | Sign-in disabled on Preview deployments | decided |

## 6. Default pending (45 questions)

Full table with alternatives and notes: [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md). Summary:

| ID | Part | Question | Default |
|---|---|---|---|
| A | 1 | New components from primitives from the start? | Phase 2; v1 edits config of existing components; then as fragments (Part 6) |
| B | 1 | One shared draft or branches? | One shared draft; publish is one transaction; compare-and-swap on `revision` |
| C | 1 | Sign-in method? | GitHub OAuth first (Auth.js, P2.1), passkey later |
| W | 1 | May breaking migrations auto-run? | No. Only expand migrations auto-run. Breaking SQL stays in `prisma/manual/` and the owner applies it after an export. The classifier runs in CI and in the Vercel Production build |
| P2.9 | 2 | Hashed IP retention and pepper rotation? | Keep `AuditIp` 90 days; rotate pepper every 12 months or on suspected leak. The daily Hobby cron also deletes expired rows. The design stays correct if the cron never runs |
| D | 3 | How overrides show in Studio? | Override = project-scoped item with same (kind, key) as shared; read-only on the Project screen; edited on each item's screen |
| E | 3 | How channels receive a new release? | `latest` follows in the publish transaction; `pinned` stays until the owner moves it |
| F | 3 | A `candidate` channel? | Later; v1 general channels, max 5 per project |
| P3.1 | 3 | Channels created with a project? | Only `production` with policy `latest`. The Review confirm dialog names every live channel that will move |
| P3.2 | 3 | Archived projects still served? | Yes; frozen at current release; restorable |
| P3.3 | 3 | pinned to latest switch timing? | Moves immediately after a preview dialog |
| P3.4 | 3 | `packageVersion` source? | Show the reported version (`X-CMS-Package`) first. The owner-typed value is the fallback. Warnings only |
| P4.1 | 4 | Studio adds new token names? | No in v1; names defined by the package; Studio edits values |
| P4.2 | 4 | Projects override tokens? | Yes, sparse; project editors edit; shared owner-only |
| P4.3 | 4 | Dark mode in v1? | Yes; empty dark falls back to light |
| P4.4 | 4 | Contrast failure? | Block publish for body text under 4.5:1; warn for UI pairs under 3:1 |
| P4.5 | 4 | Initial token import? | Owner pastes a CSS variable block; only package token names accepted |
| P5.1 | 5 | Markdown pipeline? | remark and rehype with strict rehype-sanitize, no raw HTML, in a server-only entry (`./react/server` or `./blocks/server`). Relative links start with `/` and the next character is not `/` or `\` |
| P5.2 | 5 | Variant and size limits? | Max 12 variants; sizes sm, md, lg toggleable |
| P5.3 | 5 | Project override depth for components? | Values of defaults and existing variants only |
| P5.4 | 5 | Image sources? | Only `https` URLs to allowlisted hosts. The allowlist is a per-project Studio setting under `project.manage`, shipped in the envelope, and it feeds CSP `img-src`. Studio does not upload |
| P5.5 | 5 | Component state preview? | default, focus, disabled by forced-state classes |
| P6.1 | 6 | Fragments in release? | Expanded to plain nodes at publish |
| P6.2 | 6 | Nested fragments? | No in v1; cycle check retained |
| P6.3 | 6 | Detach? | Yes, one-way |
| P6.4 | 6 | Fragment scopes? | Shared (owner) and per project (project editors) |
| P7.1 | 7 | Page templates? | Per project; shared later |
| P7.2 | 7 | Extended SEO? | Not in v1; title and description EN and VI only |
| P7.3 | 7 | h1 rule with slots? | Slot flag `providesH1` counts as one h1 |
| P7.4 | 7 | Delete pages? | Only never-published pages; others archive |
| P7.5 | 7 | What slots accept? | Unrestricted; project decides |
| P8.1 | 8 | Rollback? | Move channel pointer; lasting edits via Restore to draft |
| P8.2 | 8 | Publish all or pick? | Publish all; Revert individual items |
| P8.3 | 8 | Release notes? | Optional; Studio suggests from the diff |
| P8.4 | 8 | Retention? | Keep all in v1; dedupe by checksum; paged NDJSON export and an owner logical backup (P10.1) |
| P8.5 | 8 | Autosave delay? | 500 ms |
| P9.1 | 9 | Read token needed? | Yes: per-project Bearer, hashed, prefix `cmsd_`, shown once, rotate with overlap |
| P9.2 | 9 | Token expiry? | None; remind at 180 days |
| P9.3 | 9 | Project reports package version? | Yes, `X-CMS-Package`. Update `lastPackage` together with `lastUsedAt`, at most every 5 minutes. Display and warn only |
| P9.4 | 9 | Draft delivery? | Not in v1 |
| P9.5 | 9 | Token scope? | Per project, optional single-channel limit |
| P10.1 | 10 | Backup? | Paged per-table NDJSON export with a cursor and a sha256 manifest. The owner also runs a full logical backup from the Mac with a read-only DB user (`mysqldump` or Dumpling). Agents never run it |
| P10.2 | 10 | Monitoring? | No paid monitoring. Histogram buckets in `OpsCounter`, a capped `OpsError` table, and a GitHub Actions health check every 6 hours that calls `/api/health` and fails so GitHub emails the owner |
| P10.3 | 10 | Local test DB? | TiDB in Docker for migration, concurrency and integration tests, locally and in CI. MySQL 8 is optional for fast unit runs only |
| P10.4 | 10 | Domain? | Default `*.vercel.app` |

## 7. Parts

| Part | File | Rev | ADRs | Content | Wireframes (proposed) | Questions |
|---|---|---|---|---|---|---|
| 1 | [01-kien-truc-tong.md](01-kien-truc-tong.md) | rev4 | ADR-01 to 09 | Architecture, module boundaries, dependency direction, builder B1 to B5, S0 docs | WF-1.1 | A, B, C, W |
| 2 | [02-auth-va-quyen.md](02-auth-va-quyen.md) | rev3 | ADR-10 to 15 | GitHub sign-in, allowlist, per-project roles, sessions, CSRF, audit | WF-2.1 to WF-2.3 | P2.9 |
| 3 | [03-project-va-kenh.md](03-project-va-kenh.md) | rev2 | ADR-16 to 19 | Projects, latest and pinned channels, shared and overrides, archive | WF-3.1 to WF-3.3 | D, E, F, P3.1 to P3.4 |
| 4 | [04-theme-tokens.md](04-theme-tokens.md) | new | ADR-20 to 22 | Package token set, shared and override values, light and dark, contrast | WF-4.1, WF-4.2 | P4.1 to P4.5 |
| 5 | [05-components.md](05-components.md) | new | ADR-23 to 25 | Existing component config: variants, sizes, defaults, safe Markdown | WF-5.1, WF-5.2 | P5.1 to P5.5 |
| 6 | [06-composite-fragments.md](06-composite-fragments.md) | new | ADR-26 to 28 | Composite fragments (question A), phase 2 | WF-6.1, WF-6.2 | P6.1 to P6.4 |
| 7 | [07-pages.md](07-pages.md) | new | ADR-29 to 31 | Page templates plus slots, sample data, SEO | WF-7.1 to WF-7.3 | P7.1 to P7.5 |
| 8 | [08-draft-preview-publish.md](08-draft-preview-publish.md) | new | ADR-32 to 35 | Shared draft (B), Review with diff, publish, rollback, preview | WF-8.1 to WF-8.3 | P8.1 to P8.5 |
| 9 | [09-delivery-api.md](09-delivery-api.md) | new | ADR-36 to 39 | ETag delivery, read tokens, signed webhook, package client | WF-9.1, WF-9.2 | P9.1 to P9.5 |
| 10 | [10-ha-tang-van-hanh.md](10-ha-tang-van-hanh.md) | new | ADR-40 to 43 | Environments, migration, CI, logs, health, backup, incidents | WF-10.1 | P10.1 to P10.4 |
| 11 | [11-cau-hoi-can-chot.md](11-cau-hoi-can-chot.md) | n/a | n/a | All 45 questions with defaults and alternatives | n/a | all |
| 12 | [12-implementation-phases.md](12-implementation-phases.md) | new | n/a | Phased implementation plan S0 to S11 | n/a | n/a |

Total: 22 wireframes, all proposed.

## 8. Cross-part impacts

| Decision or default | In part | Affects |
|---|---|---|
| One shared draft (B) and publish as one transaction | 8 | 4, 5, 6, 7 save drafts in the same model; 3 moves latest channels in the transaction; 9 creates the Outbox |
| Override = project-scoped item with same (kind, key) as shared (D) | 3 | 4 token override; 5 component override; 7 project pages |
| Studio does not know project-specific blocks (U) | 1 | 5 only base and generic components; 7 slots for project content; 8 preview limits |
| New permission actions | 2 | The Part 2 matrix lists `project.manage`, `channel.manage`, `delivery.manage`, `ops.read` and `ops.export`. Parts 3, 9 and 10 use those names |
| Expand migrations auto-run (S), breaking by hand (W) | 1 | Every new table in 2, 3, 8, 9, 10 is expand. Part 10 classifies SQL in CI and in the Production build. Contract SQL stays in `prisma/manual/` |
| Delivery client and `verifyWebhook` in `./release` | 9 | 1 package contract v0.2.0; 3 P3.4 shows project-reported version |
| Fragments deferred to phase 2 (A) | 6 | 7 and 8 leave a call site for `expandFragments` (no-op in v1) |
| Preview sign-in off (P2.8), no Production DB | 2 | 10 separates environments; 8 preview runs in Studio Production |

## 9. Build order (not dispatched; no step has been delegated)

Each step is its own PR and starts only on the owner's request. Every step touching Vercel, the real DB or a deploy needs owner approval each time. Briefs carry a `## Skills` section (Writer must load, Reviewer must load).

Phase detail: [12-implementation-phases.md](12-implementation-phases.md).

| Step | Work | Parts | Writer must load | Reviewer must load | Status |
|---|---|---|---|---|---|
| S0 | Docs PR per Part 1 section 11. Docs only | 1 | `pr-writer`, `docs-sync-for-pr`, `local-gate-first`, `secrets-hygiene` | `review-rubric`, `secrets-hygiene` | not dispatched |
| S1 | Package: `./release`, `./blocks`, token set, `slot`, component definitions | 1, 4, 5, 7 | `typescript-best-practices`, `component-api-design`, `design-system-tokens`, `test-coverage-review` | `vue-react-code-review`, `test-coverage-review`, `api-design-rest` | not dispatched |
| S2 | `apps/studio` shell, auth and permissions; builder B1, B2 in parallel. CI, log and health baseline land here | 2, 1, 10 | `nextjs-best-practices`, `react-next-conventions`, `prisma-best-practices`, `db-migration-safety`, `web-api-security-review`, `actions-workflow-lint` | `web-api-security-review`, `review-rubric`, `db-migration-safety`, `actions-workflow-lint` | not dispatched |
| S3 | Projects and channels | 3 | `prisma-best-practices`, `db-migration-safety`, `api-design-rest`, `ui-wireframe-first` | `review-rubric`, `test-coverage-review`, `db-migration-safety` | not dispatched |
| S4 | Tokens screen | 4 | `design-system-tokens`, `web-interface-review`, `ui-worst-case-data` | `ui-change-review-rubric`, `web-quality-audit` | code merged to `main` (last slice P18, 25 Dec 2026); not deployed; the `Draft` production migration `20261224000000_s4_draft` not run |
| S5 | Draft, Review, publish, rollback, preview | 8 | `prisma-best-practices`, `db-migration-safety`, `postgres-schema-design`, `web-api-security-review` | `review-rubric`, `web-api-security-review`, `db-migration-safety` | built on `main` (PRs #194 to #214, 25 Dec 2026, with the #214 review follow-ups); not deployed; Production migrations not run; see Part 12 S5 status |
| S6 | Delivery API, read tokens, webhook, Outbox | 9 | `api-design-rest`, `web-api-security-review`, `secrets-hygiene`, `load-testing-k6` | `web-api-security-review`, `test-coverage-review` | not dispatched |
| S7 | Components screen | 5 | `component-api-design`, `web-interface-review`, `ui-worst-case-data` | `ui-change-review-rubric`, `vue-react-code-review` | not dispatched |
| S8 | Pages screen, builder B5 | 7, 1 | `react-next-conventions`, `fe-bundle-optimization`, `web-interface-review` | `ui-change-review-rubric`, `web-quality-audit` | not dispatched |
| S9 | Operations screen, data export, full headers | 10 | `node-backend-performance`, `secrets-hygiene`, `deploy-preflight` | `review-rubric`, `web-api-security-review` | not dispatched |
| S10 | lil.p uses the package and delivery (separate PR in the lil.p repo) | 1, 9 | `nextjs-best-practices`, `post-deploy-smoke`, `pr-writer` | `review-rubric`, `ui-before-after-evidence` | not dispatched |
| S11 | Fragments (phase 2, per question A) | 6 | `component-api-design`, `web-interface-review` | `ui-change-review-rubric`, `test-coverage-review` | not dispatched |

Step S10 lives in the lil.p repo.

## 10. Wireframe index (all proposed)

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
