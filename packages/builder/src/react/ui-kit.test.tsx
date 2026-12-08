import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  cleanup();
});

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
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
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