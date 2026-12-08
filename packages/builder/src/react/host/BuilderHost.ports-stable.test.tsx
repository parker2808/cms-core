import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createHostTestDraft, createHostTestPorts, emptyTree } from '../test/host-test-ports';
import { BuilderHost } from './BuilderHost';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

it('does not refetch the draft when host passes fresh inline port objects', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const firstPorts = createHostTestPorts({ draft });
  const view = render(<BuilderHost pageKey="ideas" userId={10} ports={firstPorts} />);
  await screen.findByText('Draft saved');
  const loadsAfterMount = vi.mocked(draft.load).mock.calls.length;
  view.rerender(
    <BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />,
  );
  await waitFor(() => expect(draft.load).toHaveBeenCalledTimes(loadsAfterMount));
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Components' })).getByRole('button', {
      name: 'Section',
    }),
  );
  await waitFor(() => expect(draft.save).toHaveBeenCalled(), { timeout: 2500 });
});

it('keeps debounced save after rerender with inline ports', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  vi.mocked(draft.save).mockResolvedValue({ mode: 'tree', revision: '9', tree: emptyTree });
  const view = render(
    <BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />,
  );
  await screen.findByText('Draft saved');
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Components' })).getByRole('button', {
      name: 'Section',
    }),
  );
  const savesBeforeRerender = vi.mocked(draft.save).mock.calls.length;
  view.rerender(
    <BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />,
  );
  await waitFor(
    () => expect(vi.mocked(draft.save).mock.calls.length).toBeGreaterThan(savesBeforeRerender),
    { timeout: 2500 },
  );
  expect(draft.save).toHaveBeenCalledTimes(savesBeforeRerender + 1);
});