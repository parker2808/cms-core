import type { TreeNode } from '@parker2808/cms-core/tree';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react';

import {
  children,
  findNode,
  insertNode,
  outline,
  validDestinations,
  type Destination,
} from '../../core/canvas/model';
import type { BuilderCommand } from '../../core/canvas/commands';
import type { PaletteKind } from '../../core/palette/catalog';
import { newNode, paletteKinds } from '../../core/palette/catalog';
import { navigateOutline, visibleOutline } from '../../core/layers/keyboard';
import {
  useBuilderBlockMeta,
  useBuilderI18n,
  useBuilderMeta,
  useBuilderPermissions,
  useBuilderState,
} from '../context/builder-context';
import { nodeLabel, paletteLabel } from './labels';
import { useBuilderShellHost } from './shell-host-context';
import { compactWorkspace, documentTheme, subscribeTheme, subscribeViewport, viewportDevice } from './viewport';

export function useShellState() {
  const { document, selectedId } = useBuilderState();
  const { locale, t } = useBuilderI18n();
  const blockMeta = useBuilderBlockMeta();
  const { canEdit } = useBuilderPermissions();
  const { pageKey } = useBuilderMeta();
  const { onDispatch, renderProperties, status, historyControls, versionControls, versionPending } =
    useBuilderShellHost();

  const theme = useSyncExternalStore(subscribeTheme, documentTheme, () => 'light');
  const [{ viewport, compact }, setViewportLayout] = useState(() => ({
    viewport: viewportDevice(),
    compact: compactWorkspace(),
  }));
  useEffect(() => {
    const onResize = () =>
      setViewportLayout({ viewport: viewportDevice(), compact: compactWorkspace() });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const [sheet, setSheet] = useState<'components' | 'layers' | 'properties' | null>(null);
  const [query, setQuery] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pickup, setPickup] = useState<{
    source: string;
    destinations: Destination[];
    index: number;
    targetId?: string;
  } | null>(null);
  const [focusId, setFocusIdState] = useState('page');
  const setFocusId = setFocusIdState;
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['page']));
  const [chosenDevice, setChosenDeviceState] = useState<'mobile' | 'tablet' | 'desktop' | null>(
    null,
  );
  const setChosenDevice = setChosenDeviceState;
  const [brand, setBrand] = useState<'neutral' | 'lilp'>('neutral');

  const device = chosenDevice ?? viewport;
  const registry = blockMeta.registry;
  const catalog = blockMeta.catalog;
  const kinds = paletteKinds(catalog);

  const visibleSheet =
    sheet === null
      ? null
      : sheet === 'properties' && !compact
        ? null
        : sheet === 'properties' && compact && renderProperties
          ? null
          : sheet;

  const propertiesKitOpen = sheet === 'properties' && compact && Boolean(renderProperties);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inspectorRef = useRef<HTMLElement | null>(null);
  const propertiesTriggerRef = useRef<HTMLButtonElement | null>(null);
  const previousCompactRef = useRef(true);
  const currentSheetRef = useRef(sheet);
  const inspectorFocusedRef = useRef(false);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  const deleteTriggerRef = useRef<HTMLElement | null>(null);
  const deleteTargetRef = useRef<string | null>(null);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    currentSheetRef.current = sheet;
  }, [sheet]);

  useEffect(() => {
    previousCompactRef.current = compactWorkspace();
    const onResize = () => {
      const nextCompact = compactWorkspace();
      if (previousCompactRef.current === nextCompact) return;
      previousCompactRef.current = nextCompact;
      if (!nextCompact && currentSheetRef.current === 'properties') {
        triggerRef.current = null;
        currentSheetRef.current = null;
        setSheet(null);
        requestAnimationFrame(() => inspectorRef.current?.focus());
      } else if (nextCompact && inspectorFocusedRef.current) {
        inspectorFocusedRef.current = false;
        requestAnimationFrame(() => propertiesTriggerRef.current?.focus());
      }
    };
    window.addEventListener('resize', onResize, true);
    return () => window.removeEventListener('resize', onResize, true);
  }, []);

  useEffect(() => {
    if (!visibleSheet) return;
    const first = sheetRef.current?.querySelector<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]',
    );
    first?.focus();
  }, [visibleSheet]);

  useLayoutEffect(() => {
    if (visibleSheet || propertiesKitOpen || !triggerRef.current) return;
    const trigger = triggerRef.current;
    triggerRef.current = null;
    trigger.focus();
  }, [propertiesKitOpen, visibleSheet]);

  const labelFor = useCallback(
    (node: TreeNode) => nodeLabel(node, t, blockMeta),
    [blockMeta, t],
  );

  const kindLabel = useCallback(
    (kind: PaletteKind) => paletteLabel(kind, t, blockMeta),
    [blockMeta, t],
  );

  const apply = useCallback(
    (command: BuilderCommand) => {
      const result = onDispatch(command);
      if (result.ok) {
        setFocusId(result.selectedId);
        const nextExpanded = new Set(expanded);
        for (const item of outline(result.document)) {
          if (item.id === result.selectedId && item.parentId) {
            let ancestor: string | undefined = item.parentId;
            while (ancestor) {
              nextExpanded.add(ancestor);
              ancestor = outline(result.document).find((entry) => entry.id === ancestor)?.parentId;
            }
          }
        }
        setExpanded(nextExpanded);
        const selected = findNode(result.document, result.selectedId);
        if (selected) {
          setAnnouncement(`${t('shell.selected')}: ${labelFor(selected)}`);
        }
      } else {
        setAnnouncement(
          result.reason === 'REQUIRED_COLUMN' ? t('shell.requiredColumn') : t('shell.invalid'),
        );
      }
      return result;
    },
    [expanded, labelFor, onDispatch, t],
  );

  const closeSheet = useCallback(() => setSheet(null), []);

  const closeConfirmation = useCallback((restoreTrigger = true) => {
    setConfirmDelete(false);
    if (restoreTrigger) requestAnimationFrame(() => deleteTriggerRef.current?.focus());
  }, []);

  const openDeleteConfirm = useCallback((id: string, trigger: HTMLElement) => {
    deleteTargetRef.current = id;
    deleteTriggerRef.current = trigger;
    setConfirmDelete(true);
  }, []);

  const openSheet = useCallback(
    (value: 'components' | 'layers' | 'properties', trigger: HTMLButtonElement) => {
      triggerRef.current = trigger;
      setSheet(value);
    },
    [],
  );

  const duplicate = useCallback(
    (id: string) => {
      if (!canEdit) return;
      const node = findNode(document, id);
      if (!node) return;
      const ids: string[] = [];
      const pending = [node];
      while (pending.length) {
        const current = pending.pop()!;
        ids.push(crypto.randomUUID());
        pending.push(...children(current));
      }
      apply({ type: 'duplicate', id, ids });
    },
    [apply, canEdit, document],
  );

  const locations = useCallback(
    (kind: PaletteKind): Destination[] => {
      const node = newNode(kind, () => crypto.randomUUID(), catalog, locale);
      const targets: Destination[] = [];
      for (const item of outline(document)) {
        const slot =
          item.node.type === 'page'
            ? 'sections'
            : item.node.type === 'section' || item.node.type === 'column'
              ? 'content'
              : item.node.type === 'grid'
                ? 'items'
                : 'columns';
        const index = children(item.node).length;
        if (insertNode(document, node, { parentId: item.id, slot, index }, registry).ok) {
          targets.push({ parentId: item.id, slot, index });
        }
      }
      return targets;
    },
    [catalog, document, locale, registry],
  );

  const add = useCallback(
    (kind: PaletteKind) => {
      if (!canEdit) return;
      const node = newNode(kind, () => crypto.randomUUID(), catalog, locale);
      const available = locations(kind);
      const selected = findNode(document, selectedId);
      const descendants = new Set<string>();
      if (selected) {
        const stack = [...children(selected)];
        while (stack.length) {
          const child = stack.pop()!;
          descendants.add(child.id);
          stack.push(...children(child));
        }
      }
      const target =
        available.find((item) => item.parentId === selectedId) ??
        available.find((item) => descendants.has(item.parentId)) ??
        available[0];
      if (!target) {
        setAnnouncement(t('shell.invalid'));
        return;
      }
      if (apply({ type: 'insert', node, destination: target }).ok) setSheet(null);
    },
    [apply, canEdit, catalog, document, locale, locations, selectedId, t],
  );

  const visibleItems = useCallback(
    () => visibleOutline(document, expanded),
    [document, expanded],
  );

  const destinationName = useCallback(
    (destination: Destination) => {
      const path = outline(document);
      const names: string[] = [];
      let item = path.find((entry) => entry.id === destination.parentId);
      while (item) {
        const parent = item.parentId && findNode(document, item.parentId);
        const siblings =
          parent && children(parent).filter((sibling) => sibling.type === item!.node.type);
        const ordinal =
          siblings && siblings.length > 1
            ? ` ${siblings.findIndex((sibling) => sibling.id === item!.id) + 1}`
            : '';
        names.unshift(`${labelFor(item.node)}${ordinal}`);
        item = path.find((entry) => entry.id === item!.parentId);
      }
      return `${names.join(' / ')} · ${t('shell.position')} ${destination.index + 1}`;
    },
    [document, labelFor, t],
  );

  const dropOn = useCallback(
    (source: string, targetId: string) => {
      if (!canEdit) return false;
      const target = findNode(document, targetId);
      if (!target || source === targetId) {
        setAnnouncement(t('shell.invalid'));
        return false;
      }
      const paletteKind = source.startsWith('palette:') ? source.slice(8) : null;
      if (paletteKind && !kinds.includes(paletteKind as PaletteKind)) {
        setAnnouncement(t('shell.invalid'));
        return false;
      }
      const node = paletteKind
        ? newNode(paletteKind as PaletteKind, () => crypto.randomUUID(), catalog, locale)
        : null;
      const commandFor = (destination: Destination): BuilderCommand =>
        node ? { type: 'insert', node, destination } : { type: 'move', id: source, destination };
      const valid = (destination: Destination) =>
        node
          ? insertNode(document, node, destination, registry).ok
          : validDestinations(document, source, registry).some(
              (item) =>
                item.parentId === destination.parentId &&
                item.slot === destination.slot &&
                item.index === destination.index,
            );
      const slot =
        target.type === 'page'
          ? 'sections'
          : target.type === 'section' || target.type === 'column'
            ? 'content'
            : target.type === 'grid'
              ? 'items'
              : 'columns';
      const inside = { parentId: targetId, slot, index: children(target).length } as Destination;
      if (valid(inside)) {
        return apply(commandFor(inside)).ok;
      }
      const parentId = outline(document).find((item) => item.id === targetId)?.parentId;
      const parent = parentId && findNode(document, parentId);
      if (!parent) {
        setAnnouncement(t('shell.invalid'));
        return false;
      }
      const siblingSlot =
        parent.type === 'page'
          ? 'sections'
          : parent.type === 'section' || parent.type === 'column'
            ? 'content'
            : parent.type === 'grid'
              ? 'items'
              : 'columns';
      const sibling = {
        parentId,
        slot: siblingSlot,
        index: children(parent).findIndex((item) => item.id === targetId),
      } as Destination;
      if (valid(sibling)) return apply(commandFor(sibling)).ok;
      setAnnouncement(t('shell.invalid'));
      return false;
    },
    [apply, canEdit, catalog, document, kinds, locale, registry, t],
  );

  const focusTree = useCallback((id: string) => {
    setFocusId(id);
    requestAnimationFrame(() =>
      treeRef.current?.querySelector<HTMLElement>(`[data-tree-id="${id}"]`)?.focus(),
    );
  }, []);

  const keyTree = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, id: string) => {
      if (!canEdit) return;
      const items = visibleItems();
      const index = items.findIndex((item) => item.id === id);
      const current = items[index];
      if (!current) return;
      if (pickup) {
        if (event.key === 'Escape') {
          event.preventDefault();
          const source = pickup.source;
          setPickup(null);
          focusTree(source);
          setAnnouncement(t('shell.cancel'));
          return;
        }
        if (event.key === 'Home') {
          event.preventDefault();
          setPickup({ ...pickup, targetId: 'page' });
          focusTree('page');
          setAnnouncement(`${t('shell.target')}: ${labelFor(document.root)}`);
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const next =
            (pickup.index + (event.key === 'ArrowDown' ? 1 : -1) + pickup.destinations.length) %
            pickup.destinations.length;
          setPickup({ ...pickup, index: next, targetId: undefined });
          focusTree(pickup.source);
          setAnnouncement(`${t('shell.target')}: ${destinationName(pickup.destinations[next]!)}`);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          const source = pickup.source;
          const placed = pickup.targetId
            ? dropOn(source, pickup.targetId)
            : apply({
                type: 'move',
                id: source,
                destination: pickup.destinations[pickup.index]!,
              }).ok;
          setPickup(null);
          focusTree(source);
          if (placed) setAnnouncement(t('shell.placed'));
          return;
        }
        return;
      }
      if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        apply({ type: 'reorder', id, direction: event.key === 'ArrowUp' ? -1 : 1 });
        focusTree(id);
      } else if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Home' ||
        event.key === 'End'
      ) {
        event.preventDefault();
        focusTree(navigateOutline(document, expanded, id, event.key).focusId);
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const next = navigateOutline(
          document,
          expanded,
          id,
          event.key,
          globalThis.document.documentElement.dir === 'rtl',
        );
        setExpanded(next.expanded);
        focusTree(next.focusId);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        apply({ type: 'select', id });
        setAnnouncement(`${t('shell.selected')}: ${labelFor(current.node)}`);
      } else if (event.key === ' ' && id !== 'page') {
        event.preventDefault();
        const destinations = validDestinations(document, id, registry);
        if (destinations.length) {
          setPickup({ source: id, destinations, index: 0 });
          setAnnouncement(`${t('shell.picked')} ${t('shell.target')}: ${destinationName(destinations[0]!)}`);
        }
      } else if (event.key === 'Delete' && id !== 'page') {
        event.preventDefault();
        apply({ type: 'select', id });
        openDeleteConfirm(id, event.target as HTMLElement);
      }
    },
    [
      apply,
      canEdit,
      destinationName,
      document,
      dropOn,
      expanded,
      focusTree,
      labelFor,
      pickup,
      registry,
      t,
      openDeleteConfirm,
      visibleItems,
    ],
  );

  const path = outline(document);
  const selectedPath: string[] = [];
  let currentId: string | undefined = selectedId;
  while (currentId) {
    const item = path.find((entry) => entry.id === currentId);
    if (!item) break;
    selectedPath.unshift(labelFor(item.node));
    currentId = item.parentId;
  }

  return {
    t,
    locale,
    theme,
    brand,
    setBrand,
    device,
    setChosenDevice,
    viewport,
    compact,
    pageKey,
    document,
    selectedId,
    canEdit,
    sheet,
    setSheet,
    visibleSheet,
    propertiesKitOpen,
    query,
    setQuery,
    announcement,
    confirmDelete,
    closeSheet,
    closeConfirmation,
    openDeleteConfirm,
    openSheet,
    pickup,
    focusId,
    setFocusId,
    expanded,
    apply,
    duplicate,
    locations,
    add,
    visibleItems,
    destinationName,
    dropOn,
    focusTree,
    keyTree,
    labelFor,
    kindLabel,
    kinds,
    selectedPath,
    renderProperties,
    status,
    historyControls,
    versionControls,
    versionPending,
    onDispatch,
    triggerRef,
    inspectorRef,
    propertiesTriggerRef,
    sheetRef,
    confirmRef,
    deleteTriggerRef,
    deleteTargetRef,
    treeRef,
    canvasRef,
    inspectorFocusedRef,
    setAnnouncement,
  };
}

export type ShellState = ReturnType<typeof useShellState>;