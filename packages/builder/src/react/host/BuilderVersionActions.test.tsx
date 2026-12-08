import type { BuilderState } from '@parker2808/cms-builder/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, type Mock, vi } from 'vitest';

import { BuilderProvider } from '../context/builder-context';
import type { ListVersionsFn } from '../ports';
import { BuilderShellHostProvider } from '../shell/shell-host-context';
import { createHostTestDraft, createHostTestPorts } from '../test/host-test-ports';
import { BuilderVersionActions } from './BuilderVersionActions';

const emptyState: BuilderState = {
  selectedId: 'page',
  document: {
    schemaVersion: 1,
    root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [] },
  },
};

function renderVersionActions(
  listVersions: Mock<ListVersionsFn>,
  props?: Partial<Parameters<typeof BuilderVersionActions>[0]>,
) {
  const draft = createHostTestDraft();
  const inputPorts = createHostTestPorts({ draft, listVersions });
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

it('shows loading then empty version history states', async () => {
  let complete!: (rows: []) => void;
  const listVersions = vi.fn(
    () =>
      new Promise<[]>((resolve) => {
        complete = resolve;
      }),
  );
  renderVersionActions(listVersions);
  fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
  expect(screen.getByRole('status')).toHaveTextContent('Loading versions');
  complete([]);
  await waitFor(() => expect(screen.getByText('No published versions yet')).toBeVisible());
});

it('shows error and retries listVersions', async () => {
  const listVersions = vi
    .fn()
    .mockRejectedValueOnce(new Error('fail'))
    .mockResolvedValueOnce([{ version: 1, publishedAt: '2026-01-01T00:00:00Z' }]);
  renderVersionActions(listVersions);
  fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('Version 1');
  expect(listVersions).toHaveBeenCalledTimes(2);
});