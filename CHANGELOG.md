# Changelog

## Unreleased

- 24 Dec 2026 (S3 P16a): Adds `apps/studio/src/server/db/move-latest-rows.ts` with `moveLatestRowsOnTransaction(tx, releaseId)`, a transaction-only helper with no caller yet. It locks active project rows (`ORDER BY id`, `FOR UPDATE`), then the `latest` channels of those projects not already on `releaseId` (`FOR UPDATE`), writes one `updateMany` that sets `releaseId` and increments `revision`, and returns `{projectKey, channelName, fromRelease}` rows (none, and no update, when nothing matches). Pinned channels and archived projects are not touched. `apps/studio/eslint.config.mjs` gives this one file the same narrow raw-SQL allowance as `project-lock.ts` (tagged `$queryRaw` on `tx` only); no other file's rule changes. Tested by `apps/studio/test/move-latest-rows.test.ts` (registered in the studio `test` script). The TiDB proof of move-latest (T3) has not run.
- 24 Dec 2026 (S3 P15): Adds `apps/studio/app/api/studio/projects/[key]/channels/[name]/move/route.ts` with `POST` only (`export const POST = defineRoute({...}).POST`). The route declares `channel.move`; `moveChannel` enforces the reason's own action (`release.rollback` for `rollback`, `channel.move` for `manual`), so both are owner-only. Body `{toReleaseId, reason: 'manual' | 'rollback', expectedRevision}` is strict and uses `channelMoveBodySchema`; `:key` and `:name` use the P14 schemas, so bad values are 422 with the exact `VALIDATION_ERROR` body. **Every move to any release answers 422 `release_not_found` until S5**, because the production release port is `noReleases` (fail-closed, intended). Unassigned and unknown keys get the same 404; a missing CSRF header is 403 with nothing written. Tested by rows P15-X1 to P15-X6 in `apps/studio/test/http-channel-resource.test.ts`; `apps/studio/test/check-routes.test.mjs` now expects 13 discovered and 9 wrapped routes (test-only). Mutants: a fake release port wired into the route turned X1 and X6 red; a resolver that ignores `params` turned X4 red; all restored. Survivors: a wrong route action (`draft.edit`) stays green because the service re-checks the reason's action and gives the same 403; a wrong reason-to-action mapping (`release.rollback` as `channel.move`) stays green because no row reaches the audit write, so a move's audit action is not proven here. No TiDB run for this PR.
- 24 Dec 2026 (S3 P14): Adds the channel routes `apps/studio/app/api/studio/projects/[key]/channels/route.ts` (GET list with `project.read`; POST create with `channel.manage`, body `{name, policy}` strict) and `apps/studio/app/api/studio/projects/[key]/channels/[name]/route.ts` (PATCH policy change with `channel.manage`, body `{policy, expectedRevision}` strict; DELETE with `channel.manage`, body `{confirmName}` strict). Each method is `export const X = defineRoute({...}).X`. `:key` is validated by `projectKeySchema` and `:name` by `channelNameSchema`, so bad values are 422 with the exact body `{error:{code:'VALIDATION_ERROR'}}`. The routes call the P10 and P11 services with `noReleases`. An unassigned or unknown key gets the same 404 body on every method; an assigned viewer or editor gets 403 on writes; an unassigned member gets 404; a missing CSRF header is 403 with nothing changed; deleting `production` is 409 `channel_protected`. Tested by rows P14-X1 to P14-X7 in the new `apps/studio/test/http-channel-resource.test.ts` (registered in the studio `test` script). `apps/studio/test/check-routes.test.mjs` expected route list and count were updated for the two new routes (test-only). Mutants: a wrong action on the list GET turned X1 red; a resolver that ignores `params` turned X4 red; dropping the `:key` schema on the list route turned X5 red; all restored. A wrong action on PATCH, POST or DELETE stays green because the service's owner check gives the same 403, so the route-level action is not proven for those methods. No TiDB run for this PR.
>- 24 Dec 2026 (S3 P13): Adds the lifecycle routes `apps/studio/app/api/studio/projects/[key]/archive/route.ts` (POST, `project.manage`, body `{confirmKey}` strict) and `apps/studio/app/api/studio/projects/[key]/restore/route.ts` (POST, `project.manage`, empty strict body). Each is `export const POST = defineRoute({...}).POST`, validates `:key` with `projectKeySchema`, and calls the P8 `archiveProject` or `restoreProject` service with `noReleases`. Owner-only: a member gets 403 and an unassigned or unknown key gets the same 404. A missing CSRF header is 403 with nothing changed; a confirm mismatch is 422 `confirm_mismatch`; extra body fields and bad keys are 422. Repeats are no-ops. Tested by rows P13-X1 to P13-X5 in `apps/studio/test/http-project-resource.test.ts`; `apps/studio/test/check-routes.test.mjs` expected route list and counts were updated for the two new routes (test-only). Mutants: a resolver that ignores `params` turned X1 and X4 red; a wrong action (`project.read`) on either route stays green because the service's owner check gives the same 403, so it is not detected at HTTP level. No TiDB run for this PR.

- 23 Dec 2026 (S3 T2 TiDB tests): Test only. `apps/studio/test/project-tidb-integration.test.ts` adds six rows that run the real project services on the real wrapped db against TiDB: parallel same-revision moves (one success, one 409 `stale`), parallel adds at four channels (one wins, one 409 `limit_reached`, five channels), archive vs move in both lock orders (a move queued behind the archive is 409 `project_archived`), a duplicate-key create race (one 409 `key_taken`), and audit-failure rollback (no project, channel or history row). Interleavings are forced with barriers: a hook pauses the first transaction with the project lock held, and TiDB's `information_schema.DATA_LOCK_WAITS` confirms the second is waiting. `apps/studio/test/channel-pointer.test.ts` adds two unit rows: the committed `updateMany` where is `{id, projectId, revision}` for policy and move, and an unchanged policy at the current revision writes nothing. No source change. Temporary mutants, each restored: dropping both `FOR UPDATE` clauses turns T1 and four T2 rows red; dropping the move's stale check and its CAS `revision` turns the same-revision row red; a plain read of project status in `moveChannel` turns the archive-holds-the-lock row red.
- 23 Dec 2026 (role map docs): Docs only. `CLAUDE.md`, `PROJECT_CONTEXT.md`, `README.md` and `docs/agent-rules.md` no longer hardcode Cursor as the only writer or Claude as plan-and-review only. Who plans, writes and reviews follows the role map Parker has chosen; the default reference is ai-memory `rules/ROLE_MAP.md`, and a per-job role map Parker approves overrides it. The 24 Nov 2026 wording stays as history in `PROJECT_CONTEXT.md`. No gate, merge, deploy, review or approval rule changed.
- 23 Dec 2026 (S3 P12): Adds the project routes `apps/studio/app/api/studio/projects/route.ts` (GET list with `project.read` on `{scope: 'shared'}`, POST create with `project.manage`) and `apps/studio/app/api/studio/projects/[key]/route.ts` (GET one with `project.read`, PATCH with `project.manage`). Each method is `export const X = defineRoute({...}).X`. `:key` is validated by `projectKeySchema` (lowercase only, so `ALPHA` is 422), and list `cursor` and `status` are strict query values. Bodies are strict (`key`, `status`, `projectId` in a body are 422; an empty PATCH is 422). Route resources come from the async `resolveProjectResource`, so a DB failure is a rejected promise (503), not a 422. A member with no assignment gets 404 on the list (design decision 3), and an unassigned member gets the same 404 body for an unknown key and an unassigned one. Writes need the CSRF header (403 without it). Services are unchanged; the routes pass `noReleases`. Tested by `apps/studio/test/http-project-resource.test.ts` rows X1 to X5 with a fake project overlay on the auth fixture. Mutants: a wrong action on GET one turned X1 red; a resolver that ignores `params` turned X1 and X4 red; both were restored. The PATCH action mutant (`project.manage` to `project.read`) stays green because `requireOwnerWrite` in the service gives the same 403 before any transaction, so it is equivalent at HTTP level. `apps/studio/test/check-routes.test.mjs` expected route list and count were updated for the two new routes (test-only). Routes P13 to P15 are not written yet.
- 23 Dec 2026 (S3 P8): Adds `apps/studio/src/server/projects/update-project.ts` with `updateProject(ctx, key, body)`, `archiveProject(ctx, key, confirmKey)` and `restoreProject(ctx, key)`. Each is owner-only: `can(project.manage, {scope: 'project'})` runs before any read, lock or transaction, and a member or editor gets 403 with nothing read or written. Each write runs in one `$transaction` (maxWait 5000, timeout 10000) that takes `tx.lockProject(key)` first; an unknown key is 404 and nothing is written. Update writes only the fields the body names (name, note, packageVersion, imageHosts) and appends `project.update` with meta `{fields}` (field names, never values). Archive requires the confirm key to equal the key (422 `confirm_mismatch`), sets status and `archivedAt`, and leaves channel pointers and revisions unchanged; restore clears them. Archiving an archived project or restoring an active one writes nothing and adds no audit row (DP). Update on an archived project is allowed (DP). Tested by `apps/studio/test/project-lifecycle.test.ts` rows L1 to L7 with a fake transaction; three mutants (ignore confirm, plain read in place of the lock, no-op early return removed) each turned their row red and were restored. No route calls these yet (P12, P13).
- 23 Dec 2026 (S3 P9): Adds `apps/studio/src/server/projects/read-projects.ts` with `listProjects(ctx, {cursor?, status?})`, `getProject(ctx, key)` and `listChannels(ctx, key)`. No route calls them yet (P12, P14). `listProjects` returns 25 per page ordered by key, paged with `key > cursor` (never a Prisma cursor); a non-owner's assignment filter is part of the query, so a page is never filled from rows the actor cannot see. `getProject` and `listChannels` select only the id by key, then run `can(project.read, {projectId, scope: 'project'})`; an unknown key and a denied key both throw NOT_FOUND before any other read. `listChannels` returns the project's channels and its last 20 moves by `projectKey`, `at` desc (20 is DP). No StudioDb change: the P1 read delegates already exist. Tested by `apps/studio/test/project-read.test.ts` rows G1 to G5 with a fake db; three mutants (drop `can`, drop the projectKey filter, filter after paging) each turned their row red and were restored. Registered in `apps/studio/package.json`.
- 23 Dec 2026 (S3 P10): Adds `apps/studio/src/server/projects/channel-crud.ts` with `addChannel(ctx, key, {name, policy})` and `deleteChannel(ctx, key, name, confirmName)`. Both are owner-only: `can(channel.manage, {scope: 'project'})` runs before any read, lock or transaction, and a member or editor gets 403 with nothing written. Each write runs in one `$transaction` that takes `tx.lockProject(key)` first. Add refuses an archived project (409 `project_archived`, DP), counts names from the locked rows (409 `name_taken` or `limit_reached`, limit 5), points the new channel at the newest release for both policies (DP), appends `channel.create`, and writes a history row with reason `create` only when that pointer is not null. Delete requires the confirm name to equal the channel name (422 `confirm_mismatch`), refuses `production` (409 `channel_protected`, DP) and archived projects (409, DP), removes only the channel row scoped by project and id, keeps history rows, and appends `channel.delete`. Name and policy go through the existing schemas. No route calls these yet (P14). Tested by `apps/studio/test/channel-crud.test.ts` rows H1 to H8 with a fake transaction, plus a null-release delete (H6b), member/editor refusal and audit-failure rollback; mutants (drop the production guard; count from a plain read) each turned their row red and were restored. Registered in `apps/studio/package.json`.
- 23 Dec 2026 (S3 P11): Adds `apps/studio/src/server/projects/channel-pointer.ts` with `changePolicy(ctx, key, name, {policy, expectedRevision})` and `moveChannel(ctx, key, name, {toReleaseId, reason, expectedRevision})`. Both are owner-only and run their `can()` check before any read, lock or transaction: `channel.manage` for the policy, and `moveActionForReason(reason)` (`channel.move` for manual, `release.rollback` for rollback) for the move, so a member or editor gets 403 with nothing read. Under `tx.lockProject(key)`: an unknown project or channel is 404, archived is 409 `project_archived`, a stale `expectedRevision` is 409 `stale` even when the change would be a no-op, and the move target must exist (422 `release_not_found`, read under the lock). A same-target move or an unchanged policy writes nothing. Each change is a CAS `updateMany` scoped by id, project and revision, then one audit row (`channel.policy`, or the same action the gate checked for a move) and one `ChannelMove` row, all in that transaction. A policy change writes a history row even when the pointer does not move (reason `policy`). Audit meta holds only stored values. `audit-action-meta.ts` now validates `channel.move` and `release.rollback` strictly (channel name, release id and reason `manual` or `rollback`, all required, and both are in the required-meta set); `release.publish` is unchanged until S5. Tested by `apps/studio/test/channel-pointer.test.ts` rows M1 to M8 with a fake transaction, plus forbidden, not-found, bad-input and audit-rollback tests, and `apps/studio/test/audit-unit.test.ts` row A7. Four mutants (drop the revision check, skip the release check, fixed audit action, history outside the transaction) each turned their row red and were restored. Registered in `apps/studio/package.json`. No route calls these yet (P14, P15).
- 23 Dec 2026 (builder test race): Test-only fix in `packages/builder/src/react/host`. The restore-failure focus assertion in `BuilderHost.test.tsx` now waits with `waitFor` for the focus effect, and the recovery-poll test in `BuilderHost.recovery-poll.test.tsx` waits for one 250 ms poll before and after the rerender, so it no longer depends on effect timing. Mutants (focus delayed 50 ms, focus call removed, poll effect depends on `recoveryStorage`) were each run and restored; no product code change.
- 23 Dec 2026 (S2g PR3): Styles only. `apps/studio/app/layout.tsx` imports `@parker2808/cms-core/theme.css` through the root package export (`dist/theme.css`, built by the `cms-core-build` step that `vercel-build` runs first) and `apps/studio/app/globals.css`, and sets `class="cms-core"` on `<body>`. `globals.css` sets `body` margin to 0, a 44 px minimum height on native buttons, selects, textareas and inputs other than checkboxes and radios under `.cms-core`, and adds `.studio-table-frame` (horizontal scroll container). Focus uses the existing `:focus-visible` rule in `theme.css`; no new tokens, route, page, cookie or test change. Not checked in a browser. A clean-tree `pnpm run vercel-build` in `apps/studio` (no root `dist/`, `VERCEL_ENV` and `DATABASE_URL` unset) exits 0 with no migration step; the built CSS contains all 37 `theme.css` tokens.
- 23 Dec 2026 (S2y review fix P2): the `DATABASE_URL` checks in `apps/studio/scripts/vercel-build-plan.mjs` (Production migrate guard) and `apps/studio/src/server/db/studio-db-target.ts` (`assertExactDatabaseUrl`, used by `assertDatabaseUrl` and `resolveStudioDbTarget`) no longer trim. A value with leading or trailing whitespace, or any character outside printable ASCII (0x21-0x7e), is rejected with a fixed message (`STUDIO_DB_URL_NOT_EXACT` at runtime). The migrate step receives the same raw string that was validated, because the runner passes the untrimmed env; before, a trailing U+00A0 passed the guard while Prisma received it. Loopback URLs are unchanged. Tests: `test/create-db.test.ts`, `test/vercel-build.test.mjs`.
- 23 Dec 2026 (S2y app and build guard): `createDb` in `apps/studio/src/server/db/create-db.ts` resolves the URL through `resolveStudioDbTarget` in `studio-db-target.ts`. A non-local host (not exactly `localhost`, `127.0.0.1` or `::1`) must have exactly one `sslaccept=strict` and gets an explicit mariadb config: `ssl` with `rejectUnauthorized: true`, Node's root CAs and the URL host as `servername`, `permitRedirect: false`, the decoded user, password and database, and port 3306 by default. Other URL parameters are dropped. Remote IP literals are rejected. Loopback URLs keep the plain string and reject `host` and `socketPath` parameters. Errors carry a fixed `code` and never echo the URL, host or credentials. `scripts/vercel-build-plan.mjs` refuses a Production migrate whose non-local `DATABASE_URL` lacks `sslaccept=strict` (or is unparsable) before any step. The two TiDB scripts still connect without TLS (next PR). Tests: `test/create-db.test.ts`, `test/vercel-build.test.mjs`; fake hosts in the route tests are unchanged. Runbook and PROJECT_CONTEXT updated.
- 23 Dec 2026 (S3 P7): Adds `apps/studio/src/server/projects/create-project.ts` with `createProject(ctx, body)`, the owner-only project create with its first channel. `ServiceCtx` (db, actor, requestId, clientIp, releases, now) is defined there. `can(actor, 'project.manage', {scope: 'project'})` runs before any read or transaction, and a member gets 403 with nothing read or written. Inside one `$transaction` (maxWait 5000, timeout 10000) it checks the key (an active or archived key, or a P2002 race, is 409 `key_taken`), reads the newest release through `ReleasePort.newestId(tx)`, creates the project (`imageHosts: []`, `createdById` from the session) and the `production` channel (policy `latest`, revision 1, pointing at the newest release or null), appends the `project.create` audit row with meta `{channel: 'production'}`, and writes one `ChannelMove` history row (reason `create`, with that audit id) only when a release exists. The body is copied field by field, so a caller `id` or any other extra field is never written. Tested by `apps/studio/test/project-create.test.ts` rows C1 to C6, with the fake transaction keeping writes only when the callback resolves. Mutants (drop `can`, audit row written outside the transaction, history row always written) each turned their row red and were restored. Not run in this entry: TiDB concurrency and the route wiring (P12).
- 23 Dec 2026 (S3 P6): Adds `apps/studio/src/server/projects/project-resource.ts` with `resolveProjectResource(db, key)`, the route resource for a project key. It reads only the id by key and returns `{projectId, scope: 'project'}` for `can()`. An unknown key gets the sentinel `~unknown` (not a cuid, so no assignment matches), so an editor gets the same 404 for an unknown key as for an unassigned project, and the owner passes. The same file adds `ReleasePort` and `noReleases` (no release exists until S5). Tested by `apps/studio/test/project-resource.test.ts` rows S1 to S3, plus S4 (a database failure rejects and never throws synchronously, the S3 P5 note). Mutants (known key to the sentinel, unknown key returns `{}`, `exists` true, non-async resolver) each turned their row red and were restored. No route uses it yet (P12).
- 23 Dec 2026 (S3 P5): `defineRoute` in `apps/studio/src/server/http/define-route.ts` reads the Next 16 route context: the handler's second argument carries `params` as a Promise, awaited before parse, and `resolveResource(parts, {db})` may return a Promise. A synchronous throw from the resolver stays 422; a rejected promise is 503 `UNAVAILABLE`; neither runs the handler. Order is unchanged: session, origin, CSRF, parse, resolve, `can()`. The unset `routeParams` read is removed; the two wrapped routes (both `_test`) have no dynamic segment, so their input is unchanged. Tested by `apps/studio/test/http-wrapper.test.ts` rows P5-R1 to P5-R5 (params reach input, resolver gets db, 503 vs 422, a denied resource runs no handler, a bad CSRF token never calls the resolver). Mutants (skip await, an extra resolver call before CSRF, DB error mapped to 422) each turned their row red and were restored.
- 23 Dec 2026 (S2h P2): Adds `apps/studio/scripts/spike-tidb.mjs` (`pnpm --filter @parker2808/cms-studio spike:tidb`), the owner's TiDB CLI in `throwaway` mode only. It reads `SPIKE_DATABASE_URL` only, refuses query parameters, and requires TLS with certificate verification for every host except `localhost`, `127.0.0.1` and `[::1]`. The remote TLS config always sets `ca` to Node's bundled root CAs and pins the hostname, because mariadb 3.5.4 otherwise turns verification off for a MariaDB 11.4.1+ greeting with a password. Before any probe it checks the live `SELECT DATABASE()` against `--confirm-database` (must start `spike_`) and that the database has zero tables and zero views. Then it runs the P1 probes and prints checklist rows (id, observed, date). Refusals and errors print one code and never the URL, host, user, password or a driver message. Tested by `apps/studio/test/spike-tidb.test.mjs` (in `pnpm studio:test`) on a recorded fake connection and on a loopback fake server that greets as MariaDB 11.4 with an untrusted certificate. `.gitignore` gains `.env*` and `.vercel`. No container or TiDB run is recorded by this entry.
- 23 Dec 2026 (S3 P2b): `StudioTx.lockProject(key)` in `apps/studio/src/server/db/studio-db-types.ts` and `wrap-studio-db.ts` wraps `lockProjectOnTransaction` on the caller's transaction only; `StudioDb` does not expose it. Tested by `apps/studio/test/db-delegate-surface.test.ts` (row K3: the tx key set lists `lockProject`, and its project read runs on the tx handle, not the client). The TiDB row T1 is `apps/studio/test/project-tidb-integration.test.ts`, listed in `test:integration`: a second transaction waits on the first one's project lock, then sees the channel the first one created. Mutant: removing both `FOR UPDATE` clauses in `project-lock.ts` turned T1 red; the file was restored.
- 23 Dec 2026 (studio vercel-build): `apps/studio/scripts/vercel-build-plan.mjs` now plans a `cms-core-build` step first (`pnpm run build` at the repo root, no database access). A clean-tree `pnpm run vercel-build` in `apps/studio` therefore builds the root `dist/` before `prisma generate` and `next build`; before, it failed with TS2307 for `@parker2808/cms-core/blocks` and `/tree`. The Production and `main` migrate guard is unchanged. `apps/studio/test/vercel-build.test.mjs` covers the step order, a mutant that drops the step, and fail-fast. Proof on a clean tree (no root `dist/`, VERCEL_ENV unset): exit 0, with no migration step planned.
- 23 Dec 2026 (S3 P2a): `lockProjectOnTransaction(tx, key)` in `apps/studio/src/server/db/project-lock.ts` locks the `Project` row by key, then its `Channel` rows by project id, both `FOR UPDATE`, on the caller's transaction. An unknown key returns null with no channel read. The two reads are tagged `$queryRaw` on `tx`, the only raw form the narrow block in `apps/studio/eslint.config.mjs` allows in that file; `$queryRaw` on any other handle and other common raw forms stay banned. Tested by `apps/studio/test/project-lock.test.ts` (rows K1, K2 and 28 lint-red cases; the tagged interpolations are an allow-list of identifiers and member expressions, and each new selector was checked by disabling it alone). Not on `StudioTx` yet (P2b), and locking itself is not proven until the TiDB row T1 runs.
- 23 Dec 2026 (S2g PR2): Sign-in page at `/login` (WF-2.1), `apps/studio/app/login/page.tsx`. The server page calls `decideLoginPage` in `apps/studio/src/client/login-state.ts`: a signed-in visitor is redirected to `safeReturnPath(returnTo)`; anyone else gets only the derived state and the safe path. `LoginPanel` in `apps/studio/src/client/login-panel.ts` starts GitHub sign-in with GET `/api/auth/csrf` and a form POST to `/api/auth/signin/github` (no server action). Tested in `apps/studio/test/screens.test.ts`, listed in `pnpm studio:test`. Browser check on loopback with a disposable TiDB and dummy values: the five URL states, the signed-in redirect, keyboard Enter and 430 px overflow passed; the GitHub redirect was not run (the form submit was stubbed). Known gaps: the button is 22 px tall (44 px target is PR3); no sign-out (PR5); no test for a database failure during `getStudioSession`. Not merged: needs review and the full gate.
- 23 Dec 2026 (S2h P1): Adds the S2h P1 TiDB probes: `apps/studio/scripts/spike-tidb-probes.mjs` (raw `mariadb` driver, not Prisma; module only, no CLI) and `apps/studio/test/tidb-limits-integration.test.mjs`, listed in `test:integration` so the CI TiDB job runs it on v8.5.8. Probes: `@@tidb_txn_mode` (T4), 256 KiB and 1 MiB JSON round trips (T6, T7), 200 rows in one transaction with payload bytes reported, not the engine transaction size (T5), orphan child insert with the observed FK error code (T8), and commit and rollback (P2). Scratch tables use a random suffix and drop in `finally`. Container, not TiDB free: no result is recorded for the owner's TiDB cluster.
- 23 Dec 2026 (S3 P4): Adds `StudioHandlerError` in `apps/studio/src/server/projects/service-error.ts` with codes `NOT_FOUND`, `FORBIDDEN`, `CONFLICT` and `VALIDATION_ERROR`; each CONFLICT and VALIDATION_ERROR reason is typed, and the message is the code only. `mapThrownHandlerError` in `apps/studio/src/server/http/api-response.ts` maps it to 404, 403, 409 or 422 with `{error: {code, reason}}`. Prisma P2034 and P2028, and TiDB 1205, 1213 and 9007, map to 409 `busy`. The code is read from `code`, `errno` or `originalCode` on the error, `meta`, `meta.driverAdapterError` or `cause`, to depth 3; never from a message. Prisma 7 wraps driver errors: a raw query throws P2010 and an ORM query P2039 (P2034 for 1213), with the driver code in `meta.driverAdapterError.cause`. Any other error stays a bare 500 `UNAVAILABLE`. `defineRoute` now logs the status it returns instead of a fixed 500. Tested by `apps/studio/test/http-handler-error-safety.test.ts` (E1, E2 and the adapter shapes) and by a live TiDB lock-wait row in `apps/studio/test/project-tidb-integration.test.ts` (raw `FOR UPDATE` and ORM write, both 409 `busy`). No service or route throws it yet.
- 23 Dec 2026 (S3 P3): Adds seven Part 3 project and channel actions to `AUDIT_ACTIONS` in `apps/studio/src/server/audit/audit-action-meta.ts`: `project.create`, `project.update`, `project.archive`, `project.restore`, `channel.create`, `channel.policy` and `channel.delete`. Meta is strict: `project.update` requires `fields`, a comma list of `name`, `note`, `packageVersion` or `imageHosts`; `project.create`, `channel.create`, `channel.policy` and `channel.delete` require `channel` and accept `policy` (`latest` or `pinned`) and `releaseId`; archive and restore take no meta. Meta never holds a project name, note, host or free text. `channel.move` and `release.rollback` are unchanged. Tested by `apps/studio/test/audit-unit.test.ts` (S3 P3 A1 to A6). No service, route or write path yet, so no row is written by these actions until the S3 services land.
- 23 Dec 2026 (S3 P1): `StudioDb` and `StudioTx` gain the Part 3 project, channel and channel-history delegates in `apps/studio/src/server/db/studio-db-types.ts` and `wrap-studio-db.ts`. `StudioDb` gets reads only (`project.findUnique/findMany`, `channel.findMany`, `channelMove.findMany`). `StudioTx` adds `project.create/update`, `channel.create/updateMany/deleteMany` and `channelMove.create`, each through the write guard, so a transaction is the only write path. `project.imageHosts` (Json) is the only exempt field. Tested by `apps/studio/test/db-delegate-surface.test.ts` (D1 to D4), with the P1 mutants run once each and restored. No service, route, lock or audit change.
- 23 Dec 2026 (S2g PR1): Code only, no route, page or cookie change. Pure `safeReturnPath` and `loginStateFromQuery` in `apps/studio/src/client/login-state.ts`, tested by `test/screens.test.ts` (listed in `pnpm studio:test`). `safeReturnPath` keeps only same-origin paths that start with one `/`, have no `//`, backslash, `%`, `:`, `@`, control or non-ASCII character and are at most 2048 characters, and it re-checks the resolved URL; anything else, including non-strings, returns "/". The test pins the GitHub cancel redirect to `/login?error=OAuthCallbackError` through `invokeStudioAuthHttp`. Not merged: needs review and the lead's full root gate.
- 23 Dec 2026 (S3b): Expand-only migration `prisma/migrations/20261223000000_s3b_project_channel` adds three tables for Part 3 projects and channels: `Project` (unique `key`, `status` index), `Channel` (unique `(projectId, name)`, `releaseId`, `policy` indexes, `revision` for compare-and-swap) and `ChannelMove` (append-only history with `(projectKey, channelName, at)` and `toRelease` indexes). The SQL is `CREATE TABLE` only: no foreign keys (`relationMode = "prisma"`), no DB enums. `ProjectMember` gains a `project` relation with no SQL change. The schema, expected migration list, schema-shape test and TiDB probes are updated; the probes check the table list, the indexes, key and name uniqueness (including a case variant on the ci collation), defaults, revision compare-and-swap and the `ChannelMove` snapshot, and that a second `migrate deploy` adds no row and the migrated DB has no `prisma migrate diff` against the schema. Draft, not merged: a merge runs `prisma migrate deploy` on Production. No service, route, `StudioDb` delegate or screen yet.
- 23 Dec 2026 (S2x B4): Docs only, no code change. The S2h spike checklist (`docs/runbooks/studio-s2h-spike-checklist.md`) makes row I1 runnable on Production: the client IP is wired into sign-in events, `csrf.reject` and `csrf.refresh`. The row adds an owner procedure with outcomes (a) pass, (b) different HMACs, (c) appended header (not a pass) and a control-row check for a missing pepper. The owner setup runbook, `docs/plans/studio-v2/02-auth-va-quyen.md` and `PROJECT_CONTEXT.md` drop the "no production caller" text, record the fail-soft pepper choice as pending owner confirmation, and state that the member status and removal writers stay unwired.
- 23 Dec 2026 (S2x B3): HTTP writers pass the client IP to `AuditIp` for `csrf.reject` in `apps/studio/src/server/http/define-route.ts` and `define-action.ts`, and for `csrf.refresh` in `csrf-issue-response.ts`, from `getClientIp(request)`. Tested by `apps/studio/test/audit-unit.test.ts` (B3-1 to B3-7): a database failure on the refresh `AuditIp` write gives 503 with the rotation rolled back, and on a reject it is swallowed. Docs that say "no caller" stay stale until B4.
- 23 Dec 2026 (S2x B2): Sign-in audit writers add the client-IP `AuditIp` HMAC for `auth.login.ok`, `auth.logout`, both `auth.login.denied` sites and `member.owner.reset`, from `getClientIp(request)` computed once in `buildStudioAuthConfig` (`studio-auth-config.ts`, `sign-in-policy.ts`, `login-denied.ts`). `events.signIn` also deletes one batch of at most 500 expired `AuditIp` rows (P2-R57) in its own try/catch, so a failure never fails sign-in. Docs that say "no caller" stay stale until B4.
- 23 Dec 2026 (S2x B1): Audit client-IP fail-soft in `apps/studio/src/server/audit/audit-repository.ts`. The try/catch covers only the pepper load and HMAC step. A missing or invalid pepper keeps the `AuditLog` row, skips `AuditIp` and logs one `audit.ip.skipped` warning with code `pepper_unavailable`. A database failure on `auditIp.create` still throws (P2-R48). `getClientIp` in `client-ip.ts` accepts any object with `headers`. Spec silent: the fail-soft choice is a design choice pending owner confirmation. Tested by `apps/studio/test/audit-unit.test.ts` (B1-1 to B1-6). No IP or error text is logged. The owner runbook pepper row is corrected. No route writes `AuditIp` yet (B2 and B3).
- 23 Dec 2026 (S2x-A): Adds baseline security headers to every Studio route through `headers()` in `apps/studio/next.config.ts`: `Content-Security-Policy: frame-ancestors 'none'` (this directive only), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=63072000` (no `includeSubDomains` or `preload`) and `Permissions-Policy: camera=(), microphone=(), geolocation=()`. The CSP follows P2 §7 `frame-ancestors`. The HSTS value and the Permissions-Policy list are design choices. Not included: nonce CSP (S9), the `/preview/*` CSP override (S5), `Cache-Control` and any CORS header. Tested by `apps/studio/test/security-headers.test.ts` in `pnpm studio:test`. Behaviour on Vercel is not verified.
- 23 Dec 2026 (S3d): Adds the pure channel pointer planner in `src/server/projects/channel-plan.ts` for Part 3 (§3, §5, §7): `planManualMove` (manual and rollback moves), `planPolicyChange` (latest and pinned), `checkChannelAdd` (a duplicate name is `name_taken`, checked before the 5-channel limit) and `planProjectCreate` (`production` as `latest`, revision 1). Each returns the planned change with reason and both revisions, `change: null` when nothing changes, or `project_archived`. Inputs are not mutated. No publish planner: publish moves are one filtered UPDATE (P3-R13). No DB, route, Prisma or schema change. Tested by `test/channel-plan.test.ts` in `pnpm studio:test`. Nothing calls these functions until the S3b services land. Spec labels still "default pending": E, P3.1, P3.2, P3.3. Create's history row carries `projectKey` and reason `create`, which the signature sketch did not name.
- 23 Dec 2026 (S3c): Adds strict Zod 4 route body schemas for Part 3 in `src/server/projects/project-validation.ts`: project create (`key`, `name`, optional `note` and `packageVersion`), PATCH (`name`, `note`, `packageVersion`, `imageHosts`; at least one field; `key` and `status` rejected), archive (`confirmKey`), restore (empty body), channel create (`name`, `policy`), delete (`confirmName`), policy (`policy`, `expectedRevision`) and move (`toReleaseId`, `reason`, `expectedRevision`). Every body is `.strict()` and passes `assertStrictRouteInputSchema`. Name is 1 to 80 characters, note at most 300 and packageVersion 1 to 40. `expectedRevision` is a positive integer up to 2^31 - 1. The move body accepts only `manual` and `rollback`; the pure `moveActionForReason` maps `rollback` to `release.rollback` and `manual` to `channel.move`. Pure code only: no Prisma import, route, schema or migration change. Tested by `test/project-validation.test.ts` in `pnpm studio:test`. Choices the spec does not make: create takes no `imageHosts` (the service writes `[]`); `toReleaseId` is 1 to 64 characters of letters, digits, hyphen and underscore until Part 8 defines release ids; restore has a strict empty body.
- 23 Dec 2026 (S2h h-a2): Adds the owner setup runbook (`docs/runbooks/studio-owner-setup.md`) and a link in `docs/README.md`. It lists the owner steps in S2 order, every env var name that `apps/studio` reads on `main` with its scope and the code that reads it, the `main` branch rule, what the first Production build migrates, the `/api/health` check, P3009 recovery and rollback. Names only, no values. Steps that need code not on `main` (cron, webhook keys, channel rollback, client IP check) are marked blocked. Docs only; no code or migration change.
- 23 Dec 2026 (S3a): Adds pure Zod 4 validation for Part 3 projects and channels in `src/server/projects/project-validation.ts`: project key (3 to 40 characters, starts with a letter, reserved words rejected by exact match), channel name (lowercase slug, max 30), `channelPolicySchema` (`latest` or `pinned`), `moveReasonSchema` (`create`, `publish`, `manual`, `rollback`, `policy`), and `imageHostsSchema` (max 20 lowercase hostnames with no scheme, port, path, wildcard or IP literal). Adds the `MAX_CHANNELS_PER_PROJECT` constant (5, enforced later by the service). No DB, route, Prisma or schema change. Tested by `test/project-validation.test.ts` in `pnpm studio:test`. Stricter than spec: the key and channel name reject trailing and doubled hyphens, and the hostname rule needs at least two labels and rejects numeric or hex final labels.
- 23 Dec 2026 (S2f2b K3c): `pnpm studio:proof:grid` (`apps/studio/scripts/mutation-grid.mjs`) runs the proof-matrix grid: the K2 validator and an unmutated baseline first, then one mutant per run in the sandbox copy from K3b, with a 300 s budget and 60 s per child. It prints one line per row and a footer with head, dirty flag, counts and seconds, and exits non-zero on any SURVIVED or ERROR. The first real run killed all 19 node-test mutants (R01, R03-R07, R10); R02 is NOT-PROVEN and R08 and R09 are NOT-IN-GRID. The how-to is `docs/studio-mutation-grid.md`. Manual local gate only; not in per-push CI.
- 23 Dec 2026 (S2h h-a1): Adds the owner-run Studio S2h spike checklist (`docs/runbooks/studio-s2h-spike-checklist.md`) and a link in `docs/README.md`. It has documented Vercel Hobby and TiDB Starter limits with official URLs read 23 Dec 2026 ("not found" where a page does not state an item), thresholds from the specs, and one row per 12 §S2 group plus P10-R10/R11/R12/R20, P10-T8, P8-R14/K1/K2 and P2-R54. No result column is filled and no cloud is measured. Docs only; no code or migration change.
- 23 Dec 2026 (S2f2b K2b): `apps/studio/test/proof-matrix.json` adds rows R02 (`none`, not proven), R05-R07 and R10 (`node-test`), R08 (`tsc-traps`) and R09 (`tidb-integration`, four removeMember killers) with their static mutants and `not_proven` entries; `check-proof-matrix.mjs` adds the lane rules, tsc killer include checks, `typecheck:traps` checks and `test:integration` wiring with the banned-flag check, with red fixtures. Static consistency only: no mutation grid runs, the TiDB lane is not run, and no kill is claimed.
- 23 Dec 2026 (S2f3-c-c): Adds `GET /api/cron/housekeeping` (`app/api/cron/housekeeping/route.ts`), the daily housekeeping route. It checks `isCronAuthorized` first (Bearer `CRON_SECRET`; no session, cookie or query string), then runs `runHousekeeping` once over the four maintenance handles and returns per-table counts. A failed task gives a 500 after all four have run. Every response is `Cache-Control: no-store` and error bodies carry no error text. The route is allowlisted in `scripts/check-routes.mjs` and tested by `test/housekeeping-route.test.ts` and new check-routes cases. No `vercel.json` cron yet; S9 schedules it.
- 23 Dec 2026 (S2f2b K2a-2): `apps/studio/test/proof-matrix.json` pins rows R01 (csrf route 401 clear cookie, 503 without it, mode wiring), R03 (csrf cookie attributes, incl. the R03c 7777 Max-Age mutant) and R04 (F1 strict route input) on the `node-test` lane, with 10 static mutants and their killer names; `not_proven` lists the R03 and R04 gaps. A real-repo test runs the validator. Static consistency only: no mutation grid runs and no kill is claimed.
- 23 Dec 2026 (S2f2b K2a-1b): Studio proof-matrix validator (`apps/studio/scripts/check-proof-matrix.mjs`) checks `test/proof-matrix.json` schema, pinned rows, mutant anchors and killer names through the K2a-1a parser; it rejects `--test` segments with `--test-only`, `--test-name-pattern`, `--test-skip-pattern` or `--test-shard`. Wired by its own test only; no matrix rows or real-repo check yet.
- 23 Dec 2026 (S2f3-b H-C): Adds `GET /api/health` (`app/api/health/route.ts`, `runtime='nodejs'`, `dynamic='force-dynamic'`): public and read-only, with no login, cookie or input read and `cache-control: no-store`. It calls `checkHealth` with `EXPECTED_MIGRATION_NAMES` and a probe built from the shared Studio db (`getSharedStudioDb(DATABASE_URL)`), so the env read and db construction run inside the guarded probe and an unset or invalid URL gives the 503 body. Bodies hold only the S2f3-b contract literals (200 when healthy, 503 otherwise). `ROUTE_ALLOWLIST` gains the GET-only health entry. The TiDB integration test checks 200 after `migrate deploy`.
- 23 Dec 2026 (S2f3-b H-B): Adds `checkHealth({probe, expected, sha, timeoutMs})` in `src/server/health/health-check.ts`, returning `{status, body}` for the health contract: 200 `{ok, version, db:"ok", migrations:"ok"}`; otherwise 503 with `db` `ok` or `error` and `migrations` `ok`, `pending` or `unknown`, and only those literals in the body. Each probe call races a 3 s timer; the probe factory runs inside the shared check, so a throwing `createDb` gives 503. Concurrent calls on one instance share the in-flight check, cleared when it settles, and nothing is cached. `version` is the first 7 characters of a 40-hex SHA, else `unknown`. No route or allowlist entry yet (H-C).
- 23 Dec 2026 (S2f2b K2a-1a): Studio proof-matrix test-name parser (`apps/studio/scripts/proof-matrix-test-names.mjs`, TypeScript compiler AST) returns the literal and template names of unconditional `test` calls from `node:test`; no validator, matrix row or gate wiring yet.
- 23 Dec 2026 (S2f3-c-b): `runHousekeeping` in `src/server/housekeeping/run-housekeeping.ts` runs one batch of each maintenance handle, in order: sessions (cap 100), AuditIp, RateLimitBucket and the OpsError trim (cap 500 each). `buildHousekeepingTasks(db, now)` reads each handle inside its own task, so a failing getter or delete fails only that task. The result is `{ ok, deleted }`: a failed task gives `null` and `ok: false`, and no error text is kept. Nothing calls it yet; the route is S2f3-c-c. Tested by `test/housekeeping-run.test.ts` (recording fake and failure matrix) and a TiDB row in `test/audit-tidb-integration.test.ts`.
- 23 Dec 2026 (S2f3-b H-A): Adds the read-only health probe `getHealthProbeDb(studio)`, exposing `ping()` (`SELECT 1`) and `appliedMigrationNames()` (finished, non-rolled-back migrations) as fixed literal queries with no values. `EXPECTED_MIGRATION_NAMES` in `src/server/health/expected-migrations.ts` is checked against `prisma/migrations` by a test. No route or response changes yet; the `GET /api/health` route follows in later PRs.
- 23 Dec 2026 (S2f3-c-a): `isCronAuthorized` (`src/server/housekeeping/cron-auth.ts`) checks `Authorization: Bearer <CRON_SECRET>` for the housekeeping cron route. It fails closed when the trimmed secret is unset, blank or shorter than 16 characters, rejects a null or empty header, and compares sha256 digests of both sides with `timingSafeEqual`; the scheme is case-sensitive and the header is not trimmed. No runner, route or allowlist entry yet (S2f3-c-b and c-c).
- 23 Dec 2026 (S2f3-a2): The OpsError trim handle (`getOpsErrorMaintenanceDb`) exposes only `trimToNewest(take)`, which keeps the newest `OPS_ERROR_KEEP_NEWEST` (200) rows ordered by `at` desc then `id` desc and deletes up to `take` of the older rows. `take` clamps to 1..500 and a non-integer throws with no query; the keep count is fixed in `src/server/db/retention-policy.ts`, not caller-supplied. `trimOpsErrors` in `src/server/housekeeping/ops-error-trim.ts` runs one bounded trim with the 500 batch. No route, cron or OpsError writer calls it yet.
- 23 Dec 2026 (S2f2b K3b): Studio mutation-grid sandbox (`apps/studio/scripts/mutation-grid-sandbox.mjs`): `createSandbox` copies `apps/studio` into a fresh temp root (no `node_modules`, `.next` or `.env*`), links both `node_modules` directories, runs `git init` there with an allow-listed child environment; `writeGuarded` writes only regular files inside the root; `runChild` runs `node --test` with the grid reporter and `--test-skip-pattern=^mutation:` in a detached process group that is killed on timeout; `runBaseline` requires every named killer to pass; `runMutant` applies one anchored mutant, runs its killers and restores the file. Cleanup runs on success, failure, SIGINT, SIGTERM and SIGHUP, and a failed setup removes its partial root. Tested by three real spawn tests (one checks that the killed process group is gone), a setup-failure test and two write-guard tests in `test/mutation-grid.test.mjs`. Not included: the CLI, root script `studio:proof:grid`, mutant rows and the first real run (K3c).
- 23 Dec 2026 (S2f2b K3a): Studio mutation-grid core (`apps/studio/scripts/mutation-grid-core.mjs`): `applyMutation` makes one anchored replacement (the anchor must occur exactly once, overlaps included; `$` in the replacement stays literal) and `classify` returns KILLED, SURVIVED or ERROR for one killer run under the Revision 1 precedence (timeout, signal or load failure; missing, duplicated, skipped, todo, hook-failed or non-assertion killer; assertion failure; else survived); the grid's own node reporter (`mutation-grid-reporter.mjs`) writes one JSON line per test. Tested by `test/mutation-grid.test.mjs` in `pnpm studio:test`. Not included: the sandbox and child runner (K3b), the CLI, root script `studio:proof:grid`, mutant rows and the first real run (K3c).
- 23 Dec 2026 (S2f2b J3a): Studio write ops on the db and tx handles (`member`, `user`, `account`, `session`, `auditLog`, `auditIp`, and `rateLimitBucket.upsert`) reject any nested relation write in `data` (or `create`/`update` for upsert) with `nested write not allowed: <key>` before the Prisma call; arrays, operator objects and non-object data are rejected too. `auditLog.create` `meta` is Json and stays allowed. Not covered: relation reads (`include`, `select`, `_count`, fluent calls), relation filters in `where`, direct broad ops, and the full client from `readPrismaClientInStudioDbModule`; the types still allow nested writes.
- 23 Dec 2026 (S2f3-a): The expired-session sweep (`cleanupExpiredSessions`) reads and deletes through `getSessionMaintenanceDb`, which exposes only `findExpired(now, take)` and `deleteExpired(ids, now)`. `findExpired` clamps `take` to 1..100 and throws on a non-integer; `deleteExpired` re-checks `expires` against `now`, so a session extended between find and delete is kept, returns 0 for no ids, and throws above 100 ids. Sign-in keeps its sweep of 100; windows live in `src/server/db/retention-policy.ts`.
- 23 Dec 2026 (S2f2b J2b): The RateLimitBucket maintenance handle (`getRateLimitMaintenanceDb`) exposes only `findExpired(now, take)` and `deleteExpired(keys, now)`; the raw `findMany` and `deleteMany` are no longer returned. Both apply the 15-minute window cutoff, now in `src/server/db/retention-policy.ts` and re-exported by the rate-limit module. `findExpired` clamps `take` to 1..500 and throws on a non-integer, and `deleteExpired` returns 0 for no keys and throws above 500 keys. The delete now re-checks the cutoff, so a bucket refreshed by `upsert` between find and delete is kept. `capability-handles.ts` allows only `rateLimitBucket.deleteMany` among rate-limit mutations, alongside `auditIp.deleteMany`.
- 23 Dec 2026 (S2f2b F2b): `runAction` in `src/client/studio-csrf.ts` runs a Server Action with the current CSRF token (`action(token, input)`), retries once after the F1 refresh, and maps the envelope (`{ok:true,data}` or `{ok:false,error:{code}}`; anything else is `INVALID_RESPONSE`). `src/client/csrf-provider.ts` adds `CsrfProvider` (one session per mount, token in memory only), `useApiFetch` and `useAction`; the hooks throw outside the provider, and the provider calls `globalThis.fetch` as a method. Not covered: no DOM or hydration test, no real Server Action transport, no pending state (F3).
- 22 Dec 2026 (S2f2b H2b): each successful CSRF token rotation (POST refresh and GET issue) writes a `csrf.refresh` audit row in the same transaction as the rotation; the row holds the member and session ids and no token or hash; an audit failure returns 503 `UNAVAILABLE` with no cookie and no rotation; a 429 writes no row.
- 22 Dec 2026 (S2f2b F2a-2): `createStudioCsrfSession` (`src/client/studio-csrf.ts`) adds `apiFetch` on the CSRF transport. Path guard: same origin, path equal to its raw text (no dot segments, no decoding), under `/api/studio/`. GET sends no token and never bootstraps or retries; a write ensures a token, serializes `json` once, and retries once after the F1 refresh. The error adapter decides by status: 2xx is data, `CSRF_INVALID` counts only on 403, and a refresh `session_revoked` maps to `UNAUTHORIZED`. Callers must `encodeURIComponent` dynamic path segments. No `runAction` or provider yet (F2b), and no real-browser test.
- 23 Dec 2026 (S2f2b J2a): The AuditIp retention handle (`getAuditIpRetentionDb`) exposes only `findExpired(now, take)` and `deleteExpired(ids, now)`; the raw `findMany` and `deleteMany` are no longer returned. Both apply the 90-day cutoff, `findExpired` clamps `take` to 1..500 and throws on a non-integer, and `deleteExpired` returns 0 for no ids and throws above 500 ids. The delete now re-checks the cutoff, so a row refreshed between find and delete is kept. Windows move to `src/server/db/retention-policy.ts`, re-exported by the audit module. `capability-handles.ts` has its own lint block that bans all auditLog, auditIp and rateLimitBucket mutations except `auditIp.deleteMany`. Rate-limit maintenance (J2b) is unchanged.
- 23 Dec 2026 (S2f2b R): Studio `test` and `test:integration` add a node:test reporter (`apps/studio/scripts/executed-tests-reporter.mjs`) that fails any listed file with no passed or failed test in its per-file summary, printing `executed check: no executed test in <file>`; skipped, todo, empty, and `process.exit(0)` files fail. `check-test-wiring` pins the new runner strings and requires the reporter file. Running `test:integration` without `STUDIO_TIDB_TEST_URL` now exits 1, because every TiDB test skips. Not covered: one passing test in a file while the rest skip, early `return` or assertion-free tests, a parent whose only subtest is skipped (counts as passed), tests removed while one remains, and files not passed to the runner.
- 22 Dec 2026 (S2f2b defineAction add-on): Studio 14-action contract test through `defineAction` plus shared `project.read` (`test/http-define-action-matrix.test.ts`): same actor set and status table as the E matrix, mapped to the wrapper's UNAUTHORIZED, FORBIDDEN and NOT_FOUND codes; the handler runs only on allow. Test-only, no source change; real-route binding and the P2-R63 scope routes stay pending.
- 22 Dec 2026 (S2f2b I-b): Studio syntax guards in the `app/` and `src/` scopes (not every Studio scope; `test/**` is not covered): non-literal `import()`, `Reflect` (dot, bracket, string key, bare or quoted destructure key) and `$parent` (member, bracket, bare or quoted destructure key) are banned; literal `import()` of privileged db internals and generated Prisma follows the static import scopes, case-insensitive; literal `import()` of `console`, `node:fs`, `node:fs/promises`, `node:module`, `process` and `util` is banned in stdio scopes, case-insensitive. Not covered: runtime `$parent` hardening (item J), string-concatenated and template-literal `Reflect`/`$parent` keys, `process.getBuiltinModule`, `createRequire`, literal dynamic `import()` of generated Prisma in `test/**`, and query-suffixed specifiers such as `'../db/capability-handles.ts?x'`.
- 22 Dec 2026 (S2f2b J1): Studio db and tx handles expose only the allow-listed delegate ops as bound methods in plain object literals (`wrap-studio-db.ts`): raw delegates, `$parent` and the extra ops `member.delete`, `member.count` and `session.count` are no longer reachable at runtime; tx `member.findMany` stays for the owner-reset mutant path. Not covered: relation reads and nested writes through allowed ops (J3), maintenance handles (J2), and the full client returned by `readPrismaClientInStudioDbModule`.
- 22 Dec 2026 (S2f2b F2a-1b): `ensureToken` in the Studio client CSRF transport (`src/client/studio-csrf-transport.ts`): one shared bootstrap GET with the same credentials and 10 s deadline; 200 stores the token, 403 `CSRF_INVALID` falls back to refresh, 401 is `session_revoked`, other statuses give `unavailable`, and a 200 without a usable token gives `invalid_response`; it never rejects. No `apiFetch`, `runAction` or provider yet (F2a-2, F2b), and no real-browser test.
- 22 Dec 2026 (S2f2b H2a): CSRF token rotation (POST refresh and GET issue) spends a per-member budget of 5 per 15-minute window; over the limit returns 429 `RATE_LIMITED` with no rotation or cookie; limiter errors return 503 `UNAVAILABLE` (fail closed); the `csrf.refresh` audit row and a cross-instance global limit are not included.
- 22 Dec 2026 (S2f2b G1b): The strict input check for `defineRoute` parts and `defineAction` input walks every nested schema and fails closed on kinds it cannot prove strict (any, unknown, record, map, custom, catch, and a transform reached directly such as `z.preprocess`); nesting deeper than 32 levels is rejected; the K1 top-level catchall probe is removed. Not covered: `.default(value)` returns its value without validating it, and `.overwrite()` reshapes values inside checks.
- 22 Dec 2026 (S2f2b F2a-1): Studio client CSRF token transport (`src/client/studio-csrf-transport.ts`): memory-only token store and single-flight refresh POST with a 10 s default deadline covering headers and body; no bootstrap GET (F2a-1b), `apiFetch` (F2a-2), `runAction` or provider yet (F2b), and no real-browser test.
- 22 Dec 2026 (S2f2b G1a): `defineAction` FormData input rejects a File value, a repeated field (including `_csrf` and `input`), a `__proto__` field, and `input` JSON alongside any other field, with `VALIDATION_ERROR` after the CSRF check; `$ACTION_*` string keys are ignored; multi-value fields must use `input` JSON; `defineRoute` and the strict-schema walk are unchanged.
- 22 Dec 2026 (S2f2b I-a): Studio import bans composed by one `importBans` builder with five disjoint file blocks: `src/server/http`, `audit`, `ratelimit` and `app/api/auth` now ban stdio, Auth.js, generated Prisma and privileged db internals; `src/server/auth` keeps Auth.js access and bans stdio, generated Prisma and privileged db internals; `remove-member-rows` joins the privileged db list; `node:fs/promises`, `node:module` and bare `process` join the stdio bans. Syntax guards for dynamic `import()`, `Reflect` and `$parent` are not included (I-b).
- 22 Dec 2026 (S2f2b K1): `defineRoute` rejects a body that declares `projectId` (required or optional) and any route part (query, params, body) that is not `.strict()` (catchall or loose), so a route cannot declare a body `projectId` (P2-R63); `defineAction` is unchanged; aliasing through `.overwrite()` and handler reads of `request` are not covered.
- 22 Dec 2026 (S2f2b G2): Studio `removeMember` refuses an actor who is not an active owner (checked under the owner lock, also on the plain roster test path) with `RemoveMemberError` code `forbidden`; no delete or audit row. `setMemberStatus` has the same gap and is not changed here.
- 22 Dec 2026 (S2f2b H1): CSRF bootstrap GET (`/api/studio/session/csrf`) accepts a request with no Origin header only when `Sec-Fetch-Site` is exactly `same-origin`; POST still requires Origin. Branch not merged; real browser behaviour not tested.
- 17 Dec 2026 (S2f2b F1 redo): Rewrite F1 node test contract (`settle` helper, 48 rows, design-owned 97-mutant harness); runtime unchanged vs ecc62c4.
- 16 Dec 2026 (S2f2b F1): Studio client CSRF retry core (src/client/csrf-retry.ts): retries a Server Action once on CSRF_INVALID with a single-flight token refresh and a token-changed check; pure logic with node tests; provider, hook, apiFetch and layout wiring (F2, F3) are not included.
- 16 Dec 2026 (S2f2b E): Studio 14-action contract test over synthetic routes (wrapper plus can() matrix for anonymous, viewer, editor, owner and unassigned members); real-route action binding, the two-project release test (P8-R24) and the P2-R63 token, component and fragment scope routes remain pending.
- 16 Dec 2026 (S2f2b D1): Studio entry-point tests for the csrf route export (GET and POST statuses, cookie flags, clear cookie, origin cases) and wrapper no-cookie rows; sign-out wiring, F3 and the real next/headers branch stay not proven.
- 16 Dec 2026 (S2f2b C2b): Studio gate runs check-routes as an explicit step (root script pnpm studio:check-routes); the real-tree test in pnpm studio:test still runs the same check.
- 16 Dec 2026 (S2f2b C2a): Studio check-routes R6: server-action recogniser (checkServerActions) scanning the studio root; enforced by the studio test run only; no explicit CI step or root script yet.
- 16 Dec 2026 (S2f2b C1b-ii): Studio check-routes enforcement: frozen allowlist of two routes, CLI and check:routes script, and a real-tree test run by pnpm studio:test; root pnpm test does not run it; no explicit CI step yet.
- 16 Dec 2026 (S2f2b C1b-i): Studio checkRoutes accepts an allowlist parameter (default empty) with integrity checks and a symlink rule; mechanics only, not wired, not a gate.
- 16 Dec 2026 (S2f2b C1a): Studio `checkRoutes` recognition function only, not wired, not a gate; allowlist and enforcement come in C1b.
- 16 Dec 2026 (S2f2b B2): Studio `check-test-wiring` checks that the three root `studio:*` scripts match pinned strings and that `studio-gate.yml` job `gate` lists `pnpm studio:typecheck:traps`, `pnpm studio:test`, and `pnpm studio:test:integration` once each as step `run:` lines without step-level `if:`, `continue-on-error:`, `shell:`, or `working-directory:`.
- 15 Dec 2026 (S2f2b B1): Studio `check-test-wiring` checks that every `apps/studio/test/*.test.*` file is listed exactly once in studio `test` or `test:integration`, and is the first command of the studio `test` script.
- 11 Dec 2026 (S2f2b A): Studio eslint-policy matrix tests lint through one ESLint Node API instance per sandbox with parity and non-vacuity guards.
- 11 Dec 2026 (S2f2b A0): `check-deps` allows the bare `eslint` import only under `apps/studio/test/**`.
- 11 Dec 2026 (S2f2a r6 closeout): `defineRoute` rejects non-`z.object` top-level input schemas at definition time (F1).
- 11 Dec 2026 (S2f2a r5): Action `projectId` membership gate skips workspace owners via
  `isWorkspaceOwner` (same rule as `can()`); the CSRF cookie clear helpers exist, route wiring is
  not proven.
- 11 Dec 2026 (S2f2a r4): Structured `defineRoute` input `{ query, params, body }` with
  `resolveResource({ query, params })` only; compile-time traps (`studio-route-resolve-traps.ts`);
  `defineAction` project membership before `can()`, FormData `_csrf` stripped before parse; CSRF
  cookie policy tests; rate-limited `csrf.reject` audit contract tests; DB-down 503 on session load;
  `removeMember` target role/status from locked owner rows.
- 11 Dec 2026 (S2f2a r3): Tests for six mutation survivors (Origin unset/missing, strict zod on Zod 4,
  P2-R63 resolveResource contract, handler error redaction, TiDB removeMember lock/tx races);
  `defineRoute` passes thrown errors through `mapThrownHandlerError`; stricter `assertStrictRouteInputSchema`.
- 11 Dec 2026 (S2f2a r2): CSRF GET bootstrap without per-request rotate; rate-limited `csrf.reject`
  audit; `defineAction` order and serializable results; shared DB singleton; strict input schemas;
  P2-R32 403/404 mapping; wrapper order and CSRF tests (review round 1).
- 11 Dec 2026 (S2f2a): Studio `defineRoute` / `defineAction`, per-session CSRF (hash in DB,
  `GET`/`POST /api/studio/session/csrf`), `removeMember` via `StudioTx.removeMemberRows`, eslint
  `unknown`/`Reflect` guards, wrapper matrix and TiDB integration tests; `check:deps` allows
  Studio `zod` (direct dependency `4.6.7`, MIT).
- 10 Dec 2026 (S2f1 r7 option A): Full `PrismaClient` only in a module-private `WeakMap` inside
  `wrap-studio-db.ts`; no exported internal client reader; integration cleanup handles live under
  `server/db/testing/` (not `db/index.ts`); eslint and `check:deps` block privileged db imports
  outside `server/db` and `test/`; `pnpm studio:typecheck` includes `test/**/*.ts`; trimmed unused
  `StudioDb` member ops and `auditIp.findMany` on the main surface.
- 10 Dec 2026 (S2f1 r6): Narrow `StudioDb`/`StudioTx` via mapped Prisma delegates, capability
  handles for retention and rate-limit maintenance, `tx.lockOwnerRows()` only in
  `server/db/owner-lock.ts`, compile-only type traps (`pnpm studio:typecheck:traps`), and
  eslint/check-deps as second layers (no auth-path raw SQL exemptions).
- 10 Dec 2026 (S2f1 r3): Owner reset locks all `role=owner` rows (TiDB interleave + lock-only mutant),
  hardened audit eslint guards and sandbox traps (raw SQL, computed keys, createMany), honest fake-
  transaction and TiDB audit mutation proofs, IP/meta/client-IP polish, rate-limit per-instance note.
- 10 Dec 2026 (S2f1 r2): Review fixes: merged eslint stdio and audit guards (no auth ignore), discriminating P1-b env-owner race, audit-after-failure rollback proofs, strict `validateAuditMeta`, hex pepper env, IP normalization and Vercel client IP rules, rate-limit window and key hardening, `member.disable`/`member.enable` audit names.
- 10 Dec 2026 (S2f1): Audit repository (`append`/`list`), `AuditIp` HMAC and pepper loading,
  `RateLimitBucket` service, owner-reset transaction and lock proofs (P1-a/P1-b), eslint
  append-only guard for `AuditLog`/`AuditIp`, sandbox mutation traps, TiDB integration for audit
  and rate limit (unit via `studio:test`; integration via `studio:test:integration`).
- 10 Dec 2026 (S2e fix r6): Auth logger warn allowlist, P2 logger and mutation tests, temp-dir
  eslint and spy sandboxes, expanded eslint sinks and leak coverage (179 `studio:test` cases).
- 10 Dec 2026 (S2e fix r5): Extend leak harness to stdio and logger sinks, harden auth-scope
  eslint (noInlineConfig, console or stdio aliasing bans), structured auth.error logging
  with allowlisted codes only, and real-source mutation proofs.
- 10 Dec 2026 (S2e fix r4): Credential-leak spy tests (console and Auth.js logger) on auth
  paths, `no-console` eslint gate on `src/server/auth`, `db`, and `audit`, silent default
  Auth.js logger, and console-mutation proofs via eslint plus harness.
- 10 Dec 2026 (S2e fix r3): Sanitize `/api/auth/session` JSON (no token or userId fields),
  pessimistic `SELECT ... FOR UPDATE` roster for last-owner checks (no snapshot `findMany`,
  no `GET_LOCK`), `disableMember` audit `actorId`, memoized auth DB handle, and expanded auth
  mutation plus TiDB concurrent owner-disable tests (`tidb_txn_mode=pessimistic`,
  `transaction_isolation=REPEATABLE-READ`).
- 10 Dec 2026 (S2e fix r2): Auth.js adapter `getUserByEmail` stub (P2-R10), secure `__Host-`
  session cookies by default on production and Preview, revoke sessions for disabled members,
  `disableMember`/`setMemberStatus` with last-owner invariant, `STUDIO_OWNER_RESET` exact `1` only,
  `basePath: '/api/auth'`, and offline `@auth/core` handler and mutation tests.
- 10 Dec 2026 (S2e): Wire Auth.js v5 (`next-auth@5.0.0-beta.32`) behind `apps/studio/src/server/auth`
  with a custom database adapter (session token hashes only, no GitHub token storage), GitHub
  `read:user` sign-in policy, owner recovery, session services, `/api/auth/[...nextauth]` route,
  import-boundary enforcement, and unit/integration auth tests on the TiDB container.
- 10 Dec 2026 (S2d3 round 3): Remove symlink-skippable `vercel-build.mjs` entry guard; entry child-process
  and source scans for env override, console leak, and missing-command fail-open; runner uses caller env only.
- 10 Dec 2026 (S2d3 round 2): Harden Vercel build plan tests (step arg scan, sentinel leak,
  cwd-independent classifier path, spawn runner module) and remove `STUDIO_VERCEL_BUILD_REPO_ROOT`.
- 10 Dec 2026 (S2d3): Add `apps/studio` `vercel-build` script with a unit-tested plan for
  Production `main` classifier and `prisma migrate deploy`, Preview-safe generate and `next build`
  without `DATABASE_URL`; `studio-gate` Studio production build step runs it in Preview mode.
- 10 Dec 2026 (S2d2): Prisma 7 `prisma-client` generator with MariaDB driver adapter factory in
  `apps/studio/src/server/db`, generated client under `apps/studio/src/generated/` (gitignored),
  `studio:prisma:generate`, Studio TiDB integration tests behind `STUDIO_TIDB_TEST_URL`, and
  `studio-gate.yml` TiDB container migrate and integration steps (digest-pinned `pingcap/tidb`
  v8.5.8).
- 10 Dec 2026 (S2d, fix r2): Harden `can()` with `Object.hasOwn` on project assignments, full P2-R15
  matrix and cross-project tests, auth migration dir `20261210`/`000000_s2d_auth_ops_initial`, schema
  shape assertions, and a documented `project.read` shared-scope decision in Part 2 plan.
- 10 Dec 2026 (S2d): Add pure `can()` permission matrix with table tests, Prisma 7 auth/audit/ops
  schema at `prisma/`, first expand migration (relationMode until TiDB FK spike), `studio:prisma:validate`,
  and migration classifier alignment from `main` (S2c).
- 10 Dec 2026 (S2a): Add `apps/studio` Next.js 16 workspace skeleton, extend `check:deps` for
  `apps/studio`, structured server log helper, and save-time duplicate slot validation via
  `@parker2808/cms-core/blocks` (`prepareSlotsForRender`) and `@parker2808/cms-core/tree` (`readTree`).
- 10 Dec 2026 (Studio S2c fix round 2, PR #43): Harden `studio-gate.yml` change detection
  (fail-closed missing base, `git cat-file`, `--no-renames` and `-z` diff), pin zizmor tarball
  sha256 without GitHub API, scope zizmor to `studio-gate.yml`, `persist-credentials: false` on
  checkout, version comments on pinned actions; drop redundant `pnpm build` after `pnpm test`;
  extend `test/studio-gate-workflow.test.mjs` regression and structural assertions.
- 10 Dec 2026 (Studio S2c): Add `.github/workflows/studio-gate.yml` with `changes`, conditional
  `gate`, and required `studio-gate-result` (Part 10 P10-R7); gate runs root and builder checks,
  migration classifier, `git diff --check`, Gitleaks, and optional actionlint/zizmor when workflow
  files change; marker-extracted workflow logic covered by `test/studio-gate-workflow.test.mjs`.
- 10 Dec 2026 (Studio S2b2 fix round 2, PR #42): Classify ALTER clauses from masked tokenizer
  output only; require an explicit `ADD` clause head allow list (P10-R3); detect `ADD FOREIGN KEY`
  only on masked heads (not substring `FOREIGN KEY` in strings or identifiers); run `SET_NOT_NULL`
  per clause even when `-- fk-check: empty` is present; single-pass `splitStatements` for
  classification (no per-statement re-strip); fail `UNPARSEABLE` when executable comment bodies
  contain `--` or `#`; tokenizer fuzz for hidden `DROP TABLE`; privacy fix in mulberry32 test helper.
- 10 Dec 2026 (Studio S2b2, supersedes PR #40): Add `scripts/sql-tokenizer.mjs` as the single
  MySQL/TiDB SQL tokenizer for the migration classifier; statement splitting and all
  comment-aware scanners (`hasUnclosedDelimiters`, `stripSqlComments`,
  `walkSqlOutsideLiterals`, `statementHasFkCheckEmpty`) use it so apostrophes inside
  comments cannot merge statements; regression fixtures and seeded fuzz tests for P10-R3
  splitter rules.
- 10 Dec 2026 (Studio S2b, final lexer delta): Share MySQL line-comment and quoted-literal
  helpers across migration classifier scanners; treat `--` as a comment only when followed by
  whitespace, a control character, or EOF (so `1--1` stays code); backslash escapes in strings;
  regression fixtures for double-dash bypass cases.
- 10 Dec 2026 (Studio S2b, review P2 root cause): Unwrap MySQL/TiDB executable block
  comments in `stripSqlComments` so parenthesized ADD lists and SET_NOT_NULL cannot bypass;
  reject `ADD COLUMN IF NOT EXISTS (...)` and MariaDB `/*M!*/` as UNPARSEABLE; regression
  fixtures for exec-comment splices.
- 10 Dec 2026 (Studio S2b, review round 3): Classify ADD INDEX/KEY only from masked
  clause heads so ADD COLUMN NOT NULL cannot bypass via key/index identifiers or literals.
- 10 Dec 2026 (Studio S2b, review round 2): Harden migration classifier (fail-closed
  comments, per-clause ALTER checks, bypass regression fixtures).
- 10 Dec 2026 (Studio S2b): Add `scripts/check-migrations.mjs` expand migration
  classifier with per-rule fixtures and `pnpm check:migrations` (Part 10 P10-R3,
  P10-R4).

Package version in `package.json` is `0.2.0` after S1e. Parker deferred git tag,
`release-asset.yml` publish, and registry steps until the full Studio v2 plan is ready.

- 9 Dec 2026 (B2d, review round 3): Hermetic packed consumer (tarball extract plus workspace
  symlinks, no npm install), independent core cap check (`8715 === ceil(6972 x 1.25)`), dual-package
  hazard assertion in consumer verify.
- 9 Dec 2026 (B2d, review round 2): Fix react/CSS cap arithmetic (`ceil(measured x 1.25)`), remove
  unused core singleton exports, strengthen externalization and packed-consumer tests
  (`file:` peers, exports-map CSS resolve), and tighten `check-deps` for `src/core`.
- 9 Dec 2026 (B2d): Externalize `@parker2808/cms-builder/core` from the `./react` bundle; add react
  ESM/CJS and `react/styles.css` gzip caps in `measure-builder.mjs`; packed-tarball allowlist and
  consumer tests (CSS, ESM and CJS); `check-deps` allows the builder self-reference from `./react`;
  follow-up read-only and version-permission tests.
- 9 Dec 2026 (B2c, review round 3): Read-only host tests for legacy activate, session handler guards,
  and hidden retry/reload controls; lazy `TreeHistory` ref init; layers selection regression.
- 9 Dec 2026 (B2c, review round 2): Gate host mutations on `permissions.canEdit` (recovery apply,
  activate, undo, redo, autosave), stabilize `DraftTransport` and context `ports`, optional
  `bootstrapDraft` for SSR, explicit `localStudy` (default false), recovery poll stable across inline
  `recoveryStorage`, node `renderToString` host tests, and read-only or custom-kit regressions.
- 9 Dec 2026 (B2c): Add `BuilderHost` and `BuilderVersionActions` under
  `packages/builder/src/react/host` with injected `BuilderDraftPort`, capability flags,
  recovery and version flows, host message keys, and `cms-builder-host-*` styles. Port lil.p
  `BuilderHost` vitest cases plus SSR and inline-port stability regressions.
- 9 Dec 2026 (B2b, review round 2): SSR-safe viewport via `useSyncExternalStore`, stable properties
  sheet focus, read-only layers keyboard, host `children` composition API, neutral brand messages,
  kit Escape guard tests with cancel events, and built-in vs kit sheet docs.
- 9 Dec 2026 (B2b): Add compound `BuilderShell` under `packages/builder/src/react/shell` (palette,
  canvas, layers, toolbar breakpoints, desktop inspector, mobile or tablet properties via default
  `Sheet`). Extend neutral shell message keys, port lil.p `BuilderShell` vitest fidelity cases, and
  merge shell rules into `react/styles.css` with `cms-builder-shell-*` classes. Close default
  `Sheet` and `AlertDialog` on Escape exactly once per dismissal.
- 9 Dec 2026 (B2a, pre-review correction): Record Grok nine-component default kit decision (seven lil.p
  `@portfolio/ui` imports plus Sheet and AlertDialog) in `docs/plans/studio-v2/01-kien-truc-tong.md`
  UI row and `packages/builder/README.md`; keep P1-N4 core gzip at 6366/6972 B via `measure-builder.mjs`
  (level 9, `mtime: 0`).
- 9 Dec 2026 (B2a, review round 3): Stabilize default Sheet and AlertDialog modal effects so parent
  re-renders do not call `close`/`showModal` again; scan builder `test/fixtures` in `check-deps`;
  document 21 `BuilderUiKit` slots and `DefaultSelectValue` label fallback.
- 9 Dec 2026 (B2a, review round 2): Restore builder gate coverage on React tests and `check-deps`
  scans (`src`, `test`, `scripts`; allow test-only tooling imports; skip `test/fixtures` trees only).
  Harden default UI kit modals (`showModal`, Escape, focus return), Select labels and ARIA,
  `canEdit` on Switch and Select, and port fidelity tests aligned with lil.p. Drop unused
  `react-dom` peer from `@parker2808/cms-builder`.
- 9 Dec 2026 (B2a): Add `packages/builder` `./react` entry with `BuilderProvider`, host ports,
  default UI kit (21 `BuilderUiKit` slots in `ports.ts`), English default
  messages, `PropertiesPanel`, and `./react/styles.css`. Extend `check-deps` for builder package
  boundaries (`next-intl`, `@portfolio/*`). Confirm P1-N4 gzip cap 8715 B on `./core` only; measure
  `./react` without a cap (B2d).

- 9 Dec 2026 (B1c): Add `packages/builder/scripts/measure-builder.mjs` with gzip caps on
  `./core` ESM and CJS dist artifacts (measured 6366 B and 6972 B gzip; proposed cap 8715 B each,
  6972 times 1.25 rounded up, P1-N4). Wire measure into builder `pnpm build`, add root
  `builder:measure`, builder packed-tarball test (P1-R30), declare builder eslint devDependencies,
  and deep-freeze shared builder test fixtures.

- 9 Dec 2026 (B1b): Move lil.p builder pure logic into `packages/builder` (`./core`): canvas,
  history, layers keyboard, properties editor model, palette catalog, autosave recovery and
  transport with injected `ComponentRegistry`, `BlockCatalog`, and transport loaders. Add builder
  eslint, `builder:lint`, and node:test coverage ported from lil.p. Root `builder:*` scripts run
  `pnpm build` first.

- 9 Dec 2026 (B1a): Add pnpm workspace member `packages/builder` (`@parker2808/cms-builder`,
  private) with `./core` type ports (`BuilderRegistry`, `DraftTransport`), per-package
  dependency-boundary checks, root `builder:*` scripts, and P1-R11 packed-tarball exclusions for
  `apps/` and `packages/`. No root version or export map change.

- 9 Dec 2026 (S1e): Add `STUDIO_FIELD_LABELS` and `getStudioLabel` on `./release` (P5-R3 EN/VI
  labels for every editable field on the 10 Studio components). Bump package version to
  `0.2.0` without tag or publish. Mark the `./blocks/server` gzip cap as approved in
  `measure-cms-core.mjs`. Extend prose markdown depth guards for `*`, `+`, and ordered list
  markers. Align relative and `https` path ASCII rules in `normalizeProseHref`. Deduplicate
  browser dist scan helpers in `scripts/blocks-server-dist-scan.mjs`.
- 9 Dec 2026 (S1d): Add server-only `./blocks/server` with `renderProseMarkdown` (remark,
  rehype, strict sanitize, safe links, optional image host allowlist). Six pinned runtime
  dependencies are server-only: `unified`, `remark-parse`, `remark-rehype`, `rehype-sanitize`,
  `rehype-stringify`, `unist-util-visit`. Browser subpaths stay free of those imports. Measured
  gzip for `./blocks/server` is 1958 bytes; approved cap in `measure-cms-core.mjs` is 2448 bytes
  (1958 measured times 1.25 rounded up, P1-N3). Plan drift fix in
  `docs/plans/studio-v2/07-pages.md` for P7-R4 and P7-E3. No version bump.
- 9 Dec 2026 (S1c): Add `./blocks` with schema-only generic blocks `page-header`, `prose`,
  `cta-band`, and `slot`; pure `renderTree` with slot map guards; `validateTreeForPublish`
  counts `providesH1`; React `renderTree` accepts `slots`. Additive export map and 8 KiB gzip
  cap for `./blocks`; no version bump.
- 9 Dec 2026 (S1b): Add component config zod docs (`ComponentConfigDoc`, `ComponentOverrideDoc`,
  `STUDIO_COMPONENTS`), `resolveNodeProps`, `createDeliveryClient`, and `verifyWebhook` on
  `./release` (server runtime only). Tighten release bundle import allowlist to `zod` and
  `node:crypto`. Additive only; no version bump.
- 9 Dec 2026 (S1b R2): Fail-closed `verifyWebhook`, per-request `timeoutMs` on
  `createDeliveryClient`, bundled seq floor on cold start, 401/404 fallback warnings, and
  forbidden prop keys on config parse and merge.
- 9 Dec 2026 (S1b R3): Discriminating webhook/delivery regression tests, drift boundary cases,
  README `engines` parity, and call-site note for ignored aborted construction `signal`.
- 9 Dec 2026 (S1a): Add `./release` subpath with `ReleaseEnvelope`, `readRelease`, `TOKEN_SCHEMA`, `CONTRAST_PAIRS`, `resolveTokens`, `renderTokenCss`, and `contrastReport` (React-free, zod only; Node server runtime via `node:crypto`). Additive export map; no version bump.
- 9 Dec 2026 (S1a R2): Harden `renderTokenCss` re-validation and CSS denylist; oklch contrast conversion; theme shadow defaults; release bundle import allowlist in `measure-cms-core`.

- 9 Dec 2026: Document Studio scope and the supersession of the package-only scope. Docs only; no workspace, code, CI, Vercel, database, or deploy change. Same date: note temporary public GitHub visibility until Studio v2 (`docs/plans/studio-v2`) is fully implemented.

- 9 Dec 2026: Add the Studio v2 phased implementation plan (`docs/plans/studio-v2/12-implementation-phases.md`, proposal) and close the round-3 review follow-ups. Docs only.
- 8 Dec 2026: Revise the Studio v2 plans after round-2 review. Role and status fields are zod-checked strings. The daily housekeeping route requires `CRON_SECRET`. Proposals only. No code, database, Vercel, or deploy change.
- 8 Dec 2026: Revise the Studio v2 plans after round-1 review. S0 stays docs-only. Expand migrations are classified in CI and in the Production build. Proposals only. No code, database, Vercel, or deploy change.
- 8 Dec 2026: Add the Studio v2 plan set under `docs/plans/studio-v2/` as Markdown written for AI review (overview, parts 1 to 10, open questions with defaults, README). Proposals only and not approved; no code, database, Vercel, or deploy change. The package-only scope below stays in force until Parker approves the S0 docs change.

- 5 Dec 2026: State Parker's four P2 migration policies are moot in cms-core because Goal B Page migration was dropped: nullable `createdById` with audit provenance, external Cloudinary/lil.p media URLs, age-encrypted Mac-local bundles, and Parker's Mac as sole migration runner. Docs only; historical Unreleased bullets unchanged.

- 5 Dec 2026: Document package-only scope — README, STRUCTURE, PROJECT_CONTEXT, AGENTS, lessons, and archived Goal B plans; repo-local skills point at `src/` only. Record that the Vercel project `lil-p-admin` may still be linked here and is obsolete pending Parker's decision (no agent deletion).

- 5 Dec 2026: Remove Goal B pre-production apps, Page migration tooling, deploy/migration CI, and related fixtures; `@parker2808/cms-core` library only.

- 5 Dec 2026: Page migration import leaves target `createdById` null, stores the source author id in `PageVersion.importSourceCreatedById` (no user FK, not in public DTOs), and allows lil.p `/api/public/media/` and Cloudinary upload URL strings while still rejecting embedded media id properties and broken Cloudinary links. Expand-only Prisma migration; production import stays blocked.

- 5 Dec 2026: Age identity files may use the age-keygen comment header. The rollout runbook now matches armored bundle payloads.

- 5 Dec 2026: Page migration bundle table payloads are age-armored on disk (`age-encryption` via `--age-identity-file`); manifest SHA-256 checksums still cover canonical plaintext rows in memory. Failed decrypt fails closed. Operator deletes bundles 30 days after verified import (documented only). Production import and export stay blocked.

- 5 Dec 2026: Revalidate sender reclaims expired in-progress leases, stays off when only one webhook env name is set, refuses non-test loopback HTTP, and does not follow redirects.

- 5 Dec 2026: CMS API durable signed revalidate webhook sender with `revalidate_delivery`
  outbox, transactional enqueue on publish, in-process lease/retry worker, and
  disposable-MySQL plus loopback unit tests. Receiver remains lil.p B5; no production step.

- 5 Dec 2026: Attribute non-null `createdById` and recognized-media-URL rejection to the offline migration runner. The API README keeps the existing unmapped-media draft-tree rule.

- 5 Dec 2026: Record Parker's final P2 policy (nullable `createdById` with audit provenance, external Cloudinary/lil.p media URLs, age-encrypted Mac-local bundles, Parker's Mac as sole migration runner). This change does not add the audit record, verifier allowlist, or encryption. Production import and export stay blocked. Review fixes restore Parker's explicit approval for merge, deploy, and P2 production steps.

- 5 Dec 2026: Align P2 prep runbook and plan with merged B1–B3, integration gate #9, migration rehearsal #12, and lil.p C3 pin. The author/media policy in this change is not a merged B0.

- 5 Dec 2026: Drop stale B2/B3 lifecycle "draft" wording in STRUCTURE and app READMEs; pre-production and integration-gate facts only.

- 5 Dec 2026: README notes lil.p C3 consumer pin (`77a1350`); docs only.

- 5 Dec 2026: Merge `origin/main` into PR #12 after squash-merge of integration gate
  (#9 at `e945670`); pin public host legacy block keys, guard migration/API/admin tree
  registry drift, and trim `CMS_BLOCK_TYPES` parsing in migration and B2 public reader paths.

- 5 Dec 2026: Sync `test/cms-b2-b3-integration` with `main` (agent docs/skills, front-door
  README); widen B2+B3 integration workflow path filters; refresh `PROJECT_CONTEXT.md`
  ownership for PRs #9 and #12.

- 5 Dec 2026: Claude Code permissions ask before Edit/Write under `.agents/**` (same as
  `.claude/**`); README and project context point skills path at `.agents/skills/`.
  Permissions and docs only; no runtime change.

- 4 Dec 2026: Agent-neutral skills layout (`.agents/skills`, `.claude/skills` symlink,
  `AGENTS.md` Skills section). Docs and skills paths only; no runtime change.

- 4 Dec 2026: Front-door README, docs index, Claude permissions moved to
  `docs/claude-setup.md`, and repo-local skills for gate, migration, packed exports, and
  stack conventions. Docs and skills only; no runtime change.

- 25 Nov 2026: Add canonical agent rules, a Claude Code entry point and guarded permissions
  (feature-branch pushes allowed; `main`, force and deploy denied; secret reads denied
  without blocking `~/.t3/worktrees`), with the current 24/7 operating rule. Docs and
  config only; no runtime change.

- 26 Nov 2026: Drop the broken admin proxy allowlist for public Page routes; public reads
  use the API origin directly in integration tests.

- 16 Nov 2026: Add a draft B2+B3 disposable-MySQL integration gate for built admin/API,
  synthetic Page lifecycle, EN/VI public snapshots, CORS and noindex checks.

- 16 Nov 2026: Gate the versioned lil.p public reader envelope and nested Markdown media
  references.

- 16 Nov 2026: Serve CI's production-built admin and API over ephemeral local HTTPS for the
  real browser gate.

- 2026-11-18: Document Parker's task-scoped full decision authority in project guidance and
  README; all existing gates remain mandatory.

- Rehearse the one-time Page export/import/verify path against a SELECT-only source fixture
  and B2 target schema, with host content validation and drift checks.

- Reject legacy block props or layouts that the public host cannot render, and require
  import/verify `CMS_BLOCK_TYPES` to include published legacy types.

- Align the B2 public Page route/envelope and host tree subset with lil.p's strict reader;
  add shared EN/VI fixtures and reject nested unmapped media.

- Draft isolated Next 16 CMS admin with EN/VI, light/dark, core tree editing, host-only CMS
  Page proxy and mock-backed unit/axe/keyboard CI. No deployment.

- B3 draft admin: prevent implicit legacy-tree overwrite, handle concurrent saves safely,
  save required bilingual SEO titles via CAS, and SSR locale lang.

- Align the admin proxy allowlist with B2's version restore route.

- Align the draft editor and mock tree with B2's hero/page-header/prose subset; reject core
  starter blocks before save or publish.

- Reject recognized media URLs embedded in localized Markdown or nested Page JSON before
  export/import; retain the separate asset-retention gate.

- Add draft SELECT-only consistent Page snapshot bundle and idempotent target import with
  checksums, tested only against synthetic disposable MySQL.

- Draft Page migration kit: strict three-table schema and unresolved author/media checks,
  plus synthetic import verification in an ephemeral MySQL CI service. No production
  migration runner.

- Stage inactive Free Render/Docker and Vercel admin configuration, with schema-only CI
  validation and explicit one-off migration/security gates.

- Document proposed free-tier independent CMS provisioning, Page-only cutover and signed
  published-content consumer contract; no infrastructure or runtime change.

- Specify durable cross-instance webhook delivery completion and retry gates; no runtime
  change.

- Add private API/admin workspace placeholders without changing the root library exports or
  standalone release gate.

## 0.1.0

- First private standalone extraction of the reviewed cms-core package from lil.p main `5ea13342e0e530399771586aed7d99a73986cc0d`.

- Add frozen-install CI gates for types, lint, dependency boundary, tests, packed subpaths and full retained-history secret scan.

- The package remains `UNLICENSED`, private and without a root export; no public registry publication or lil.p consumer switch is part of this release.