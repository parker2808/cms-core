import {
  cloneElement,
  createContext,
  isValidElement,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useId,
  useMemo,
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
  itemLabels: Record<string, string>;
  registerItemLabel: (value: string, label: string) => void;
};

const SelectContext = createContext<SelectContextValue | null>(null);

function useSelectContext(): SelectContextValue {
  const value = use(SelectContext);
  if (!value) throw new Error('Select parts must render inside Select');
  return value;
}

export function DefaultSelect({ value, onValueChange, disabled, children }: BuilderSelectProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [itemLabels, setItemLabels] = useState<Record<string, string>>({});
  const registerItemLabel = useCallback((itemValue: string, label: string) => {
    setItemLabels((previous) =>
      previous[itemValue] === label ? previous : { ...previous, [itemValue]: label },
    );
  }, []);
  const rootRef = useRef<HTMLDivElement>(null);

  const closeSelect = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSelect();
      }
    }
    function onPointerDown(event: globalThis.MouseEvent) {
      const root = rootRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        closeSelect();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [closeSelect, open]);

  const onValueChangeStable = useCallback(
    (next: string) => {
      if (disabled) return;
      onValueChange(next);
    },
    [disabled, onValueChange],
  );
  const setOpenStable = useCallback(
    (next: boolean) => {
      if (disabled) return;
      setOpen(next);
    },
    [disabled],
  );

  const contextValue = useMemo(
    () => ({
      value,
      onValueChange: onValueChangeStable,
      open: disabled ? false : open,
      setOpen: setOpenStable,
      listId,
      itemLabels,
      registerItemLabel,
    }),
    [disabled, itemLabels, listId, onValueChangeStable, open, registerItemLabel, setOpenStable, value],
  );

  return (
    <SelectContext value={contextValue}>
      <div ref={rootRef} className="cms-builder-select">
        {children}
      </div>
    </SelectContext>
  );
}

export function DefaultSelectTrigger({
  className,
  id,
  'aria-label': ariaLabel,
  children,
  onClick,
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
      {...rest}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) ctx.setOpen(!ctx.open);
      }}
    >
      {children ?? <DefaultSelectValue />}
    </button>
  );
}

export function DefaultSelectValue(_unused: BuilderSelectValueProps) {
  void _unused;
  const ctx = useSelectContext();
  const label = ctx.itemLabels[ctx.value] ?? ctx.value;
  return <span className="cms-builder-select-value">{label}</span>;
}

export function DefaultSelectContent({ children }: BuilderSelectContentProps) {
  const ctx = useSelectContext();
  if (!ctx.open) {
    return <div hidden aria-hidden="true">{children}</div>;
  }
  return (
    <div id={ctx.listId} role="listbox" className="cms-builder-select-content">
      {children}
    </div>
  );
}

export function DefaultSelectItem({ value, children }: BuilderSelectItemProps) {
  const { registerItemLabel, value: selected, onValueChange, setOpen } = useSelectContext();
  const label = typeof children === 'string' || typeof children === 'number' ? String(children) : value;
  useEffect(() => {
    registerItemLabel(value, label);
  }, [label, registerItemLabel, value]);
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected === value}
      className="cms-builder-select-item"
      onClick={() => {
        onValueChange(value);
        setOpen(false);
      }}
    >
      {children}
    </button>
  );
}

export function DefaultSwitch({
  id,
  checked,
  onCheckedChange,
  className,
  disabled,
}: BuilderSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      data-state={checked ? 'checked' : 'unchecked'}
      className={join('cms-builder-switch', className)}
      onClick={() => {
        if (disabled) return;
        onCheckedChange(!checked);
      }}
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

function useModalDialog(
  open: boolean,
  onClose: () => void,
  dialogRef: React.RefObject<HTMLDialogElement | null>,
) {
  const triggerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const modalActiveRef = useRef(false);
  const closeOnceRef = useRef(false);

  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) {
      if (!open) modalActiveRef.current = false;
      return;
    }
    const activeDialog = dialog;

    const opening = !modalActiveRef.current;
    if (opening) {
      closeOnceRef.current = false;
      triggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      modalActiveRef.current = true;
    }

    function requestClose() {
      if (closeOnceRef.current) return;
      closeOnceRef.current = true;
      onCloseRef.current();
      queueMicrotask(() => {
        closeOnceRef.current = false;
      });
    }
    function handleCancel(event: Event) {
      event.preventDefault();
      requestClose();
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        requestClose();
      }
    }
    function handleTabTrap(event: KeyboardEvent) {
      if (event.key !== 'Tab' || !activeDialog.open) return;
      const items = Array.from(
        activeDialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]',
        ),
      );
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keydown', handleTabTrap, true);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keydown', handleTabTrap, true);
      if (!modalActiveRef.current) return;
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      triggerRef.current?.focus();
      modalActiveRef.current = false;
    };
  }, [dialogRef, open]);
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
    return cloneElement(children as ReactElement<{ onClick?: (event: ReactMouseEvent) => void }>, {
      onClick: (event: ReactMouseEvent) => {
        (children as ReactElement<{ onClick?: (event: ReactMouseEvent) => void }>).props.onClick?.(
          event,
        );
        if (!event.defaultPrevented) ctx.setOpen(true);
      },
    });
  }
  return (
    <button type="button" className="cms-builder-sheet-trigger" onClick={() => ctx.setOpen(true)}>
      {children}
    </button>
  );
}

export function DefaultSheetContent({
  children,
  className,
  'aria-label': ariaLabel,
  onKeyDown,
  onKeyDownCapture,
}: BuilderSheetContentProps) {
  const ctx = useSheetContext();
  const ref = useRef<HTMLDialogElement>(null);
  useModalDialog(ctx.open, () => ctx.setOpen(false), ref);
  if (!ctx.open) return null;
  return (
    <dialog
      ref={ref}
      className={join('cms-builder-sheet', className)}
      aria-modal="true"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      onKeyDownCapture={onKeyDownCapture}
    >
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
  const ref = useRef<HTMLDialogElement>(null);
  useModalDialog(ctx.open, () => ctx.setOpen(false), ref);
  if (!ctx.open) return null;
  return (
    <dialog ref={ref} className="cms-builder-alert-dialog" role="alertdialog" aria-modal="true">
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