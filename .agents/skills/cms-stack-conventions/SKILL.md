---
name: cms-stack-conventions
description: >-
  cms-core stack map: Next 16 React 19 admin, Nest 11 Prisma 7 API, tsup library
  in src/. Points to shared core skill names for UI, API, DB, security, and gates.
---

# CMS stack conventions

Verify versions from workspace `package.json` files before citing them.

## Library (`src/`, root package)

| Area | Stack | Notes |
| --- | --- | --- |
| Build | tsup 8.x, TypeScript 5.9 | Outputs `dist/` subpaths |
| Peers | React 19, React DOM 19, Zod 4 | Declared in root `package.json` |
| Modules | `engine`, `tree`, `contracts`, `react`, `react/server`, `theme.css` | Host-owned block defs stay outside core |

Load `react-next-conventions` only for React-facing **library** APIs, not admin pages.

## Admin — `apps/admin` (`@parker2808/cms-admin`)

- **Next.js ^16**, **React ^19** (see `apps/admin/package.json`).
- Mock-backed unit tests; Playwright e2e in CI (`admin-gate.yml`).
- Parker decision: admin UI adopts **shadcn/ui + Tailwind** — when adding or
  restyling admin UI, load shared skill **`shadcn-tailwind-conventions`** (name only).
- Load **`nextjs-best-practices`**, **`react-next-conventions`**, and
  **`ui-before-after-evidence`** for admin UX or routing changes.

## API — `apps/api` (`@parker2808/cms-api`)

- **NestJS ^11**, **Prisma ^7** with MariaDB adapter, **Zod ^4** (see `apps/api/package.json`).
- Disposable MySQL CI (`api-disposable.yml`); never lil.p credentials.
- Load **`nestjs-best-practices`**, **`prisma-best-practices`**, **`web-api-security-review`**, and **`db-migration-safety`** for API/schema work.

## Cross-cutting

| Task | Shared core skill (name only) |
| --- | --- |
| PR ready / handoff | `local-gate-first` (repo gate detail: `cms-local-gate`) |
| Secrets / env paths | `secrets-hygiene` |
| Schema migrations | `db-migration-safety` |
| Public API surface | `web-api-security-review` |

Repository layout: [STRUCTURE.md](../../../STRUCTURE.md). Long package narrative:
[docs/agent-rules.md](../../../docs/agent-rules.md).