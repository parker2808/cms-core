import { act, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createDefaultTranslate } from '../messages/default-messages';
import type { BuilderPermissions } from '../ports';
import {
  createHostTestDraft,
  createHostTestPorts,
  emptyTree,
} from '../test/host-test-ports';
import { useBuilderHostSession } from './use-builder-host-session';

const editablePermissions: BuilderPermissions = {
  canEdit: true,
  canPublish: true,
  canRestore: true,
};

const readOnlyPermissions: BuilderPermissions = {
  canEdit: false,
  canPublish: false,
  canRestore: false,
};

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

function renderSession(permissions: BuilderPermissions) {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  const hook = renderHook(
    ({ perms }) =>
      useBuilderHostSession({
        pageKey: 'ideas',
        userId: 10,
        inputPorts: createHostTestPorts({ draft, permissions: perms }),
        localStudy: false,
        t: createDefaultTranslate(),
      }),
    { initialProps: { perms: permissions } },
  );
  return { ...hook, draft };
}

it('blocks activate when canEdit is false', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'legacy', revision: '8', tree: null });
  const { result } = renderHook(() =>
    useBuilderHostSession({
      pageKey: 'ideas',
      userId: 10,
      inputPorts: createHostTestPorts({ draft, permissions: readOnlyPermissions }),
      localStudy: false,
      t: createDefaultTranslate(),
    }),
  );
  await waitFor(() => expect(result.current.mode).toBe('legacy'));
  await act(async () => {
    await result.current.activate();
  });
  expect(draft.activate).not.toHaveBeenCalled();
});

it('blocks applyRecovery when canEdit is false', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockRejectedValue(new Error('offline'));
  const recovered = {
    ...emptyTree,
    root: {
      ...emptyTree.root,
      sections: [
        { id: 's1', type: 'section' as const, responsive: { base: {} }, content: [] },
      ],
    },
  };
  localStorage.setItem(
    'cms-builder-recovery:10:ideas',
    JSON.stringify({ at: Date.now(), tree: recovered }),
  );
  const { result } = renderHook(() =>
    useBuilderHostSession({
      pageKey: 'ideas',
      userId: 10,
      inputPorts: createHostTestPorts({ draft, permissions: readOnlyPermissions }),
      localStudy: false,
      t: createDefaultTranslate(),
    }),
  );
  await waitFor(() => expect(result.current.recovery).toBeDefined());
  const before = JSON.stringify(result.current.state.document);
  act(() => {
    result.current.applyRecovery(recovered);
  });
  expect(JSON.stringify(result.current.state.document)).toBe(before);
});

it('blocks travel and undo shortcuts after permissions drop to read-only', async () => {
  const { result, rerender, draft } = renderSession(editablePermissions);
  await waitFor(() => expect(result.current.mode).toBe('active'));
  act(() => {
    result.current.onDispatch({
      type: 'insert',
      node: {
        id: 'section',
        type: 'section',
        responsive: { base: {} },
        content: [],
      },
      destination: { parentId: 'page', slot: 'sections', index: 0 },
    });
  });
  expect(result.current.state.document.root.sections).toHaveLength(1);
  rerender({ perms: readOnlyPermissions });
  act(() => {
    result.current.travel('undo');
  });
  expect(result.current.state.document.root.sections).toHaveLength(1);
  const saveCalls = vi.mocked(draft.save).mock.calls.length;
  fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
  expect(result.current.state.document.root.sections).toHaveLength(1);
  expect(vi.mocked(draft.save).mock.calls.length).toBe(saveCalls);
});

it('blocks retry when canEdit is false during conflict', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  vi.mocked(draft.save).mockRejectedValue({ status: 409 });
  const { result, rerender } = renderHook(
    ({ perms }) =>
      useBuilderHostSession({
        pageKey: 'ideas',
        userId: 10,
        inputPorts: createHostTestPorts({ draft, permissions: perms }),
        localStudy: false,
        t: createDefaultTranslate(),
      }),
    { initialProps: { perms: editablePermissions } },
  );
  await waitFor(() => expect(result.current.mode).toBe('active'));
  act(() => {
    result.current.onDispatch({
      type: 'insert',
      node: {
        id: 'section',
        type: 'section',
        responsive: { base: {} },
        content: [],
      },
      destination: { parentId: 'page', slot: 'sections', index: 0 },
    });
  });
  await waitFor(() => expect(result.current.status).toBe('conflict'));
  rerender({ perms: readOnlyPermissions });
  const documentBefore = JSON.stringify(result.current.state.document);
  const statusBefore = result.current.status;
  await act(async () => {
    await result.current.retry();
  });
  expect(JSON.stringify(result.current.state.document)).toBe(documentBefore);
  expect(result.current.status).toBe(statusBefore);
});

it('blocks reload when canEdit is false during review', async () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '8', tree: emptyTree });
  vi.mocked(draft.save).mockRejectedValue({ status: 409 });
  const { result, rerender } = renderHook(
    ({ perms }) =>
      useBuilderHostSession({
        pageKey: 'ideas',
        userId: 10,
        inputPorts: createHostTestPorts({ draft, permissions: perms }),
        localStudy: false,
        t: createDefaultTranslate(),
      }),
    { initialProps: { perms: editablePermissions } },
  );
  await waitFor(() => expect(result.current.mode).toBe('active'));
  act(() => {
    result.current.onDispatch({
      type: 'insert',
      node: {
        id: 'section',
        type: 'section',
        responsive: { base: {} },
        content: [],
      },
      destination: { parentId: 'page', slot: 'sections', index: 0 },
    });
  });
  await waitFor(() => expect(result.current.status).toBe('conflict'));
  await act(async () => {
    await result.current.review();
  });
  expect(result.current.reviewOpen).toBe(true);
  rerender({ perms: readOnlyPermissions });
  const documentBefore = JSON.stringify(result.current.state.document);
  act(() => {
    result.current.reload();
  });
  expect(JSON.stringify(result.current.state.document)).toBe(documentBefore);
});

it('does not call draft.publish when canPublish is false despite a saved active draft', async () => {
  const { result, draft } = renderSession({
    canEdit: true,
    canPublish: false,
    canRestore: true,
  });
  await waitFor(() => expect(result.current.mode).toBe('active'));
  await waitFor(() => expect(result.current.status).toBe('saved'));
  await act(async () => {
    await result.current.changeVersion('publish');
  });
  expect(draft.publish).not.toHaveBeenCalled();
});

it('does not call draft.restore when canRestore is false despite a saved active draft', async () => {
  const { result, draft } = renderSession({
    canEdit: true,
    canPublish: true,
    canRestore: false,
  });
  await waitFor(() => expect(result.current.mode).toBe('active'));
  await waitFor(() => expect(result.current.status).toBe('saved'));
  await act(async () => {
    await result.current.changeVersion('restore', 3);
  });
  expect(draft.restore).not.toHaveBeenCalled();
});

it('blocks property edits and mutating composition when canEdit is false', async () => {
  const { result } = renderSession(readOnlyPermissions);
  await waitFor(() => expect(result.current.mode).toBe('active'));
  expect(
    result.current.onEdit(
      {
        kind: 'property',
        nodeId: 'page',
        breakpoint: 'base',
        key: 'className',
        value: 'x',
      },
      false,
    ),
  ).toBe('INVALID_TREE');
  const before = JSON.stringify(result.current.state.document);
  const dispatch = result.current.onDispatch({
    type: 'insert',
    node: {
      id: 'section',
      type: 'section',
      responsive: { base: {} },
      content: [],
    },
    destination: { parentId: 'page', slot: 'sections', index: 0 },
  });
  expect(dispatch.ok).toBe(false);
  expect(JSON.stringify(result.current.state.document)).toBe(before);
  const select = result.current.onDispatch({ type: 'select', id: 'page' });
  expect(select.ok).toBe(true);
});