# @parker2808/cms-builder

Private workspace package for shared Studio builder logic and React UI. B1b ships pure logic on
`./core` with host ports; B2 adds compound React UI.

## Entry

| Subpath | Role |
| --- | --- |
| `./core` | Canvas model and commands, history adapter, layers keyboard, properties editor model, palette catalog, autosave recovery and transport (all host-injected ports) |

## Ports

Hosts supply:

- `ComponentRegistry` on every command, history, recovery, and transport call (`mergeBuilderRegistry` helps merge starter schemas).
- `BlockCatalog` for palette `newNode` / `paletteKinds` (replaces a host block registry constant).
- `LoadBuilderDraft` and related loaders for draft transport (replaces app API client wiring).
- `RecoveryStorage` for client recovery (for example `localStorage`).

There is no module singleton registry in this package.

## Development

Root `pnpm build` runs before `pnpm builder:typecheck`, `pnpm builder:test`, and
`pnpm builder:build` (cold checkout safe).

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm builder:lint
pnpm builder:typecheck
pnpm builder:test
pnpm builder:build
```

Or from this directory after a workspace install and root build:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```