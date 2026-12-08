import type { BuilderState } from '@parker2808/cms-builder/core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, type Mock, vi } from 'vitest';

import { BuilderProvider } from '../context/builder-context';
import type {
  BuilderAlertDialogContentProps,
  BuilderSheetContentProps,
  ListVersionsFn,
} from '../ports';
import { BuilderShellHostProvider } from '../shell/shell-host-context';
import { createHostTestDraft, createHostTestPorts } from '../test/host-test-ports';
import { defaultUiKit } from '../ui/default-ui-kit';
import { BuilderVersionActions } from './BuilderVersionActions';

const emptyState: BuilderState = {
  selectedId: 'page',
  document: {
    schemaVersion: 1,
    root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [] },
  },
};

const { SheetContent: DefaultSheetContent, AlertDialogContent: DefaultAlertDialogContent } =
  defaultUiKit;

function CustomSheetContent(props: BuilderSheetContentProps) {
  return <DefaultSheetContent {...props} aria-label="custom-history-sheet" />;
}

function CustomAlertDialogContent(props: BuilderAlertDialogContentProps) {
  return <DefaultAlertDialogContent {...props} data-kit-slot="custom-alert-content" />;
}

function renderWithKit(
  listVersions: Mock<ListVersionsFn>,
  props?: Partial<Parameters<typeof BuilderVersionActions>[0]>,
) {
  const draft = createHostTestDraft();
  const inputPorts = createHostTestPorts({ draft, listVersions });
  inputPorts.ui = {
    ...defaultUiKit,
    SheetContent: CustomSheetContent,
    AlertDialogContent: CustomAlertDialogContent,
  };
  const ports = { ...inputPorts, transport: { read: vi.fn(), save: vi.fn() } };
  return render(
    <BuilderProvider
      state={emptyState}
      actions={{ onEdit: () => undefined }}
      meta={{ pageKey: 'ideas' }}
      ports={ports}
    >
      <BuilderShellHostProvider
        value={{
          onDispatch: () => ({ ok: true, document: emptyState.document, selectedId: 'page' }),
        }}
      >
        <BuilderVersionActions
          pageKey="ideas"
          canPublish
          canRestore
          pending={false}
          restoreError={null}
          onPublish={async () => true}
          onRestore={async () => true}
          {...props}
        />
      </BuilderShellHostProvider>
    </BuilderProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('drives custom Sheet and AlertDialog slots through open, confirm, and close', async () => {
  const listVersions = vi.fn(async () => [
    { version: 3, publishedAt: '2026-11-15T00:00:00Z' },
  ]);
  const onRestore = vi.fn(async () => true);
  renderWithKit(listVersions, { onRestore });
  fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
  expect(screen.getByRole('dialog', { name: 'custom-history-sheet' })).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: 'Restore draft 3' }));
  const dialog = screen.getByRole('alertdialog');
  expect(within(dialog).getByText('Restore this version to the draft?')).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restore draft' }));
  await waitFor(() => expect(onRestore).toHaveBeenCalledWith(3));
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('keeps a custom AlertDialog open when restore fails', async () => {
  const listVersions = vi.fn(async () => [
    { version: 1, publishedAt: '2026-11-15T00:00:00Z' },
  ]);
  renderWithKit(listVersions, {
    onRestore: async () => false,
    restoreError: 'Restore failed',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restore draft 1' }));
  const dialog = screen.getByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Restore draft' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Restore failed');
  expect(dialog).toBeVisible();
});

it('returns focus to the restore trigger when cancel uses kit Button', async () => {
  const listVersions = vi.fn(async () => [
    { version: 1, publishedAt: '2026-11-15T00:00:00Z' },
  ]);
  renderWithKit(listVersions, { onRestore: async () => false });
  fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
  const restore = await screen.findByRole('button', { name: 'Restore draft 1' });
  restore.focus();
  fireEvent.click(restore);
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(document.activeElement).toBe(restore));
});