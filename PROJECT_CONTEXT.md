# Project context

## 7. Active work and ownership

- B2 develops the private `apps/api` workspace with isolated Page tables and
  new admin sessions. `apps/admin` is the separate B3 workspace; the root
  remains the C2 release artifact with unchanged exports.
- B2 API implementation and B3 admin implementation are separate, stacked PRs.
  Neither may connect to the lil.p database or copy existing user credentials.
- Deployment configuration is staged but inactive: Render Free auto-deploy is
  off, Vercel admin uses the B3 guarded proxy, and production migration is
  blocked until a reviewed single-runner task and target-only identity proof.

## 9. Verification and handoff

- Run the existing standalone release gate unchanged with a frozen workspace
  install; its packed export and exact file-list assertions must still pass.
- The B2 API PR adds disposable-database CI and source-independent auth.
  The browser route/DTO is in `apps/api/README.md`; four public fixtures cover
  EN/VI tree and legacy snapshots. Host rendering and exact-head cross-repo
  integration, author provenance and media retention remain review gates.
  No infrastructure provisioning, deployment or production migration is granted.
- The Page content migration PR stacks on B2. Its checksummed bundle, host
  content gate and target verifier are proven only with disposable databases;
  a real import remains gated on author/media policy and separate approval.
- Render's Blueprint schema CI check is only structural validation; it is not
  evidence that the B2 image builds, the B3 app is secure or Free is available.
- The manual migration script guards one approved host with an atomic lock and
  checks CMS target identity; operators must exclude runners on other hosts.
- The deploy-config CI pins B2 source and tests the image against disposable
  MySQL; its health route is `/api/cms/health`. Service creation still needs
  the separate operator go, Free quota check and target-only identity proof.
