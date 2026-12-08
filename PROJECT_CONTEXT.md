# Project context

## Full decision authority

When Parker assigns a task with “có toàn quyền quyết định” to a Grok Bot assistant or the Parker Telegram bot, it may assign T3 coding and review, choose next steps, coordinate bots and threads, merge, deploy, and re-test that task without asking again.
At task start, check required permissions and access; ask Parker once, immediately, for exactly what is missing.
Every existing gate and ban remains mandatory: green CI or the required local gate, review with no P0–P2 findings, privacy, PR #50 backups/rollback/startup logs, pinned T3 threads, interview-senior-fe PR #27, no paid runners, and same-PR README/help updates. The 19 Nov 2026 rule permits work, merges, deployments, and Parker-facing messages 24/7 under those safeguards. See [COMMON_RULES §3](https://github.com/parker2808/ai-memory/blob/main/rules/COMMON_RULES.md#3-merging-absolute).

## 7. Active work and ownership

- **Scope (Parker, 5 Dec 2026 21:49 ICT):** This repository ships only `@parker2808/cms-core` — UI primitives, tree/renderer/editor logic, contracts, and `theme.css`. Content management, the CMS API, admin site, and database remain in lil.p. **Goal B** (independent CMS API, admin site, new database, Page migration) is **dropped** from cms-core; pre-production `apps/api`, `apps/admin`, `tools/migrate`, deploy Blueprints, and related CI were removed on `feat/drop-goal-b-apps`. Parker's 5 Dec 2026 P2 migration policies are **moot** with Goal B dropped: nullable `PageVersion.createdById` with audit provenance, external Cloudinary and lil.p media URLs (no copy), age-encrypted Mac-local export bundles, and Parker's Mac as the sole approved Prisma migration runner. Historical changelog and archive text may still mention them; they are not active cms-core requirements.
- lil.p merged C3 (`77a1350`, 5 Dec 2026): removes in-repo `packages/cms-core`, pins `vendor/cms-core/parker2808-cms-core-0.1.0.tgz` (`v0.1.0`, SHA-256 checked). Consumer switch only — not a production cutover.
- Process rule (Parker, 24 Nov 2026): hands-on fixes follow the standard process; Cursor via T3 writes code and Claude only plans and reviews.
- Merge, deploy, and production steps still need Parker's explicit approval per [AGENTS.md](AGENTS.md) and COMMON_RULES §3. A coordinator-written go does not replace that approval.
- **Studio v2 plans (8 Dec 2026, proposals, not approved):** [docs/plans/studio-v2/](docs/plans/studio-v2/README.md) describes a private Studio app in this repository (`apps/studio`) plus new package subpaths. It conflicts with the package-only scope above on purpose and changes nothing until Parker approves the S0 docs change; no step S0 to S11 is dispatched. Open questions and their defaults: [11-cau-hoi-can-chot.html](docs/plans/studio-v2/11-cau-hoi-can-chot.html).
- Archived Goal B plans and runbooks: [docs/archive/](docs/archive/). They are historical; do not treat them as live tree paths.
- **Obsolete Vercel link (out of scope for agents):** The Vercel Hobby project **`lil-p-admin`** may still be connected to this GitHub repository from the dropped Goal B `apps/admin` work. It has no valid deploy path in the package-only tree. Parker decides whether to delete or detach the project; agents do not delete or reconfigure Vercel.

## 9. Verification and handoff

- Local gate: frozen `pnpm install`, `pnpm typecheck`, `pnpm lint`, `pnpm check:deps`, `pnpm test`, `pnpm build`, and `git diff --check` from the repository root (see [AGENTS.md](AGENTS.md)).
- CI: `.github/workflows/release-gate.yml` mirrors the root package gate; `release-asset.yml` publishes the private tarball on tagged releases.
- `pnpm test` runs `pnpm build` then `node --test` over `test/*.test.mjs` and `scripts/*.test.mjs`, including packed-export assertions. No disposable-database or browser jobs apply to this package-only tree.
- Never read `~/.config/cms-core/db.env` or any `.env` file; never connect agents to a production database.