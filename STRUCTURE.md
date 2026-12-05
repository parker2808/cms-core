# Repository structure

- `src/`, `test/`, `scripts/`: unchanged standalone `@parker2808/cms-core`
  library and its release/packed-export checks.
- `apps/api/`: B2 isolated Page API (pre-production), target-only Prisma schema/migrations,
  auth/session, host tree subset, signed revalidate outbox sender (`src/revalidate/`),
  route contract and disposable-MySQL tests. No deployment.
- `apps/admin/`: pre-production isolated Next 16 B3 (login, EN/VI editor, host-only block registry,
  CAS SEO/tree editor, same-origin security proxy, mock-backed tests). The separate B2+B3
  integration gate uses a disposable database and does not deploy.
- `fixtures/public-pages/`: versioned EN/VI tree and legacy published DTOs shared with the
  lil.p public reader contract gate.
- `fixtures/public-host-registry-keys.json`: pinned tree-component and legacy block type lists
  shared with the migration host-registry gate and drift tests.
- `tools/migrate/`: read-only Page exporter, private checksummed bundle, host-registry legacy
  content gate, runtime block allowlist check, idempotent target importer and post-import
  verifier with disposable DB tests.
- `docs/`: implementation context and decisions.
- `render.yaml`, `.dockerignore`, `apps/api/Dockerfile`: inactive Free API Blueprint and Docker
  build/start contract; migration remains a one-off gate.
- `apps/admin/vercel.json`: Next.js and noindex headers; the B3 application owns its
  authenticated same-origin API proxy and environment configuration.
- `.github/workflows/deploy-config.yml`: schema/header checks and a parallel disposable-MySQL
  Docker smoke job against a pinned B2 head, not a deploy.
- `scripts/migrate-cms-once.mjs`: manual, locked one-off Prisma migration runner for the sole
  approved operator host; never called by service startup or CI.

The repository root remains the publishable library package. Its package name, entrypoints,
subpath exports and packed-file allowlist do not move with the workspace skeleton.