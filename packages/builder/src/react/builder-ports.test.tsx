import type { BuilderState } from '@parker2808/cms-builder/core';
import { mergeBuilderRegistry } from '@parker2808/cms-builder/core';
import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { createBlockMetaPort } from './block-meta';
import { useBuilderPermissions, useBuilderPorts, useBuilderState } from './context/builder-context';
import { PropertiesPanel } from './PropertiesPanel';
import { testHostCatalog, testHostRegistry } from './test/host-fixtures';
import { BLOCK_REGISTRY } from './test/host-fixtures';
import { hostState, renderBuilder } from './test/render-builder';
import { defaultUiKit } from './ui/default-ui-kit';

afterEach(() => {
  cleanup();
});

const baseState: BuilderState = {
  selectedId: 'heading',
  document: {
    schemaVersion: 1,
    root: {
      id: 'page',
      type: 'page',
      responsive: { base: {} },
      sections: [
        {
          id: 'section',
          type: 'section',
          responsive: { base: {} },
          content: [
            {
              id: 'heading',
              type: 'component',
              componentType: 'heading',
              responsive: { base: { text: 'Hello', level: 2 } },
            },
          ],
        },
      ],
    },
  },
};

it('uses a host-supplied message function (Vietnamese stub)', () => {
  renderBuilder(<PropertiesPanel />, {
    state: baseState,
    locale: 'vi',
    messageOverrides: { 'properties.title': 'Thuộc tính (stub)' },
  });
  expect(screen.getByLabelText('Thuộc tính (stub)')).toBeInTheDocument();
});

it('replaces a UI kit slot from the host', () => {
  function HostButton(props: ComponentProps<'button'> & { variant?: string }) {
    return <button type="button" {...props} data-testid="host-button" />;
  }
  renderBuilder(<PropertiesPanel />, {
    state: baseState,
    ui: { ...defaultUiKit, Button: HostButton },
  });
  expect(screen.getAllByTestId('host-button').length).toBeGreaterThan(0);
});

it('createBlockMetaPort exposes catalog, registry, and host labels', () => {
  const blockMeta = createBlockMetaPort(testHostCatalog, {
    hostRegistry: testHostRegistry(),
    componentLabels: { hero: 'Hero block' },
    hostFieldLabels: { 'admin.blocks.field.href': 'Href label' },
  });
  expect(blockMeta.isHostComponent('hero')).toBe(true);
  expect(blockMeta.isHostComponent('heading')).toBe(false);
  expect(blockMeta.componentLabel('hero')).toBe('Hero block');
  expect(blockMeta.hostFieldLabel('admin.blocks.field.href')).toBe('Href label');
  expect(blockMeta.registry.hero?.props).toBe(BLOCK_REGISTRY.hero.props);
  expect(blockMeta.registry.heading?.props).toBeDefined();
  expect(mergeBuilderRegistry(testHostRegistry()).hero?.props).toBe(blockMeta.registry.hero?.props);
});

it('disables property edits when canEdit is false', () => {
  renderBuilder(<PropertiesPanel />, {
    state: baseState,
    permissions: { canEdit: false, canPublish: false, canRestore: false },
  });
  expect(screen.getByLabelText('Text')).toBeDisabled();
  cleanup();
  const grid = hostState(
    'case-grid',
    BLOCK_REGISTRY['case-grid'].props.parse(BLOCK_REGISTRY['case-grid'].defaults),
  );
  renderBuilder(<PropertiesPanel />, {
    state: grid,
    permissions: { canEdit: false, canPublish: false, canRestore: false },
  });
  expect(screen.getByRole('combobox', { name: 'Source' })).toBeDisabled();
  cleanup();
  const browser = hostState(
    'projects-browser',
    BLOCK_REGISTRY['projects-browser'].props.parse(BLOCK_REGISTRY['projects-browser'].defaults),
  );
  renderBuilder(<PropertiesPanel />, {
    state: browser,
    permissions: { canEdit: false, canPublish: false, canRestore: false },
  });
  expect(screen.getByRole('switch', { name: 'Show featured' })).toBeDisabled();
});

it('throws when builder hooks run outside BuilderProvider', () => {
  function Outside() {
    useBuilderState();
    return null;
  }
  expect(() => render(<Outside />)).toThrow(/BuilderProvider/);
});

it('useBuilderPermissions reflects host canPublish and canRestore flags', () => {
  function Probe() {
    const { canPublish, canRestore } = useBuilderPermissions();
    return (
      <span data-testid="flags">
        {String(canPublish)}/{String(canRestore)}
      </span>
    );
  }
  renderBuilder(<Probe />, {
    state: baseState,
    permissions: { canEdit: true, canPublish: false, canRestore: false },
  });
  expect(screen.getByTestId('flags')).toHaveTextContent('false/false');
  cleanup();
});

it('passes host ports through BuilderProvider', () => {
  const listVersions = vi.fn(async () => []);
  const transport = { read: vi.fn(), save: vi.fn() };
  const recoveryStorage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
  function Probe() {
    const ports = useBuilderPorts();
    expect(ports.listVersions).toBe(listVersions);
    expect(ports.transport).toBe(transport);
    expect(ports.recoveryStorage).toBe(recoveryStorage);
    return null;
  }
  renderBuilder(<Probe />, {
    state: baseState,
    listVersions,
    transport,
    recoveryStorage,
  });
});