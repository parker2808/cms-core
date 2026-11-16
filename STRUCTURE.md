# Repository structure

- `src/`, `test/`, `scripts/`: unchanged standalone `@parker2808/cms-core`
  library and its release/packed-export checks.
- `apps/api/`: B2 draft isolated Page API, target-only Prisma schema/migrations,
  auth/session, route contract and disposable-MySQL tests. No deployment.
- `apps/admin/`: isolated Next 16 B3 draft (login, EN/VI editor, host-only
  block registry, CAS SEO/tree editor, same-origin security proxy,
  mock-backed tests). The separate B2+B3 integration gate uses a disposable
  database and does not deploy.
- `docs/`: implementation context and decisions.

The repository root remains the publishable library package. Its package name,
entrypoints, subpath exports and packed-file allowlist do not move with the
workspace skeleton.
