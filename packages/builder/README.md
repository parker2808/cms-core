# @parker2808/cms-builder

Private workspace package for shared Studio builder logic and React UI. Phase B1a exposes
only port types on `./core`; implementation lands in later B1 slices.

## Entry

| Subpath | Role |
| --- | --- |
| `./core` | `BuilderRegistry` and `DraftTransport` type ports aligned with `@parker2808/cms-core/tree` |

## Development

From the repository root:

```sh
pnpm builder:typecheck
pnpm builder:test
pnpm builder:build
```

Or from this directory after a workspace install:

```sh
pnpm typecheck
pnpm test
pnpm build
```

Registry instances are always supplied by the host or Studio adapter; this package does not
define or own a global registry singleton.