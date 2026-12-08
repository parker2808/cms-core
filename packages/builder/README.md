# @parker2808/cms-builder

Private workspace package for shared Studio builder logic and React UI. `./core` ships pure logic
with host ports. `./react` ships the provider, compound shell, properties panel, host session, and
default UI kit. Hosts inject catalogs, draft I/O, permissions, messages, and kit slots.

## Entries

| Subpath | Role |
| --- | --- |
| `./core` | Canvas model and commands, history, layers keyboard, properties editor model, palette catalog, autosave recovery and transport (host-injected ports) |
| `./react` | `BuilderProvider`, `BuilderHost`, `BuilderShell` compound parts, default UI kit (21 `BuilderUiKit` slots), i18n and block meta ports, `PropertiesPanel` |
| `./react/styles.css` | Builder-only `--builder-*` token defaults (`cms-builder-*` classes) |

Import styles once where you mount the shell or host:

```ts
import '@parker2808/cms-builder/react/styles.css';
```

## Single `./core` instance

The `./react` bundle marks `@parker2808/cms-builder/core` as external. Import both entries from the
same installed package version so Node and bundlers share one core module instance. Do not mix
multiple versions or duplicate tarballs.

Use either ESM or CJS consistently for both entries in one process. Loading `./core` as ESM and
`./react` as CJS (or the reverse) can instantiate two separate copies of `./core` and break shared
state.

Packed tarballs include `package/LICENSE` copied from the repository root LICENSE during `pnpm pack`.

## Gzip caps (P1-N4)

Measured in `scripts/measure-builder.mjs` on every `pnpm build` (gzip level 9, `mtime: 0`). Build
fails when any cap is exceeded. React and CSS caps are `ceil(measured gzip x 1.25)` from the
recorded baseline constants in that script. Core caps stay at 8715 B each (confirmed on `main`).

| Artifact | Measured (B) | Cap (B) |
| --- | ---: | ---: |
| `dist/core.js` | 6366 | 8715 |
| `dist/core.cjs` | 6972 | 8715 |
| `dist/react.js` | 23860 | 29825 |
| `dist/react.cjs` | 24657 | 30822 |
| `dist/react/styles.css` | 3798 | 4748 |

Root `@parker2808/cms-core` caps are unchanged.

## Ports

Hosts supply:

- `ComponentRegistry` on every command, history, recovery, and transport call (`mergeBuilderRegistry` helps merge starter schemas).
- `BlockCatalog` for palette `newNode` / `paletteKinds`.
- `LoadBuilderDraft` and related loaders for draft transport.
- `RecoveryStorage` for client recovery (for example `localStorage`).
- `./react` adds `BuilderHostPorts`: `t()` messages (`defaultMessages` is English only; the `values` argument on `BuilderTranslate` is reserved for future interpolation and is ignored by `createDefaultTranslate` today), UI kit, block meta, capability flags, `BuilderDraftPort`, derived `DraftTransport` inside `BuilderHost`, `RecoveryStorage`, optional `listVersions`.

`permissions.canEdit` defaults to **true** when omitted in shell demos and tests. Set `canEdit: false`
for read-only hosts. On `BuilderHostInputPorts`, hosts must set `permissions.canPublish` and
`permissions.canRestore` explicitly. Production hosts usually pass both as `false` unless the user
may publish or restore.

There is no module singleton registry in this package.

### UI kit contract

Hosts supply UI kit slots (Button, inputs, Select family, Switch, Sheet family, AlertDialog
family). `BuilderUiKit` lists 21 replaceable slots. Custom `Button` components must forward `ref`
and standard button props. The shell wires `onKeyDown` / `onKeyDownCapture` only on built-in dialogs;
mobile **properties** use the kit `Sheet`, where the default implementation traps Tab and closes
once on Escape via an internal guard.

`DefaultSelectValue` shows `ctx.itemLabels[ctx.value]` when a matching `SelectItem` has registered a
string or number label. Until registration runs, or when item `children` are not a plain string or
number, it falls back to the raw `value` string.

## BuilderHost

`BuilderHost` owns the editing session for one page: loads the active draft through `draft.load`,
debounced autosave with expected revision, local recovery, undo and redo, and publish or restore via
`BuilderVersionActions`. Pass `userId` for recovery keys and `BuilderHostInputPorts` (include `draft`;
the host fills `DraftTransport` internally). Pass `localStudy={true}` for local-only composition without remote I/O.

| Port | Role |
| --- | --- |
| `draft.load` | Read builder draft (`tree` or legacy mode) |
| `draft.activate` | Activate a local tree draft on the server |
| `draft.save` | Save draft with compare-and-swap revision |
| `draft.publish` | Publish acknowledged revision |
| `draft.restore` | Restore a published version into the draft |
| `recoveryStorage` | Persist local recovery (for example `localStorage`) |
| `listVersions` | Published version list for the history sheet |
| `permissions.canPublish` / `canRestore` | Show publish or restore controls |
| `permissions.canEdit` | Gate mutations, undo, redo, recovery apply, activate, and status-bar retry (navigation and selection stay available when false) |

## BuilderShell composition

`BuilderShell` wraps `BuilderProvider`, host dispatch, and shell state. With no `children`, it
renders the default layout (`BuilderShell.Layout`). Pass `children` to compose only the parts you
need under the same providers. Do not nest `BuilderShell` inside another `BuilderShell` (or call
`BuilderShell.Root` alone): each root creates a separate shell state instance. Prefer one
`BuilderShell` per page.

Exported parts: `BuilderShell.Layout`, `.Palette`, `.Layers`, `.Canvas`, `.Inspector`. They throw if
used outside `BuilderShell`. `BuilderShell.Root` exists for internal layout; hosts should use
`BuilderShell` instead of composing `Root` manually.

Built-in shell dialogs: mobile or tablet **components**, **layers**, and **delete confirm** sheets
use the shell backdrop markup. **Properties** on small viewports uses the replaceable kit `Sheet`
when `renderProperties` is set. Optional `brandPreview` shows a host-labeled `data-brand` toggle;
alternate `--builder-*` tokens are set on `.cms-builder-shell[data-brand='alt']` in host CSS.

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

### Packed consumer test

`test/packed-exports.test.mjs` packs `@parker2808/cms-builder` and `@parker2808/cms-core`, extracts
both tarballs into a temp `node_modules` tree, symlinks workspace `react`, `react-dom`, `zod`, and
cms-core runtime dependencies, then runs ESM/CJS resolution checks with Node only. No `npm install`
and no registry access.