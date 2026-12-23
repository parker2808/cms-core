import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createHostTestDraft, createHostTestPorts, emptyTree } from '../test/host-test-ports';
import { BuilderHost } from './BuilderHost';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

it('does not restart the recovery poll when recoveryStorage is a fresh inline object', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const storage = {
    getItem: (key: string) => localStorage.getItem(key),
    setItem: (key: string, value: string) => localStorage.setItem(key, value),
    removeItem: (key: string) => localStorage.removeItem(key),
  };
  const setIntervalSpy = vi.spyOn(window, 'setInterval');
  const view = render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({ draft, recoveryStorage: storage })}
    />,
  );
  const polls = () => setIntervalSpy.mock.calls.filter(([, ms]) => ms === 250).length;
  await screen.findByText('Draft saved');
  await waitFor(() => expect(polls()).toBe(1));
  const intervalsAfterMount = setIntervalSpy.mock.calls.length;
  view.rerender(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({ draft, recoveryStorage: { ...storage } })}
    />,
  );
  expect(polls()).toBe(1);
  expect(setIntervalSpy.mock.calls.length).toBe(intervalsAfterMount);
  setIntervalSpy.mockRestore();
});