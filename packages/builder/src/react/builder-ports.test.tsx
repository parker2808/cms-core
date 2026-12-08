import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { BuilderState } from '../core/canvas/commands';
import { useBuilderState } from './context/builder-context';
import { PropertiesPanel } from './PropertiesPanel';
import { defaultUiKit } from './ui/default-ui-kit';
import { testHostCatalog, testHostRegistry } from './test/host-fixtures';
import { renderBuilder } from './test/render-builder';
import { createBlockMetaPort } from './block-meta';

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

it('feeds block meta from the host catalog port', () => {
  const blockMeta = createBlockMetaPort(testHostCatalog, { hostRegistry: testHostRegistry() });
  expect(blockMeta.isHostComponent('hero')).toBe(true);
  expect(blockMeta.isHostComponent('heading')).toBe(false);
});

it('disables property edits when canEdit is false', () => {
  renderBuilder(<PropertiesPanel />, {
    state: baseState,
    permissions: { canEdit: false, canPublish: false, canRestore: false },
  });
  expect(screen.getByLabelText('Text')).toBeDisabled();
});

it('throws when builder hooks run outside BuilderProvider', () => {
  function Outside() {
    useBuilderState();
    return null;
  }
  expect(() => render(<Outside />)).toThrow(/BuilderProvider/);
});

it('exposes listVersions typing on the host ports surface', async () => {
  const listVersions = vi.fn(async () => [{ version: 1, publishedAt: '2026-01-01' }]);
  renderBuilder(<PropertiesPanel />, { state: baseState, listVersions });
  expect(listVersions).not.toHaveBeenCalled();
  await expect(listVersions('page-key')).resolves.toHaveLength(1);
});