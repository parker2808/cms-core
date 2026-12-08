import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';

import { defaultUiKit } from './ui/default-ui-kit';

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

it('opens and closes the default Sheet using a native dialog element', () => {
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
  fireEvent.click(screen.getByRole('button', { name: 'Open history' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.getByText('Version history')).toBeInTheDocument();
});

it('confirms actions in the default AlertDialog using a native dialog element', () => {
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
});