# @parker2808/cms-builder

Private workspace package for shared Studio builder logic and React UI. B1 ships pure logic on
`./core` with host ports. B2a adds the `./react` provider, ports, and `PropertiesPanel`. B2b adds
compound `BuilderShell` layout parts and shell styles; hosts still replace kit slots and messages.

## Entry

| Subpath | Role |
| --- | --- |
| `./core` | Canvas model and commands, history adapter, layers keyboard, properties editor model, palette catalog, autosave recovery and transport (all host-injected ports) |
| `./react` | `BuilderProvider`, `BuilderShell` and compound shell parts, default UI kit (21 `BuilderUiKit` slots in `ports.ts`), i18n and block meta ports, `PropertiesPanel` |
| `./react/styles.css` | Builder-only `--builder-*` token defaults (`cms-builder-` classes) |

## Ports

Hosts supply:

- `ComponentRegistry` on every command, history, recovery, and transport call (`mergeBuilderRegistry` helps merge starter schemas).
- `BlockCatalog` for palette `newNode` / `paletteKinds` (replaces a host block registry constant).
- `LoadBuilderDraft` and related loaders for draft transport (replaces app API client wiring).
- `RecoveryStorage` for client recovery (for example `localStorage`).
- `./react` adds `BuilderHostPorts`: `t()` messages (`defaultMessages` is English only; the
  `values` argument on `BuilderTranslate` is reserved for future interpolation and is ignored by
  `createDefaultTranslate` today), UI kit,
  block meta, capability flags (`canEdit`, `canPublish`, `canRestore`), `DraftTransport`, optional
  `listVersions` for version history (B2c).

There is no module singleton registry in this package.

Hosts supply UI kit slots (Button, inputs, Select family, Switch, Sheet family, AlertDialog
family). `BuilderUiKit` lists 21 replaceable slots:
Button; Input; Textarea; Select (Select, SelectTrigger, SelectValue, SelectContent, SelectItem);
Switch; Sheet (Sheet, SheetTrigger, SheetContent, SheetTitle); AlertDialog (AlertDialog,
AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter,
AlertDialogAction, AlertDialogCancel). Hosts may replace any slot.

`DefaultSelectValue` shows `ctx.itemLabels[ctx.value]` when a matching `SelectItem` has registered a
string or number label. Until registration runs, or when item `children` are not a plain string or
number, it falls back to the raw `value` string.

## BuilderShell composition

`BuilderShell` wraps `BuilderProvider`, host dispatch, and shell state. With no `children`, it
renders the default layout (`BuilderShell.Layout`). Pass `children` to compose only the parts you
need under the same providers:

```tsx
<BuilderShell pageKey="home" state={state} onDispatch={onDispatch} catalog={catalog}>
  <BuilderShell.Palette />
  <BuilderShell.Canvas />
</BuilderShell>
```

Exported parts: `BuilderShell.Root`, `.Layout`, `.Palette`, `.Layers`, `.Canvas`, `.Inspector`.
They throw if used outside `BuilderShell` (or `Root` when you compose manually).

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