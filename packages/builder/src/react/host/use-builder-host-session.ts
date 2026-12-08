'use client';

import {
  type AutosaveState,
  type BuilderDraftSnapshot,
  createTreeHistory,
  DraftAutosave,
  type DraftTransport,
  endTreeTyping,
  redoTreeHistory,
  type TreeDocument,
  type TreeHistory,
  type TreeOperation,
  undoTreeHistory,
} from '@parker2808/cms-core/tree';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { clearRecovery, readRecovery, recoveryKey, writeRecovery } from '../../core/autosave/recovery';
import {
  activateBuilderDraft,
  publishBuilderDraft,
  readActiveBuilderDraft,
  restoreBuilderVersion,
  saveBuilderDraft,
} from '../../core/autosave/transport';
import type { BuilderCommand } from '../../core/canvas/commands';
import type { CompositionResult } from '../../core/canvas/model';
import { commitComposition, commitProperty } from '../../core/history/adapter';
import type { PropertyDraft } from '../context/builder-context';
import type { BuilderHostInputPorts, BuilderTranslate } from '../ports';
import { canonicalTree, editableTarget, readOnline, subscribeOnline } from './host-utils';

const empty: TreeDocument = {
  schemaVersion: 1,
  root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [] },
};

function initialHistory(localStudy: boolean, bootstrap?: BuilderDraftSnapshot) {
  if (localStudy) return createTreeHistory(empty, 'page');
  if (bootstrap?.tree) return createTreeHistory(bootstrap.tree, 'page');
  return createTreeHistory(empty, 'page');
}

function initialMode(
  localStudy: boolean,
  bootstrap: BuilderDraftSnapshot | undefined,
): 'local' | 'loading' | 'active' {
  if (localStudy) return 'local';
  if (bootstrap?.tree) return 'active';
  return 'loading';
}

function useLatestRef<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export function useBuilderHostSession({
  pageKey,
  userId,
  inputPorts,
  localStudy,
  t,
}: {
  pageKey: string;
  userId: number;
  inputPorts: BuilderHostInputPorts;
  localStudy: boolean;
  t: BuilderTranslate;
}) {
  const portsRef = useLatestRef(inputPorts);
  const pageKeyRef = useLatestRef(pageKey);
  const registryRef = useLatestRef(inputPorts.blockMeta.registry);
  const registry = registryRef.current;
  const recoveryStorageRef = useLatestRef(inputPorts.recoveryStorage);
  const key = recoveryKey(userId, pageKey);
  const bootstrapDraft = inputPorts.bootstrapDraft;
  const bootstrapSnapshot =
    bootstrapDraft?.mode === 'tree' && bootstrapDraft.tree
      ? { tree: bootstrapDraft.tree, revision: bootstrapDraft.revision }
      : undefined;

  const history = useRef<TreeHistory | null>(null);
  if (history.current === null) {
    history.current = initialHistory(localStudy, bootstrapSnapshot);
  }
  const [propertyDrafts] = useState(() => new Map<string, PropertyDraft>());
  const [state, setState] = useState({
    document: history.current.document,
    selectedId: history.current.selectedId ?? 'page',
  });
  const [historySize, setHistorySize] = useState({
    past: history.current.past.length,
    future: history.current.future.length,
  });
  const [mode, setMode] = useState<'local' | 'loading' | 'legacy' | 'active' | 'unavailable'>(() =>
    initialMode(localStudy, bootstrapSnapshot),
  );
  const [status, setStatus] = useState<AutosaveState['status']>('saved');
  const online = useSyncExternalStore(subscribeOnline, readOnline, () => true);
  const [recovery, setRecovery] = useState<TreeDocument | undefined>();
  const recoveryBaseline = useRef<TreeDocument>(empty);
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [remoteAvailable, setRemoteAvailable] = useState(false);
  const autosave = useRef<DraftAutosave | null>(null);
  const [versionPending, setVersionPending] = useState(false);
  const [versionBlocked, setVersionBlocked] = useState(false);
  const [versionMessage, setVersionMessage] = useState<string | null>(null);
  const versionInFlight = useRef(false);

  const transport = useRef<DraftTransport>({
    save: ({ tree, expectedRevision }) =>
      saveBuilderDraft(
        pageKeyRef.current,
        tree,
        expectedRevision,
        portsRef.current.draft.save,
        registryRef.current,
      ),
    read: () =>
      readActiveBuilderDraft(pageKeyRef.current, portsRef.current.draft.load, registryRef.current),
  }).current;

  const createAutosave = useCallback((draft: BuilderDraftSnapshot) => {
    return new DraftAutosave(
      draft,
      transport,
      {
        schedule: (callback, delay) => setTimeout(callback, delay),
        cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
      registryRef.current,
    );
  }, []);

  const present = useCallback((next: TreeHistory) => {
    history.current = next;
    setState({ document: next.document, selectedId: next.selectedId ?? 'page' });
    setHistorySize({ past: next.past.length, future: next.future.length });
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (localStudy) return;
    const { draft, recoveryStorage: storage, bootstrapDraft: bootstrap } = portsRef.current;
    if (bootstrap?.mode === 'tree' && bootstrap.tree) {
      recoveryBaseline.current = history.current.document;
      autosave.current = createAutosave({ tree: bootstrap.tree, revision: bootstrap.revision });
      const stored = readRecovery(key, registry, storage);
      if (stored && JSON.stringify(stored) !== JSON.stringify(bootstrap.tree)) setRecovery(stored);
      return () => {
        cancelled = true;
        autosave.current?.dispose();
        autosave.current = null;
      };
    }
    void draft
      .load(pageKey)
      .then((response) => {
        if (cancelled) return;
        if (response.mode === 'tree' && response.tree) {
          present(createTreeHistory(response.tree, 'page'));
          autosave.current = createAutosave({ tree: response.tree, revision: response.revision });
          setMode('active');
        } else setMode('legacy');
        recoveryBaseline.current = history.current.document;
        const stored = readRecovery(key, registry, storage);
        if (stored && JSON.stringify(stored) !== JSON.stringify(response.tree)) setRecovery(stored);
      })
      .catch(() => {
        if (cancelled) return;
        recoveryBaseline.current = history.current.document;
        setRecovery(readRecovery(key, registry, portsRef.current.recoveryStorage));
        setMode('unavailable');
      });
    return () => {
      cancelled = true;
      autosave.current?.dispose();
      autosave.current = null;
    };
  }, [createAutosave, key, localStudy, pageKey, present]);

  useEffect(() => {
    if (mode !== 'active') return;
    const interval = window.setInterval(() => {
      const snapshot = autosave.current?.state;
      if (!snapshot) return;
      setStatus(snapshot.status);
      if (
        !recovery &&
        snapshot.status === 'saved' &&
        JSON.stringify(snapshot.local) === JSON.stringify(history.current.document)
      ) {
        clearRecovery(key, recoveryStorageRef.current);
        setRecoveryFailed(false);
      }
    }, 250);
    return () => window.clearInterval(interval);
  }, [key, mode, recovery]);

  const changed = useCallback(
    (next: TreeHistory) => {
      present(next);
      setVersionMessage(null);
      if (!localStudy && portsRef.current.permissions.canEdit) {
        const storage = recoveryStorageRef.current;
        setRecoveryFailed(recovery ? true : !writeRecovery(key, next.document, registry, storage));
        autosave.current?.edit(next.document);
        setStatus(autosave.current?.state.status ?? 'dirty');
      }
    },
    [key, localStudy, present, recovery, registry],
  );

  useEffect(() => {
    if (!recoveryFailed || status === 'saved') return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [recoveryFailed, status]);

  const onDispatch = useCallback(
    (command: BuilderCommand): CompositionResult => {
      if (!portsRef.current.permissions.canEdit && command.type !== 'select') {
        return { ok: false, document: history.current.document, reason: 'INVALID_TREE' };
      }
      if ((versionInFlight.current || versionBlocked) && command.type !== 'select')
        return { ok: false, document: history.current.document, reason: 'INVALID_TREE' };
      const update = commitComposition(history.current, command, registry);
      if (update.result.ok) {
        if (command.type === 'select') present(update.history);
        else if (update.history !== history.current) changed(update.history);
      }
      return update.result;
    },
    [changed, present, registry, versionBlocked],
  );

  const onEdit = useCallback(
    (operation: TreeOperation, typing?: boolean) => {
      if (!portsRef.current.permissions.canEdit) return 'INVALID_TREE';
      if (versionInFlight.current || versionBlocked) return 'INVALID_TREE';
      const update = commitProperty(history.current, operation, registry, typing);
      if (!update.error && update.history !== history.current) changed(update.history);
      return update.error;
    },
    [changed, registry, versionBlocked],
  );

  const onEndTyping = useCallback(() => {
    history.current = endTreeTyping(history.current);
  }, []);

  const travel = useCallback(
    (direction: 'undo' | 'redo') => {
      if (!portsRef.current.permissions.canEdit) return;
      if (versionInFlight.current || versionBlocked) return;
      const next =
        direction === 'undo' ? undoTreeHistory(history.current) : redoTreeHistory(history.current);
      if (next !== history.current) changed(next);
    },
    [changed, versionBlocked],
  );

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!portsRef.current.permissions.canEdit) return;
      if (!(event.metaKey || event.ctrlKey) || editableTarget(event.target)) return;
      const keyName = event.key.toLowerCase();
      if (keyName === 'z' || keyName === 'y') {
        event.preventDefault();
        travel(keyName === 'y' || event.shiftKey ? 'redo' : 'undo');
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [travel]);

  const activate = useCallback(async () => {
    if (!portsRef.current.permissions.canEdit) return;
    try {
      const { draft, recoveryStorage: storage } = portsRef.current;
      const remote = await draft.load(pageKey);
      if (remote.mode !== 'legacy') {
        setMode('unavailable');
        return;
      }
      const submitted = history.current.document;
      const activated = await activateBuilderDraft(
        pageKey,
        submitted,
        remote.revision,
        draft.activate,
        registry,
      );
      autosave.current = createAutosave(activated);
      if (JSON.stringify(history.current.document) !== JSON.stringify(activated.tree)) {
        autosave.current.edit(history.current.document);
        if (!recovery) setRecoveryFailed(!writeRecovery(key, history.current.document, registry, storage));
      } else if (!recovery) {
        clearRecovery(key, storage);
        setRecoveryFailed(false);
      }
      setStatus(autosave.current.state.status);
      setMode('active');
    } catch {
      setMode('unavailable');
    }
  }, [createAutosave, key, pageKey, recovery, registry]);

  const review = useCallback(async () => {
    setReviewOpen(true);
    const remote = await autosave.current?.review();
    setRemoteAvailable(Boolean(remote?.tree));
    setStatus(autosave.current?.state.status ?? 'review');
  }, []);

  const retry = useCallback(async () => {
    if (!portsRef.current.permissions.canEdit) return;
    const controller = autosave.current;
    if (!controller) return;
    const remote = await controller.review();
    setRemoteAvailable(Boolean(remote?.tree));
    if (remote && controller.resolveReviewed('acknowledge')) {
      controller.edit(history.current.document);
    }
    setStatus(controller.state.status);
    setReviewOpen(['conflict', 'review', 'legacy'].includes(controller.state.status));
  }, []);

  const exportLocal = useCallback(() => {
    const blob = new Blob([JSON.stringify(history.current.document, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `builder-${pageKey}-local.json`;
    link.click();
    URL.revokeObjectURL(url);
  }, [pageKey]);

  const reload = useCallback(() => {
    if (!portsRef.current.permissions.canEdit) return;
    const controller = autosave.current;
    if (
      !controller?.state.remote?.tree ||
      !controller.resolveReviewed('reload', { discardLocalEdits: true })
    )
      return;
    present(createTreeHistory(controller.state.local, 'page'));
    clearRecovery(key, recoveryStorageRef.current);
    setStatus('saved');
    setReviewOpen(false);
    setRemoteAvailable(false);
  }, [key, present]);

  const { permissions } = inputPorts;

  const canPublishVersion =
    permissions.canPublish &&
    mode === 'active' &&
    online &&
    status === 'saved' &&
    !recovery &&
    !recoveryFailed &&
    !versionPending &&
    !versionBlocked;

  const canRestoreVersion =
    permissions.canRestore &&
    mode === 'active' &&
    online &&
    status === 'saved' &&
    !recovery &&
    !recoveryFailed &&
    !versionPending &&
    !versionBlocked;

  const verifiedRevision = useCallback(async () => {
    const controller = autosave.current;
    if (!controller) throw new Error('No active draft');
    await controller.flush();
    const snapshot = controller.state;
    if (
      snapshot.status !== 'saved' ||
      canonicalTree(snapshot.local) !== canonicalTree(history.current.document) ||
      canonicalTree(snapshot.acknowledged.tree) !== canonicalTree(snapshot.local)
    )
      throw new Error('Unsaved draft');
    const remote = await portsRef.current.draft.load(pageKey);
    if (
      remote.mode !== 'tree' ||
      !remote.tree ||
      remote.revision !== snapshot.acknowledged.revision ||
      canonicalTree(remote.tree) !== canonicalTree(snapshot.local)
    )
      throw new Error('Server draft changed');
    return snapshot.acknowledged.revision;
  }, [pageKey]);

  const changeVersion = useCallback(
    async (action: 'publish' | 'restore', version?: number): Promise<boolean> => {
      const allowed =
        action === 'publish'
          ? canPublishVersion && permissions.canPublish
          : canRestoreVersion && permissions.canRestore;
      if (!allowed || versionInFlight.current) return false;
      versionInFlight.current = true;
      setVersionPending(true);
      setVersionMessage(null);
      let published = false;
      try {
        const revision = await verifiedRevision();
        const { draft } = portsRef.current;
        if (action === 'publish') {
          await publishBuilderDraft(pageKey, revision, draft.publish);
          published = true;
          const remote = await draft.load(pageKey);
          if (
            remote.mode !== 'tree' ||
            !remote.tree ||
            !/^(0|[1-9]\d*)$/.test(remote.revision) ||
            BigInt(remote.revision) <= BigInt(revision) ||
            canonicalTree(remote.tree) !== canonicalTree(history.current.document)
          )
            throw new Error('Published draft needs review');
          autosave.current?.dispose();
          autosave.current = createAutosave({ tree: remote.tree, revision: remote.revision });
          setStatus('saved');
          setVersionMessage(t('host.published'));
        } else if (version !== undefined) {
          const restored = await restoreBuilderVersion(
            pageKey,
            version,
            revision,
            draft.restore,
          );
          if (
            !/^(0|[1-9]\d*)$/.test(restored.revision) ||
            BigInt(restored.revision) <= BigInt(revision)
          )
            throw new Error('Restored draft needs review');
          if (restored.mode === 'tree' && restored.tree) {
            const next = createAutosave({ tree: restored.tree, revision: restored.revision });
            autosave.current?.dispose();
            autosave.current = next;
            present(createTreeHistory(restored.tree, 'page'));
            setStatus('saved');
          } else if (restored.mode === 'legacy' && restored.tree === null) {
            autosave.current?.dispose();
            autosave.current = null;
            present(createTreeHistory(empty, 'page'));
            setMode('legacy');
          } else throw new Error('Invalid restored draft');
          clearRecovery(key, recoveryStorageRef.current);
          setRecoveryFailed(false);
          setVersionMessage(t('host.restored'));
        }
        return true;
      } catch (error) {
        const errorStatus = (error as { status?: number }).status;
        if (published || errorStatus !== 400) setVersionBlocked(true);
        setVersionMessage(
          published
            ? t('host.publishedReview')
            : errorStatus === 400
              ? t('host.versionInvalid')
              : errorStatus === 409
                ? t('host.versionConflict')
                : t('host.versionFailed'),
        );
        return false;
      } finally {
        versionInFlight.current = false;
        setVersionPending(false);
      }
    },
    [
      canPublishVersion,
      canRestoreVersion,
      createAutosave,
      key,
      pageKey,
      permissions.canPublish,
      permissions.canRestore,
      present,
      t,
      verifiedRevision,
    ],
  );

  const shownStatus =
    mode === 'local'
      ? t('host.local')
      : mode === 'loading'
        ? t('host.loading')
        : mode === 'legacy'
          ? t('host.legacy')
          : mode === 'unavailable'
            ? t('host.noAccess')
            : !online && status !== 'saved'
              ? t('host.offline')
              : t(
                  status === 'invalid'
                    ? 'host.review'
                    : status === 'legacy'
                      ? 'host.legacyConflict'
                      : status === 'saved'
                        ? 'host.saved'
                        : status === 'saving'
                          ? 'host.saving'
                          : status === 'dirty'
                            ? 'host.dirty'
                            : status === 'conflict'
                              ? 'host.conflict'
                              : 'host.review',
                );

  const applyRecovery = useCallback(
    (tree: TreeDocument) => {
      if (!portsRef.current.permissions.canEdit) return;
      changed(createTreeHistory(tree, 'page'));
      setRecoveryFailed(!writeRecovery(key, tree, registry, recoveryStorageRef.current));
      setRecovery(undefined);
    },
    [changed, key, registry],
  );

  const dismissRecovery = useCallback(() => {
    setRecovery(undefined);
    const storage = recoveryStorageRef.current;
    if (JSON.stringify(history.current.document) === JSON.stringify(recoveryBaseline.current)) {
      clearRecovery(key, storage);
      setRecoveryFailed(false);
    } else setRecoveryFailed(!writeRecovery(key, history.current.document, registry, storage));
  }, [key, registry]);

  const closeReview = useCallback(() => {
    setReviewOpen(false);
  }, []);

  return {
    state,
    propertyDrafts,
    mode,
    shownStatus,
    closeReview,
    versionMessage,
    versionPending,
    versionBlocked,
    historySize,
    recovery,
    recoveryFailed,
    reviewOpen,
    remoteAvailable,
    status,
    transport,
    onDispatch,
    onEdit,
    onEndTyping,
    travel,
    activate,
    review,
    retry,
    exportLocal,
    reload,
    changeVersion,
    canPublishVersion,
    canRestoreVersion,
    applyRecovery,
    dismissRecovery,
  };
}