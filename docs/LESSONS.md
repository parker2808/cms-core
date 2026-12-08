# Lessons

- 2026-12-09 (Parker): **Scope extended to Studio.** `apps/studio` is allowed as a separate private pnpm workspace. The root stays the release-gated package and its packed artifact never contains `apps/` or `packages/builder`. `packages/builder` is a separate private workspace package. **Dependency direction (Parker, 9 Dec 2026):** host projects such as lil.p depend on cms-core and reuse its packages. cms-core, including the root package, `packages/builder` and `apps/studio`, never imports, copies at runtime or depends on lil.p code, and Studio never relies on lil.p to learn which blocks exist. Studio database migrations run automatically only in the Vercel production build and are expand-only; destructive migrations need Parker's approval. Goal B stays dropped: no content CMS, content API or content admin here.
- 2026-12-05 (Parker, 21:49 ICT): **Package-only scope.** cms-core is `@parker2808/cms-core` only (UI, tree renderer/editor, contracts, theme). Content management, API, admin, and database stay in lil.p. Goal B (independent CMS API, admin site, new database, and Page migration) is dropped from this repo; do not reintroduce `apps/*`, `tools/migrate`, or deploy Blueprints here without an explicit new decision. With Goal B dropped, four recorded 5 Dec P2 policies are **moot** here: nullable `createdById` with audit provenance on import, external Cloudinary and lil.p media URLs, age-encrypted Mac-local bundles, and Parker's Mac as the sole migration runner. (Partly superseded by the 9 Dec 2026 entry above.)
- 2026-12-05: Enqueue signed-revalidate outbox rows in the publish transaction; reconcile
  against the published pointer before send so a delayed delivery never targets an older
  version than the CMS authoritative pointer.
- 2026-11-16: Keep the release-gated root package in place when adding pnpm
  application workspaces; app placeholders must not enter its packed artifact.
- 2026-11-16: Align B2 routes with the B3 same-origin mock before freezing DTOs;
  Prisma client generation must not require a live DB, while migration and
  runtime connections must check explicit new CMS target identity.
- 2026-11-16: Publish Page DTOs and tree components against the public host's
  strict reader and block registry, with shared EN/VI fixtures for both formats.
- 2026-11-17: Prove Page migration with a SELECT-only fixture user and the
  actual target migration SQL; verify a rerun and drift after import.
- 2026-11-16: Keep a draft admin's API credentials and CMS mutations behind a
  same-origin, allowlisted proxy with canonical Origin + CSRF checks, host-only
  cookies and no-store. An isolated mock gate proves UI/security wiring, not
  integration with the separate B2 service or approval to deploy.
- 2026-11-16: When forwarding a login response, append the upstream session
  Set-Cookie after setting the admin CSRF cookie; NextResponse.cookies.set can
  replace manually appended headers. Test the subsequent authenticated GET,
  then save/publish against the API's distinct acknowledgement DTOs.
- 2026-11-16: Exercise draft/public isolation through a real API and built
  same-origin admin proxy; a mock-only browser suite cannot prove that the
  persisted snapshot is unpublished before publish or visible in both locales.
- 2026-11-16: A null CMS draft tree can coexist with legacy blocks. Never
  substitute a starter tree and overwrite those blocks; fail closed until
  migration has been reviewed. Require both persisted locale SEO titles before
  publish and preserve unsaved changes across in-flight saves.
- 2026-11-16: Check the exact consumer route and versioned envelope alongside
  the publisher flow; also inspect localized Markdown for media references before publish.
- 2026-11-16: A production-built Next app enforces HTTPS at its origin guard;
  serve the build with direct ephemeral local TLS for browser integration so
  Next sees the correct request scheme, instead of weakening that guard.
- 2026-11-16: Use exact button names in stateful browser flows and avoid
  retrying a publish test against the same seeded database.
- 2026-11-16: Keep the admin editor's component registry aligned with the API's
  public host registry; a successful mock save does not prove a real API save.
- 2026-11-16: Render Free cannot use `preDeployCommand`; schema-checked IaC
  must not silently trigger database migrations at startup. Keep a separately
  approved single-host, locked migration gate and disable auto-deploy until verified.
- 2026-11-16: Direct Vercel rewrites to an API would bypass the admin route's
  Origin/CSRF and cookie checks; use the protected server-side proxy instead.
- 2026-11-16: Core tree validation also recognizes starter blocks when a host
  registry is passed; enforce the API's host component allowlist separately.
- 2026-11-16: A schema-valid Blueprint does not prove its Docker image works;
  pin the reviewed API head and exercise build, migration, Page read and health
  with disposable MySQL before any service is created.
- 25 Nov 2026: Claude Code permission denies must not blanket-block `~/.t3/**` (T3 worktrees live there) and must allow feature-branch pushes while denying `main`, force and deploy; match secret file names, not directory names.
