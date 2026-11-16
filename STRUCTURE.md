# Repository structure

- `src/`, `test/`, `scripts/`: unchanged standalone `@parker2808/cms-core`
  library and its release/packed-export checks.
- `apps/api/`: B2 isolated API workspace (placeholder until its own PR).
- `apps/admin/`: isolated Next 16 B3 draft (login, EN/VI editor, host-only
  block registry, CAS SEO/tree editor, same-origin security proxy,
  mock-backed tests). No B2
  production integration or deploy.
- `docs/`: implementation context and decisions.

The repository root remains the publishable library package. Its package name,
entrypoints, subpath exports and packed-file allowlist do not move with the
workspace skeleton.
