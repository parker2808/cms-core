import type {
  ActivateBuilderDraft,
  BuilderDraftResponse,
  LoadBuilderDraft,
  PublishBuilderDraft,
  RestoreBuilderVersion,
  SaveBuilderDraft,
} from '@parker2808/cms-builder/core';
import type { BlockCatalog, BuilderPorts, RecoveryStorage } from '@parker2808/cms-builder/core';
import type { DraftTransport } from '@parker2808/cms-core/tree';
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  KeyboardEvent,
  ReactNode,
  Ref,
  TextareaHTMLAttributes,
} from 'react';

export type BuilderLocale = 'en' | 'vi';

/** Neutral message keys for builder UI copy (English defaults ship with the package). */
export type BuilderMessageKey =
  | 'shell.title'
  | 'shell.draft'
  | 'shell.unsaved'
  | 'shell.components'
  | 'shell.layers'
  | 'shell.search'
  | 'shell.canvas'
  | 'shell.select'
  | 'shell.insert'
  | 'shell.move'
  | 'shell.duplicate'
  | 'shell.remove'
  | 'shell.cancel'
  | 'shell.confirm'
  | 'shell.unavailable'
  | 'shell.addSectionFirst'
  | 'shell.invalid'
  | 'shell.picked'
  | 'shell.target'
  | 'shell.position'
  | 'shell.placed'
  | 'shell.selected'
  | 'shell.removed'
  | 'shell.requiredColumn'
  | 'shell.publishHint'
  | 'shell.empty'
  | 'shell.choose'
  | 'shell.layersHint'
  | 'shell.previewWidth'
  | 'shell.layoutGroup'
  | 'shell.contentGroup'
  | 'shell.coreBrand'
  | 'shell.altBrand'
  | 'shell.switchBrand'
  | 'shell.readOnly'
  | 'shell.publishDisabled'
  | 'palette.page'
  | 'palette.section'
  | 'palette.row'
  | 'palette.grid'
  | 'palette.column'
  | 'palette.heading'
  | 'palette.paragraph'
  | 'palette.image'
  | 'palette.button'
  | 'palette.divider'
  | 'palette.spacer'
  | 'palette.legacy-component'
  | 'properties.title'
  | 'properties.base'
  | 'properties.mobile'
  | 'properties.tablet'
  | 'properties.desktop'
  | 'properties.empty'
  | 'properties.unavailable'
  | 'properties.invalid'
  | 'properties.inherited'
  | 'properties.override'
  | 'properties.clear'
  | 'properties.add'
  | 'properties.english'
  | 'properties.vietnamese'
  | 'properties.ids'
  | 'properties.breakpoints'
  | 'properties.addHeading'
  | 'properties.sectionHeading'
  | 'spacing.sm'
  | 'spacing.md'
  | 'spacing.lg'
  | 'choice.latest'
  | 'choice.featured'
  | 'choice.manual'
  | 'choice.default'
  | 'choice.compact'
  | 'versions.publish'
  | 'versions.history'
  | 'versions.loading'
  | 'versions.empty'
  | 'versions.failed'
  | 'versions.retry'
  | 'versions.version'
  | 'versions.restore'
  | 'versions.confirm'
  | 'versions.warning'
  | 'versions.restoreFailed'
  | 'versions.cancel'
  | 'versions.pending'
  | 'host.undo'
  | 'host.redo'
  | 'host.local'
  | 'host.loading'
  | 'host.legacy'
  | 'host.legacyConflict'
  | 'host.activate'
  | 'host.saving'
  | 'host.saved'
  | 'host.dirty'
  | 'host.offline'
  | 'host.conflict'
  | 'host.review'
  | 'host.retry'
  | 'host.reviewChanges'
  | 'host.keepLocal'
  | 'host.reload'
  | 'host.export'
  | 'host.restoreLocal'
  | 'host.dismissRecovery'
  | 'host.recoveryFailed'
  | 'host.noAccess'
  | 'host.versionFailed'
  | 'host.versionConflict'
  | 'host.versionInvalid'
  | 'host.published'
  | 'host.publishedReview'
  | 'host.restored';

export type BuilderMessages = Record<BuilderMessageKey, string>;

export type BuilderTranslate = (
  key: BuilderMessageKey,
  values?: Record<string, string | number>,
) => string;

/** Host i18n port: any message function; package ships default English strings. */
export type BuilderI18nPort = {
  locale: BuilderLocale;
  t: BuilderTranslate;
};

export type BuilderPermissions = {
  canEdit: boolean;
  canPublish: boolean;
  canRestore: boolean;
};

/** Host block metadata (no lil.p constants in the package). */
export type BuilderBlockMetaPort = {
  catalog: BlockCatalog;
  registry: BuilderPorts['registry'];
  isHostComponent(componentType: string): boolean;
  /** Labels for host component types in headings. */
  componentLabel(componentType: string): string | undefined;
  /** Resolve schema-embedded host field keys (for example admin.blocks.*). */
  hostFieldLabel(key: string): string | undefined;
};

export type BuilderVersionListItem = {
  version: number;
  publishedAt: string;
  label?: string;
};

/** Injected by the host for version history (B2c BuilderVersionActions). */
export type ListVersionsFn = (pageKey: string) => Promise<readonly BuilderVersionListItem[]>;

/** Host draft API (replaces app client wiring; used by BuilderHost). */
export type BuilderDraftPort = {
  load: LoadBuilderDraft;
  activate: ActivateBuilderDraft;
  save: SaveBuilderDraft;
  publish: PublishBuilderDraft;
  restore: RestoreBuilderVersion;
};

export type BuilderButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'outline' | 'ghost';
  ref?: Ref<HTMLButtonElement>;
};

export type BuilderInputProps = InputHTMLAttributes<HTMLInputElement>;
export type BuilderTextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement>;

export type BuilderSelectProps = {
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  children: ReactNode;
};

export type BuilderSelectTriggerProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  id?: string;
  'aria-label'?: string;
};

export type BuilderSelectContentProps = { children: ReactNode };
export type BuilderSelectItemProps = { value: string; children: ReactNode };
export type BuilderSelectValueProps = Record<string, never>;

export type BuilderSwitchProps = {
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  className?: string;
  disabled?: boolean;
};

export type BuilderSheetProps = {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
};
export type BuilderSheetTriggerProps = { asChild?: boolean; children: ReactNode };
export type BuilderSheetContentProps = {
  children: ReactNode;
  className?: string;
  'aria-label'?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLDialogElement>) => void;
  onKeyDownCapture?: (event: KeyboardEvent<HTMLDialogElement>) => void;
};
export type BuilderSheetTitleProps = { children: ReactNode };

export type BuilderAlertDialogProps = {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
};
export type BuilderAlertDialogContentProps = { children: ReactNode };
export type BuilderAlertDialogHeaderProps = { children: ReactNode };
export type BuilderAlertDialogTitleProps = { children: ReactNode };
export type BuilderAlertDialogDescriptionProps = { children: ReactNode };
export type BuilderAlertDialogFooterProps = { children: ReactNode };
export type BuilderAlertDialogActionProps = ButtonHTMLAttributes<HTMLButtonElement>;
export type BuilderAlertDialogCancelProps = ButtonHTMLAttributes<HTMLButtonElement>;

export type BuilderUiKit = {
  Button: (props: BuilderButtonProps) => ReactNode;
  Input: (props: BuilderInputProps) => ReactNode;
  Textarea: (props: BuilderTextareaProps) => ReactNode;
  Select: (props: BuilderSelectProps) => ReactNode;
  SelectTrigger: (props: BuilderSelectTriggerProps) => ReactNode;
  SelectValue: (props: BuilderSelectValueProps) => ReactNode;
  SelectContent: (props: BuilderSelectContentProps) => ReactNode;
  SelectItem: (props: BuilderSelectItemProps) => ReactNode;
  Switch: (props: BuilderSwitchProps) => ReactNode;
  Sheet: (props: BuilderSheetProps) => ReactNode;
  SheetTrigger: (props: BuilderSheetTriggerProps) => ReactNode;
  SheetContent: (props: BuilderSheetContentProps) => ReactNode;
  SheetTitle: (props: BuilderSheetTitleProps) => ReactNode;
  AlertDialog: (props: BuilderAlertDialogProps) => ReactNode;
  AlertDialogContent: (props: BuilderAlertDialogContentProps) => ReactNode;
  AlertDialogHeader: (props: BuilderAlertDialogHeaderProps) => ReactNode;
  AlertDialogTitle: (props: BuilderAlertDialogTitleProps) => ReactNode;
  AlertDialogDescription: (props: BuilderAlertDialogDescriptionProps) => ReactNode;
  AlertDialogFooter: (props: BuilderAlertDialogFooterProps) => ReactNode;
  AlertDialogAction: (props: BuilderAlertDialogActionProps) => ReactNode;
  AlertDialogCancel: (props: BuilderAlertDialogCancelProps) => ReactNode;
};

export type BuilderHostPorts = {
  i18n: BuilderI18nPort;
  ui: BuilderUiKit;
  blockMeta: BuilderBlockMetaPort;
  permissions: BuilderPermissions;
  draft: BuilderDraftPort;
  transport: DraftTransport;
  recoveryStorage: RecoveryStorage;
  listVersions?: ListVersionsFn;
};

export type BuilderHostInputPorts = Omit<BuilderHostPorts, 'transport'> & {
  /** Optional tree snapshot for synchronous SSR or hydration without waiting on `draft.load`. */
  bootstrapDraft?: BuilderDraftResponse;
};

export type { BuilderDraftResponse };

export type { BuilderPorts, DraftTransport, RecoveryStorage };