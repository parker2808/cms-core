# Repository structure

- `src/`, `test/`, `scripts/`: unchanged standalone `@parker2808/cms-core`
  library and its release/packed-export checks.
- `apps/api/`: B2 draft isolated Page API, target-only Prisma schema/migrations,
  auth/session, route contract and disposable-MySQL tests. No deployment.
- `apps/admin/`: B3 admin workspace (placeholder until its own PR).
- `docs/`: implementation context and decisions.

The repository root remains the publishable library package. Its package name,
entrypoints, subpath exports and packed-file allowlist do not move with the
workspace skeleton.
