# Project context

## 7. Active work and ownership

- B2 workspace skeleton creates private, empty `apps/api` and `apps/admin`
  workspaces. The existing root package remains the C2 release artifact.
- B2 API implementation and B3 admin implementation are separate, stacked PRs.
  Neither may connect to the lil.p database or copy existing user credentials.

## 9. Verification and handoff

- Run the existing standalone release gate unchanged with a frozen workspace
  install; its packed export and exact file-list assertions must still pass.
- The B2 API PR will add disposable-database CI and source-independent auth.
  No infrastructure provisioning, deployment or production migration is granted.
