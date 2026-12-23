import type { BuilderDraftResponse } from '@parker2808/cms-builder/core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createDefaultTranslate } from '../messages/default-messages';
import {
  createHostTestDraft,
  createHostTestPorts,
  emptyTree,
  viHostMessages,
} from '../test/host-test-ports';
import { BuilderHost } from './BuilderHost';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

it('publishes only the acknowledged tree revision and refreshes it before further editing', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load)
    .mockResolvedValueOnce({ mode: 'tree', revision: '8', tree: emptyTree })
    .mockResolvedValueOnce({ mode: 'tree', revision: '8', tree: emptyTree })
    .mockResolvedValueOnce({ mode: 'tree', revision: '9', tree: emptyTree });
  vi.mocked(draft.publish).mockResolvedValue({});
  render(<BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />);
  await screen.findByText('Draft saved');
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
  await screen.findByText('Published · draft is ready for further edits');
  expect(draft.publish).toHaveBeenCalledWith('ideas', '8', undefined);
  expect(draft.load).toHaveBeenCalledTimes(3);
});

it('confirms restore against the saved revision and resets history only after server success', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const listVersions = vi.fn(async () => [
    { version: 2, publishedAt: '2026-11-15T00:00:00Z' },
  ]);
  let completeRestore: (value: {
    mode: 'tree';
    revision: string;
    tree: typeof emptyTree;
  }) => void = () => undefined;
  vi.mocked(draft.restore).mockImplementation(
    () =>
      new Promise((resolve) => {
        completeRestore = resolve;
      }),
  );
  render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({ draft, listVersions })}
    />,
  );
  await screen.findByText('Draft saved');
  fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restore draft 2' }));
  expect(screen.getByRole('alertdialog')).toBeVisible();
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restore draft' }),
  );
  await waitFor(() => expect(draft.restore).toHaveBeenCalledWith('ideas', 2, '8'));
  expect(screen.getByRole('alertdialog')).toBeVisible();
  completeRestore({ mode: 'tree', revision: '9', tree: emptyTree });
  await screen.findByText('Version restored to draft · publish separately to make it public');
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

it('blocks version mutations on a stale server draft without dropping local content', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load)
    .mockResolvedValueOnce({ mode: 'tree', revision: '8', tree: emptyTree })
    .mockResolvedValueOnce({ mode: 'tree', revision: '9', tree: emptyTree });
  render(<BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />);
  await screen.findByText('Draft saved');
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
  await screen.findByText('Version action uncertain · check the server draft before editing again');
  expect(draft.publish).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
});

it('does not allow editing after a successful publish with an unadvanced server revision', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  vi.mocked(draft.publish).mockResolvedValue({});
  render(<BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />);
  await screen.findByText('Draft saved');
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
  await screen.findByText('Published · draft reload is required before further edits');
  expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
});

it('keeps the confirmation open and hides raw API errors on a failed restore', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const listVersions = vi.fn(async () => [
    { version: 1, publishedAt: '2026-11-15T00:00:00Z' },
  ]);
  vi.mocked(draft.restore).mockRejectedValue({ status: 409, message: 'Raw server error' });
  render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({ draft, listVersions })}
    />,
  );
  await screen.findByText('Draft saved');
  fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restore draft 1' }));
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restore draft' }),
  );
  const dialog = screen.getByRole('alertdialog');
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'Server draft changed · reload before trying again',
  );
  expect(dialog).toBeVisible();
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus());
  expect(screen.queryByText('Raw server error')).toBeNull();
  expect(screen.getByText('Publish').closest('button')).toBeDisabled();
});

it('announces a localized restore failure inside the active VI confirmation', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const listVersions = vi.fn(async () => [
    { version: 1, publishedAt: '2026-11-15T00:00:00Z' },
  ]);
  vi.mocked(draft.restore).mockRejectedValue({ status: 409, message: 'Raw server error' });
  render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({ draft, listVersions, locale: 'vi' })}
    />,
  );
  await screen.findByText(viHostMessages['host.saved']);
  fireEvent.click(screen.getByRole('button', { name: 'Lịch sử phiên bản' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Khôi phục bản nháp 1' }));
  const dialog = screen.getByRole('alertdialog');
  const confirm = within(dialog).getByRole('button', { name: 'Khôi phục bản nháp' });
  fireEvent.click(confirm);
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    viHostMessages['host.versionConflict'],
  );
  await waitFor(() => {
    expect(within(dialog).getByRole('button', { name: 'Hủy' })).toHaveFocus();
  });
  expect(screen.queryByText('Raw server error')).toBeNull();
});

it('owns composition and undo/redo without saving local-only studies', async () => {
  const draft = createHostTestDraft();
  render(
    <BuilderHost
      pageKey="study"
      userId={10}
      localStudy
      ports={createHostTestPorts({ draft })}
    />,
  );
  const palette = screen.getByRole('complementary', { name: 'Components' });
  fireEvent.click(within(palette).getByRole('button', { name: 'Section' }));
  expect(document.querySelectorAll('[data-node-type="section"]')).toHaveLength(1);
  fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
  expect(document.querySelectorAll('[data-node-type="section"]')).toHaveLength(0);
  fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
  expect(document.querySelectorAll('[data-node-type="section"]')).toHaveLength(1);
  expect(draft.save).not.toHaveBeenCalled();
});

it('saves a validated edit against the acknowledged revision and keeps a conflict local', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  vi.mocked(draft.save).mockRejectedValue({ status: 409 });
  render(<BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />);
  await screen.findByText('Draft saved');
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Components' })).getByRole('button', {
      name: 'Section',
    }),
  );
  await waitFor(
    () =>
      expect(draft.save).toHaveBeenCalledWith(
        'ideas',
        expect.objectContaining({ root: expect.objectContaining({ sections: expect.any(Array) }) }),
        '8',
      ),
    { timeout: 2500 },
  );
  await screen.findByText('Conflict · your edits are kept locally');
  expect(document.querySelectorAll('[data-node-type="section"]')).toHaveLength(1);
  expect(localStorage.getItem('cms-builder-recovery:10:ideas')).toContain('sections');
});

it('keeps local edits when a concurrent restore removes the server tree', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load)
    .mockResolvedValueOnce({ mode: 'tree', revision: '8', tree: emptyTree })
    .mockResolvedValueOnce({ mode: 'legacy', revision: '9', tree: null });
  vi.mocked(draft.save).mockRejectedValue({ status: 409 });
  render(<BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />);
  await screen.findByText('Draft saved');
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Components' })).getByRole('button', {
      name: 'Section',
    }),
  );
  await screen.findByText('Conflict · your edits are kept locally');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findAllByText('Server draft was restored · your edits are kept locally');
  const review = screen.getByRole('region', { name: 'Review changes' });
  expect(
    within(review).getByRole('button', { name: 'Discard local edits and reload server draft' }),
  ).toBeDisabled();
  expect(document.querySelectorAll('[data-node-type="section"]')).toHaveLength(1);
  expect(localStorage.getItem('cms-builder-recovery:10:ideas')).toContain('sections');
});

it('restores a dirty edit after unmount before the debounce can save it', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const first = render(
    <BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />,
  );
  await screen.findByText('Draft saved');
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Components' })).getByRole('button', {
      name: 'Section',
    }),
  );
  expect(localStorage.getItem('cms-builder-recovery:10:ideas')).toContain('sections');
  first.unmount();
  render(<BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />);
  const recovery = await screen.findByRole('region', { name: 'Restore local edits' });
  expect(document.querySelectorAll('[data-node-type="section"]')).toHaveLength(0);
  fireEvent.click(within(recovery).getByRole('button', { name: 'Restore local edits' }));
  expect(document.querySelectorAll('[data-node-type="section"]')).toHaveLength(1);
  expect(localStorage.getItem('cms-builder-recovery:10:ideas')).toContain('sections');
});

it('reconciles edits made during activation before clearing recovery', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'legacy', revision: '8', tree: null });
  let finishActivation!: (draft: BuilderDraftResponse) => void;
  vi.mocked(draft.activate).mockReturnValue(
    new Promise<BuilderDraftResponse>((resolve) => {
      finishActivation = resolve;
    }),
  );
  let finishSave!: (draft: BuilderDraftResponse) => void;
  vi.mocked(draft.save).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSave = resolve;
      }),
  );
  render(<BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />);
  await screen.findByText('Local study · activate to save');
  const palette = screen.getByRole('complementary', { name: 'Components' });
  fireEvent.click(within(palette).getByRole('button', { name: 'Section' }));
  fireEvent.click(screen.getByRole('button', { name: 'Activate tree draft' }));
  await waitFor(() => expect(draft.activate).toHaveBeenCalledTimes(1));
  const submitted = vi.mocked(draft.activate).mock.calls[0]![1];
  fireEvent.click(within(palette).getByRole('button', { name: 'Heading' }));
  finishActivation({
    mode: 'tree',
    tree: submitted as typeof emptyTree,
    revision: '9',
  });
  await waitFor(() => expect(draft.save).toHaveBeenCalledWith('ideas', expect.anything(), '9'), {
    timeout: 2500,
  });
  const savedTree = vi.mocked(draft.save).mock.calls[0]![1];
  expect(JSON.stringify(savedTree)).toContain('heading');
  expect(JSON.stringify(submitted)).not.toContain('heading');
  expect(localStorage.getItem('cms-builder-recovery:10:ideas')).toContain('heading');
  finishSave({ mode: 'tree', tree: savedTree as typeof emptyTree, revision: '10' });
  await screen.findByText('Draft saved');
});

it('offers stored recovery after a failed remote read without overwriting it on edit', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockRejectedValue(new Error('Network unavailable'));
  const stored = JSON.stringify({ at: Date.now(), tree: emptyTree });
  localStorage.setItem('cms-builder-recovery:10:ideas', stored);
  render(<BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />);
  const recovery = await screen.findByRole('region', { name: 'Restore local edits' });
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Components' })).getByRole('button', {
      name: 'Section',
    }),
  );
  expect(localStorage.getItem('cms-builder-recovery:10:ideas')).toBe(stored);
  expect(recovery).toBeVisible();
  fireEvent.click(within(recovery).getByRole('button', { name: 'Dismiss recovery' }));
  expect(localStorage.getItem('cms-builder-recovery:10:ideas')).toContain('sections');
  expect(document.querySelectorAll('[data-node-type="section"]')).toHaveLength(1);
});

it('warns before reload and offers export if local recovery cannot be stored', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  try {
    render(<BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />);
    await screen.findByText('Draft saved');
    fireEvent.click(
      within(screen.getByRole('complementary', { name: 'Components' })).getByRole('button', {
        name: 'Section',
      }),
    );
    const warning = screen.getByRole('alert');
    expect(within(warning).getByText(/Local recovery is unavailable/)).toBeVisible();
    expect(within(warning).getByRole('button', { name: 'Export local draft' })).toBeVisible();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  } finally {
    storage.mockRestore();
  }
});

it('uses a host-supplied message function for builder host copy', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const ports = createHostTestPorts({ draft, locale: 'en' });
  ports.i18n = {
    locale: 'en',
    t: createDefaultTranslate({ 'host.saved': 'Saved stub' }),
  };
  render(<BuilderHost pageKey="ideas" userId={10} ports={ports} />);
  await screen.findByText('Saved stub');
});

it('hides publish and restore when capability flags are false', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const listVersions = vi.fn(async () => [
    { version: 1, publishedAt: '2026-11-15T00:00:00Z' },
  ]);
  render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({
        draft,
        listVersions,
        permissions: { canEdit: true, canPublish: false, canRestore: false },
      })}
    />,
  );
  await screen.findByText('Draft saved');
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
  await screen.findByText('Version 1');
  expect(screen.queryByRole('button', { name: 'Restore draft 1' })).toBeNull();
});

const treeWithSection = {
  ...emptyTree,
  root: {
    ...emptyTree.root,
    sections: [
      {
        id: 'section',
        type: 'section' as const,
        responsive: { base: {} },
        content: [],
      },
    ],
  },
};

it('does not show activate or call activate when legacy draft loads read-only', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'legacy', revision: '8', tree: null });
  render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({
        draft,
        permissions: { canEdit: false, canPublish: false, canRestore: false },
      })}
    />,
  );
  await screen.findByText('Local study · activate to save');
  expect(screen.queryByRole('button', { name: 'Activate tree draft' })).toBeNull();
  expect(draft.activate).not.toHaveBeenCalled();
  expect(draft.load).toHaveBeenCalledWith('ideas');
});

it('shows activate and calls activate when legacy draft loads with canEdit', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'legacy', revision: '8', tree: null });
  vi.mocked(draft.activate).mockResolvedValue({
    mode: 'tree',
    revision: '9',
    tree: emptyTree,
  });
  render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({ draft })}
    />,
  );
  await screen.findByText('Local study · activate to save');
  fireEvent.click(screen.getByRole('button', { name: 'Activate tree draft' }));
  await waitFor(() => expect(draft.activate).toHaveBeenCalledWith('ideas', expect.anything(), '8'));
});

it('does not offer recovery restore when canEdit is false', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const recovered = {
    ...emptyTree,
    root: {
      ...emptyTree.root,
      sections: [{ id: 's1', type: 'section', responsive: { base: {} }, content: [] }],
    },
  };
  localStorage.setItem(
    'cms-builder-recovery:10:ideas',
    JSON.stringify({ at: Date.now(), tree: recovered }),
  );
  render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({
        draft,
        permissions: { canEdit: false, canPublish: false, canRestore: false },
      })}
    />,
  );
  await screen.findByText('Draft saved');
  const recovery = await screen.findByRole('region', { name: 'Restore local edits' });
  expect(within(recovery).queryByRole('button', { name: 'Restore local edits' })).toBeNull();
  expect(document.querySelectorAll('[data-node-type="section"]')).toHaveLength(0);
});

it('hides the status-bar Retry control when canEdit is false during conflict', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  vi.mocked(draft.save).mockRejectedValue({ status: 409 });
  const { rerender } = render(
    <BuilderHost pageKey="ideas" userId={10} ports={createHostTestPorts({ draft })} />,
  );
  await screen.findByText('Draft saved');
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Components' })).getByRole('button', {
      name: 'Section',
    }),
  );
  await screen.findByText('Conflict · your edits are kept locally');
  const hostActions = document.querySelector('.cms-builder-host-actions');
  expect(hostActions).toBeInstanceOf(HTMLElement);
  const actions = hostActions as HTMLElement;
  expect(within(actions).getByRole('button', { name: 'Retry' })).toBeVisible();
  rerender(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({
        draft,
        permissions: { canEdit: false, canPublish: false, canRestore: false },
      })}
    />,
  );
  expect(within(actions).queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(within(actions).queryAllByRole('button', { name: 'Retry' })).toHaveLength(0);
});

it('hides retry and reload controls for read-only users while review is open', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  vi.mocked(draft.save).mockRejectedValue({ status: 409 });
  const readOnlyPorts = createHostTestPorts({ draft });
  const { rerender } = render(
    <BuilderHost pageKey="ideas" userId={10} ports={readOnlyPorts} />,
  );
  await screen.findByText('Draft saved');
  fireEvent.click(
    within(screen.getByRole('complementary', { name: 'Components' })).getByRole('button', {
      name: 'Section',
    }),
  );
  await screen.findByText('Conflict · your edits are kept locally');
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
  const review = await screen.findByRole('region', { name: 'Review changes' });
  expect(within(review).getByRole('button', { name: 'Retry' })).toBeVisible();
  rerender(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({
        draft,
        permissions: { canEdit: false, canPublish: false, canRestore: false },
      })}
    />,
  );
  expect(within(review).queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(
    within(review).queryByRole('button', { name: 'Discard local edits and reload server draft' }),
  ).toBeNull();
});

it('still allows navigation and selection when canEdit is false', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({
    mode: 'tree',
    revision: '8',
    tree: treeWithSection,
  });
  render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({
        draft,
        permissions: { canEdit: false, canPublish: true, canRestore: true },
      })}
    />,
  );
  await screen.findByText('Draft saved');
  const palette = screen.getByRole('complementary', { name: 'Components' });
  expect(within(palette).getByRole('button', { name: /Section/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Select Section' }));
  const layers = screen.getByRole('tree', { name: 'Layers' });
  const sectionNode = within(layers).getByRole('treeitem', { name: /Section/ });
  expect(sectionNode).toHaveAttribute('aria-selected', 'true');
  expect(layers).toBeVisible();
});

it('returns focus to the history trigger after a successful restore', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  vi.mocked(draft.restore).mockResolvedValue({ mode: 'tree', revision: '9', tree: emptyTree });
  const listVersions = vi.fn(async () => [
    { version: 2, publishedAt: '2026-11-15T00:00:00Z' },
  ]);
  render(
    <BuilderHost
      pageKey="ideas"
      userId={10}
      ports={createHostTestPorts({ draft, listVersions })}
    />,
  );
  await screen.findByText('Draft saved');
  const history = screen.getByRole('button', { name: 'Version history' });
  history.focus();
  fireEvent.click(history);
  const restoreRow = await screen.findByRole('button', { name: 'Restore draft 2' });
  restoreRow.focus();
  fireEvent.click(restoreRow);
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restore draft' }),
  );
  await screen.findByText('Version restored to draft · publish separately to make it public');
  await waitFor(() => expect(document.activeElement).toBe(history));
});