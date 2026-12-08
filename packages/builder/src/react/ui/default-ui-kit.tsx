import {
  cloneElement,
  createContext,
  isValidElement,
  type ReactElement,
  type ReactNode,
  use,
  useCallback,
  useId,
  useRef,
  useState,
} from 'react';

import type {
  BuilderAlertDialogActionProps,
  BuilderAlertDialogCancelProps,
  BuilderAlertDialogContentProps,
  BuilderAlertDialogDescriptionProps,
  BuilderAlertDialogFooterProps,
  BuilderAlertDialogHeaderProps,
  BuilderAlertDialogProps,
  BuilderAlertDialogTitleProps,
  BuilderButtonProps,
  BuilderInputProps,
  BuilderSelectContentProps,
  BuilderSelectItemProps,
  BuilderSelectProps,
  BuilderSelectTriggerProps,
  BuilderSelectValueProps,
  BuilderSheetContentProps,
  BuilderSheetProps,
  BuilderSheetTitleProps,
  BuilderSheetTriggerProps,
  BuilderSwitchProps,
  BuilderTextareaProps,
  BuilderUiKit,
} from '../ports';

function join(...parts: Array<string | false | undefined>): string {
  return parts.filter((part): part is string => Boolean(part)).join(' ');
}

export function DefaultButton({ variant = 'default', className, type = 'button', ...rest }: BuilderButtonProps) {
  return (
    <button
      type={type}
      className={join(
        'cms-builder-button',
        variant === 'outline' && 'cms-builder-button--outline',
        variant === 'ghost' && 'cms-builder-button--ghost',
        className,
      )}
      {...rest}
    />
  );
}

export function DefaultInput({ className, ...rest }: BuilderInputProps) {
  return <input className={join('cms-builder-input', className)} {...rest} />;
}

export function DefaultTextarea({ className, ...rest }: BuilderTextareaProps) {
  return <textarea className={join('cms-builder-textarea', className)} {...rest} />;
}

type SelectContextValue = {
  value: string;
  onValueChange: (value: string) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  listId: string;
};

const SelectContext = createContext<SelectContextValue | null>(null);

function useSelectContext(): SelectContextValue {
  const value = use(SelectContext);
  if (!value) throw new Error('Select parts must render inside Select');
  return value;
}

export function DefaultSelect({ value, onValueChange, children }: BuilderSelectProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  return (
    <SelectContext value={{ value, onValueChange, open, setOpen, listId }}>
      <div className="cms-builder-select">{children}</div>
    </SelectContext>
  );
}

export function DefaultSelectTrigger({
  className,
  id,
  'aria-label': ariaLabel,
  children,
  ...rest
}: BuilderSelectTriggerProps & { children?: ReactNode }) {
  const ctx = useSelectContext();
  return (
    <button
      type="button"
      role="combobox"
      id={id}
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      aria-expanded={ctx.open}
      aria-controls={ctx.listId}
      className={join('cms-builder-select-trigger', className)}
      onClick={() => ctx.setOpen(!ctx.open)}
      {...rest}
    >
      {children ?? <DefaultSelectValue />}
    </button>
  );
}

export function DefaultSelectValue(_unused: BuilderSelectValueProps) {
  void _unused;
  const ctx = useSelectContext();
  return <span className="cms-builder-select-value">{ctx.value}</span>;
}

export function DefaultSelectContent({ children }: BuilderSelectContentProps) {
  const ctx = useSelectContext();
  if (!ctx.open) return null;
  return (
    <ul id={ctx.listId} role="listbox" className="cms-builder-select-content">
      {children}
    </ul>
  );
}

export function DefaultSelectItem({ value, children }: BuilderSelectItemProps) {
  const ctx = useSelectContext();
  return (
    <li>
      <button
        type="button"
        role="option"
        aria-selected={ctx.value === value}
        className="cms-builder-select-item"
        onClick={() => {
          ctx.onValueChange(value);
          ctx.setOpen(false);
        }}
      >
        {children}
      </button>
    </li>
  );
}

export function DefaultSwitch({
  id,
  checked,
  onCheckedChange,
  className,
}: BuilderSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      data-state={checked ? 'checked' : 'unchecked'}
      className={join('cms-builder-switch', className)}
      onClick={() => onCheckedChange(!checked)}
    />
  );
}

type SheetContextValue = { open: boolean; setOpen: (open: boolean) => void };

const SheetContext = createContext<SheetContextValue | null>(null);

function useSheetContext(): SheetContextValue {
  const value = use(SheetContext);
  if (!value) throw new Error('Sheet parts must render inside Sheet');
  return value;
}

export function DefaultSheet({ open: controlled, onOpenChange, children }: BuilderSheetProps) {
  const [uncontrolled, setUncontrolled] = useState(false);
  const open = controlled ?? uncontrolled;
  const setOpen = useCallback(
    (next: boolean) => {
      onOpenChange?.(next);
      if (controlled === undefined) setUncontrolled(next);
    },
    [controlled, onOpenChange],
  );
  return <SheetContext value={{ open, setOpen }}>{children}</SheetContext>;
}

export function DefaultSheetTrigger({ children }: BuilderSheetTriggerProps) {
  const ctx = useSheetContext();
  if (isValidElement(children)) {
    return cloneElement(children as ReactElement<{ onClick?: () => void }>, {
      onClick: () => ctx.setOpen(true),
    });
  }
  return (
    <button type="button" className="cms-builder-sheet-trigger" onClick={() => ctx.setOpen(true)}>
      {children}
    </button>
  );
}

export function DefaultSheetContent({ children, className }: BuilderSheetContentProps) {
  const ctx = useSheetContext();
  const ref = useRef<HTMLDialogElement>(null);
  if (!ctx.open) return null;
  return (
    <dialog ref={ref} open className={join('cms-builder-sheet', className)}>
      {children}
    </dialog>
  );
}

export function DefaultSheetTitle({ children }: BuilderSheetTitleProps) {
  return <p className="cms-builder-sheet-title">{children}</p>;
}

type AlertDialogContextValue = { open: boolean; setOpen: (open: boolean) => void };

const AlertDialogContext = createContext<AlertDialogContextValue | null>(null);

function useAlertDialogContext(): AlertDialogContextValue {
  const value = use(AlertDialogContext);
  if (!value) throw new Error('AlertDialog parts must render inside AlertDialog');
  return value;
}

export function DefaultAlertDialog({
  open: controlled,
  onOpenChange,
  children,
}: BuilderAlertDialogProps) {
  const [uncontrolled, setUncontrolled] = useState(false);
  const open = controlled ?? uncontrolled;
  const setOpen = useCallback(
    (next: boolean) => {
      onOpenChange?.(next);
      if (controlled === undefined) setUncontrolled(next);
    },
    [controlled, onOpenChange],
  );
  return <AlertDialogContext value={{ open, setOpen }}>{children}</AlertDialogContext>;
}

export function DefaultAlertDialogContent({ children }: BuilderAlertDialogContentProps) {
  const ctx = useAlertDialogContext();
  if (!ctx.open) return null;
  return (
    <dialog open className="cms-builder-alert-dialog" role="alertdialog">
      {children}
    </dialog>
  );
}

export function DefaultAlertDialogHeader({ children }: BuilderAlertDialogHeaderProps) {
  return <header className="cms-builder-alert-dialog-header">{children}</header>;
}

export function DefaultAlertDialogTitle({ children }: BuilderAlertDialogTitleProps) {
  return <h2 className="cms-builder-alert-dialog-title">{children}</h2>;
}

export function DefaultAlertDialogDescription({ children }: BuilderAlertDialogDescriptionProps) {
  return <p className="cms-builder-alert-dialog-description">{children}</p>;
}

export function DefaultAlertDialogFooter({ children }: BuilderAlertDialogFooterProps) {
  return <footer className="cms-builder-alert-dialog-footer">{children}</footer>;
}

export function DefaultAlertDialogAction({ className, ...rest }: BuilderAlertDialogActionProps) {
  const ctx = useAlertDialogContext();
  return (
    <button
      type="button"
      className={join('cms-builder-button', className)}
      {...rest}
      onClick={(event) => {
        rest.onClick?.(event);
        ctx.setOpen(false);
      }}
    />
  );
}

export function DefaultAlertDialogCancel({ className, ...rest }: BuilderAlertDialogCancelProps) {
  const ctx = useAlertDialogContext();
  return (
    <button
      type="button"
      className={join('cms-builder-button', 'cms-builder-button--outline', className)}
      {...rest}
      onClick={(event) => {
        rest.onClick?.(event);
        ctx.setOpen(false);
      }}
    />
  );
}

export const defaultUiKit: BuilderUiKit = {
  Button: DefaultButton,
  Input: DefaultInput,
  Textarea: DefaultTextarea,
  Select: DefaultSelect,
  SelectTrigger: DefaultSelectTrigger,
  SelectValue: DefaultSelectValue,
  SelectContent: DefaultSelectContent,
  SelectItem: DefaultSelectItem,
  Switch: DefaultSwitch,
  Sheet: DefaultSheet,
  SheetTrigger: DefaultSheetTrigger,
  SheetContent: DefaultSheetContent,
  SheetTitle: DefaultSheetTitle,
  AlertDialog: DefaultAlertDialog,
  AlertDialogContent: DefaultAlertDialogContent,
  AlertDialogHeader: DefaultAlertDialogHeader,
  AlertDialogTitle: DefaultAlertDialogTitle,
  AlertDialogDescription: DefaultAlertDialogDescription,
  AlertDialogFooter: DefaultAlertDialogFooter,
  AlertDialogAction: DefaultAlertDialogAction,
  AlertDialogCancel: DefaultAlertDialogCancel,
};