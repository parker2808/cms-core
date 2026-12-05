---
name: cms-migrate-once
description: >-
  Documents scripts/migrate-cms-once.mjs and tools/migrate — lock, 0600 env
  file, operator-only Prisma deploy. Instruction-only: agents never run migration
  or read db.env; Parker runs it.
---

# CMS one-time migration (operators only)

**Agents never run** `scripts/migrate-cms-once.mjs`, `tools/migrate/cli.mjs`
export/import against real hosts, or **read** `~/.config/cms-core/db.env` or any
`.env` file.

## Production Prisma deploy (single approved host)

Script: [scripts/migrate-cms-once.mjs](../../../scripts/migrate-cms-once.mjs)

- Parker passes a **local env file path** (mode **0600**); the script loads it
  with `node --env-file` and runs
  `pnpm --filter @parker2808/cms-api exec prisma migrate deploy`.
- Target identity guard: `CMS_DATABASE_NAME` must match `^cms_[a-z0-9_]+$` and
  align with the MySQL URL database segment.
- Atomic lock: `~/.t3/locks/cms-core-migrate.lock` — a second invocation on the
  same host fails until the lock is cleared manually after investigation.

Draft kit (SELECT-only export/import design, disposable CI only):
[tools/migrate/README.md](../../../tools/migrate/README.md).

CLI entrypoints (synthetic/disposable CI only unless separately authorized):

- `node tools/migrate/cli.mjs export --source-connection-file …`
- `node tools/migrate/cli.mjs import --target-connection-file …`

Connection files must be owner-readable **0600** regular files outside Git.

## When documenting or reviewing

- Cite STRUCTURE.md and PROJECT_CONTEXT.md migration gates; do not grant cutover.
- Load shared skill `db-migration-safety` for migration PRs; load `secrets-hygiene`
  when env paths or connection-file rules appear in the diff.