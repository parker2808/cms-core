import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  cleanup();
});

function dismissDialogWithEscape(dialog: HTMLElement) {
  fireEvent.keyDown(dialog, { key: 'Escape' });
  dialog.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
}

import {
  DefaultSelect,
  DefaultSelectContent,
  DefaultSelectItem,
  DefaultSelectTrigger,
  DefaultSelectValue,
  defaultUiKit,
} from './ui/default-ui-kit';

const {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetTitle,
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} = defaultUiKit;

it('opens and closes the default Sheet and returns focus to the trigger', () => {
  render(
    <Sheet>
      <SheetTrigger>
        <button type="button">Open history</button>
      </SheetTrigger>
      <SheetContent>
        <SheetTitle>Version history</SheetTitle>
      </SheetContent>
    </Sheet>,
  );
  const trigger = screen.getByRole('button', { name: 'Open history' });
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.getByText('Version history')).toBeInTheDocument();
  dismissDialogWithEscape(screen.getByRole('dialog'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('composes SheetTrigger onClick with the child handler', () => {
  const childClick = vi.fn();
  render(
    <Sheet>
      <SheetTrigger>
        <button type="button" onClick={childClick}>
          Open
        </button>
      </SheetTrigger>
      <SheetContent>
        <SheetTitle>Panel</SheetTitle>
      </SheetContent>
    </Sheet>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  expect(childClick).toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('confirms actions in the default AlertDialog and closes on Escape', () => {
  const onConfirm = vi.fn();
  function Demo() {
    const [open, setOpen] = useState(true);
    return (
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogTitle>Restore draft</AlertDialogTitle>
          <AlertDialogDescription>Replace the current draft?</AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={onConfirm}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  render(<Demo />);
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
  expect(onConfirm).toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('shows the localized Select trigger label for the stored value', () => {
  render(
    <DefaultSelect value="sm" onValueChange={() => {}}>
      <DefaultSelectTrigger aria-label="Spacing">
        <DefaultSelectValue />
      </DefaultSelectTrigger>
      <DefaultSelectContent>
        <DefaultSelectItem value="sm">Small</DefaultSelectItem>
        <DefaultSelectItem value="md">Medium</DefaultSelectItem>
      </DefaultSelectContent>
    </DefaultSelect>,
  );
  expect(screen.getByRole('combobox', { name: 'Spacing' })).toHaveTextContent('Small');
});

it('does not close and reopen the Sheet when a parent re-renders with the dialog open', () => {
  const closeSpy = vi.spyOn(HTMLDialogElement.prototype, 'close');
  const showModalSpy = vi.spyOn(HTMLDialogElement.prototype, 'showModal');

  function Demo() {
    const [tick, setTick] = useState(0);
    return (
      <div>
        <button type="button" onClick={() => setTick((value) => value + 1)}>
          Bump {tick}
        </button>
        <Sheet open>
          <SheetContent>
            <SheetTitle>History</SheetTitle>
            <input aria-label="Draft note" />
          </SheetContent>
        </Sheet>
      </div>
    );
  }

  render(<Demo />);
  const dialog = screen.getByRole('dialog');
  const input = screen.getByLabelText('Draft note');
  input.focus();
  expect(document.activeElement).toBe(input);
  expect(showModalSpy).toHaveBeenCalledTimes(1);
  closeSpy.mockClear();
  showModalSpy.mockClear();

  fireEvent.click(screen.getByRole('button', { name: /Bump/ }));
  expect(closeSpy).not.toHaveBeenCalled();
  expect(showModalSpy).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
  expect(dialog).toHaveAttribute('open');

  closeSpy.mockRestore();
  showModalSpy.mockRestore();
});

it('does not close and reopen the AlertDialog when a parent re-renders', () => {
  const closeSpy = vi.spyOn(HTMLDialogElement.prototype, 'close');
  const showModalSpy = vi.spyOn(HTMLDialogElement.prototype, 'showModal');

  function Demo() {
    const [tick, setTick] = useState(0);
    return (
      <div>
        <button type="button" onClick={() => setTick((value) => value + 1)}>
          Bump {tick}
        </button>
        <AlertDialog open>
          <AlertDialogContent>
            <AlertDialogTitle>Restore</AlertDialogTitle>
            <input aria-label="Confirm note" />
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
  }

  render(<Demo />);
  const input = screen.getByLabelText('Confirm note');
  input.focus();
  expect(showModalSpy).toHaveBeenCalledTimes(1);
  closeSpy.mockClear();
  showModalSpy.mockClear();

  fireEvent.click(screen.getByRole('button', { name: /Bump/ }));
  expect(closeSpy).not.toHaveBeenCalled();
  expect(showModalSpy).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);

  closeSpy.mockRestore();
  showModalSpy.mockRestore();
});

it('invokes onOpenChange exactly once per Escape on the default Sheet (closeOnceRef guard)', () => {
  const onOpenChange = vi.fn();
  function Demo() {
    const [open, setOpen] = useState(true);
    return (
      <Sheet
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          setOpen(next);
        }}
      >
        <SheetContent aria-label="Properties">
          <SheetTitle>Properties</SheetTitle>
        </SheetContent>
      </Sheet>
    );
  }
  render(<Demo />);
  dismissDialogWithEscape(screen.getByRole('dialog', { name: 'Properties' }));
  expect(onOpenChange).toHaveBeenCalledTimes(1);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('invokes onOpenChange exactly once per Escape on the default AlertDialog (closeOnceRef guard)', () => {
  const onOpenChange = vi.fn();
  function Demo() {
    const [open, setOpen] = useState(true);
    return (
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          setOpen(next);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Restore draft</AlertDialogTitle>
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  render(<Demo />);
  dismissDialogWithEscape(screen.getByRole('alertdialog'));
  expect(onOpenChange).toHaveBeenCalledTimes(1);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('allows a second Escape after a controlled host vetoes close', async () => {
  const onOpenChange = vi.fn();
  function Demo() {
    const [open, setOpen] = useState(true);
    return (
      <Sheet
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          if (next) setOpen(next);
        }}
      >
        <SheetContent aria-label="Properties">
          <SheetTitle>Properties</SheetTitle>
        </SheetContent>
      </Sheet>
    );
  }
  render(<Demo />);
  const dialog = screen.getByRole('dialog', { name: 'Properties' });
  dismissDialogWithEscape(dialog);
  await Promise.resolve();
  dismissDialogWithEscape(dialog);
  expect(onOpenChange).toHaveBeenCalledTimes(2);
  expect(onOpenChange).toHaveBeenNthCalledWith(1, false);
  expect(onOpenChange).toHaveBeenNthCalledWith(2, false);
  expect(dialog).toHaveAttribute('open');
});

it('closes the default Select on Escape and outside click', () => {
  render(
    <div>
      <button type="button">Outside</button>
      <DefaultSelect value="a" onValueChange={() => {}}>
        <DefaultSelectTrigger aria-label="Choice">
          <DefaultSelectValue />
        </DefaultSelectTrigger>
        <DefaultSelectContent>
          <DefaultSelectItem value="a">Alpha</DefaultSelectItem>
        </DefaultSelectContent>
      </DefaultSelect>
    </div>,
  );
  fireEvent.click(screen.getByRole('combobox', { name: 'Choice' }));
  expect(screen.getByRole('listbox')).toBeInTheDocument();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.click(screen.getByRole('combobox', { name: 'Choice' }));
  fireEvent.mouseDown(screen.getByRole('button', { name: 'Outside' }));
  expect(screen.queryByRole('listbox')).toBeNull();
});