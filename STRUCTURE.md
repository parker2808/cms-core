# Repository structure

- `src/`, `test/`, `scripts/`: unchanged standalone `@parker2808/cms-core`
  library and its release/packed-export checks.
- `apps/api/`: B2 draft isolated Page API, target-only Prisma schema/migrations,
  auth/session, host tree subset, route contract and disposable-MySQL tests. No deployment.
- `fixtures/public-pages/`: versioned EN/VI tree and legacy published DTOs shared
  with the lil.p public reader contract gate.
- `apps/admin/`: B3 admin workspace (placeholder until its own PR).
- `docs/`: implementation context and decisions.

The repository root remains the publishable library package. Its package name,
entrypoints, subpath exports and packed-file allowlist do not move with the
workspace skeleton.
