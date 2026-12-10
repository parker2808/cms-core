# Repository structure

- `src/`, `test/`, `scripts/`: standalone `@parker2808/cms-core` library (`src/blocks/` holds generic block zod schemas), dependency-boundary checks, migration expand classifier (`scripts/sql-tokenizer.mjs`, `scripts/check-migrations.mjs`, and `scripts/check-migrations-fixtures/`), packed-export tests, and gzip budget measurement.
- `docs/`: package specs, agent guidance, lessons, Studio v2 proposals under `docs/plans/studio-v2/` (not approved), and archived Goal B proposals under `docs/archive/`.
- `packages/builder/`: private `@parker2808/cms-builder` workspace package (`./core` logic, `./react`
  UI including `BuilderHost`, `BuilderShell`, `./react/styles.css`, `scripts/measure-builder.mjs`
  gzip caps on core, react, and CSS). lil.p and Studio import it.
- `apps/studio/`: private Next.js app (design tokens, component configuration, page templates, releases, delivery API); not part of the packed artifact. `apps/studio/src/server/db/` builds the Prisma client via `@prisma/adapter-mariadb` (TCP). Generated client output is `apps/studio/src/generated/prisma/` (gitignored; `pnpm studio:prisma:generate`).
- `prisma/`: Studio database schema and expand-only migrations (auth, audit, ops tables); `prisma.config.ts` at the repo root targets Prisma 7 offline validate and future migrate deploy. Generator block uses `prisma-client` with output under `apps/studio`.
- `.github/workflows/`: `release-gate.yml` (root package `standalone` check), `studio-gate.yml` (path filter job `changes`, conditional `gate`, required `studio-gate-result`), and `release-asset.yml` (private GitHub Release tarball). No application or deploy workflows.

The repository root is the publishable library package. Its `package.json` name, subpath exports, `typesVersions`, `files`, and `sideEffects` define the release artifact. Host applications and their content management, content APIs and databases live in lil.p. Studio has its own database and delivery API under `apps/studio/`. Dependencies point from lil.p to cms-core only.