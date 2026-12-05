---
name: cms-stack-conventions
description: >-
  cms-core library stack: tsup build, React 19 peers, Zod 4, subpaths under src/.
  Points to shared core skill names for library APIs, security, and gates.
---

# CMS stack conventions

Verify versions from root `package.json` before citing them.

## Library (`src/`, root `@parker2808/cms-core`)

| Area | Stack | Notes |
| --- | --- | --- |
| Build | tsup 8.x, TypeScript 5.9 | Outputs `dist/` subpaths |
| Peers | React 19, React DOM 19, Zod 4 | Declared in root `package.json` |
| Modules | `engine`, `tree`, `contracts`, `react`, `react/server`, `theme.css` | Host-owned block defs stay in lil.p |

Load `react-next-conventions` for React-facing **library** APIs (not a host app shell).
Load `typescript-best-practices` for shared types and module boundaries.

## Cross-cutting

| Task | Shared core skill (name only) |
| --- | --- |
| PR ready / handoff | `local-gate-first` (repo gate detail: `cms-local-gate`) |
| Secrets / env paths | `secrets-hygiene` |
| Public API surface (if exposing new contracts) | `web-api-security-review` |

Repository layout: [STRUCTURE.md](../../../STRUCTURE.md). Long package narrative:
[docs/agent-rules.md](../../../docs/agent-rules.md).