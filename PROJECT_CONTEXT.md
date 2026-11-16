# Project context

## 7. Active work and ownership

- B2 develops the private `apps/api` workspace with isolated Page tables and
  new admin sessions. `apps/admin` is the separate B3 workspace; the root
  remains the C2 release artifact with unchanged exports.
- B2 API implementation and B3 admin implementation are separate, stacked PRs.
  Neither may connect to the lil.p database or copy existing user credentials.

## 9. Verification and handoff

- Run the existing standalone release gate unchanged with a frozen workspace
  install; its packed export and exact file-list assertions must still pass.
- The B2 API PR adds disposable-database CI and source-independent auth.
  The browser route/DTO is in `apps/api/README.md`; four public fixtures cover
  EN/VI tree and legacy snapshots. Host rendering and exact-head cross-repo
  integration, author provenance and media retention remain review gates.
  No infrastructure provisioning, deployment or production migration is granted.
