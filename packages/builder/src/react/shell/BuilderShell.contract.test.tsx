import '../styles.css';

import { type BuilderState,reduceBuilderCommand } from '@parker2808/cms-builder/core';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it } from 'vitest';

import { createDefaultTranslate } from '../messages/default-messages';
import { testHostCatalog, testHostComponentLabelsVi, testHostRegistry } from '../test/host-fixtures';
import { defaultUiKit } from '../ui/default-ui-kit';
import {
  builderNodeLabels,
  BuilderShell,
  BuilderShellCanvas,
  BuilderShellPalette,
} from './BuilderShell';

const state: BuilderState = {
  document: {
    schemaVersion: 1,
    root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [] },
  },
  selectedId: 'page',
};

afterEach(() => cleanup());

it('uses a provider-supplied Vietnamese message function in the shell chrome', () => {
  render(
    <BuilderShell
      pageKey="home"
      state={state}
      locale="vi"
      catalog={testHostCatalog}
      hostRegistry={testHostRegistry()}
      componentLabels={testHostComponentLabelsVi}
      messageOverrides={{ 'shell.title': 'Trình dựng trang', 'shell.components': 'Thành phần' }}
      onDispatch={(command) => reduceBuilderCommand(state, command, testHostRegistry())}
    />,
  );
  expect(screen.getByRole('navigation', { name: 'Trình dựng trang' })).toBeInTheDocument();
  expect(screen.getByRole('complementary', { name: 'Thành phần' })).toBeInTheDocument();
});

it('lets a host replace a kit slot used by the properties sheet', () => {
  const CustomButton = (props: ComponentProps<'button'>) => (
    <button type="button" data-testid="custom-kit-button" {...props} />
  );
  const ui = { ...defaultUiKit, Button: CustomButton };
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  render(
    <BuilderShell
      pageKey="home"
      state={state}
      catalog={testHostCatalog}
      hostRegistry={testHostRegistry()}
      ui={ui}
      onDispatch={(command) => reduceBuilderCommand(state, command, testHostRegistry())}
      renderProperties={() => <span>props</span>}
    />,
  );
  fireEvent.resize(window);
  fireEvent.click(
    within(screen.getByRole('navigation', { name: 'Page builder' })).getByRole('button', {
      name: 'Properties',
    }),
  );
  expect(screen.getByTestId('custom-kit-button')).toBeInTheDocument();
});

it('drives host palette tiles from the block meta port', () => {
  render(
    <BuilderShell
      pageKey="home"
      state={state}
      catalog={testHostCatalog}
      hostRegistry={testHostRegistry()}
      componentLabels={{ hero: 'Custom hero tile' }}
      onDispatch={(command) => reduceBuilderCommand(state, command, testHostRegistry())}
    />,
  );
  expect(screen.getByRole('button', { name: /Custom hero tile/ })).toBeInTheDocument();
});

it('hides edit actions when canEdit is false', () => {
  render(
    <BuilderShell
      pageKey="home"
      state={{
        ...state,
        document: {
          ...state.document,
          root: {
            ...state.document.root,
            sections: [
              {
                id: 'section',
                type: 'section',
                responsive: { base: {} },
                content: [
                  {
                    id: 'hero',
                    type: 'component',
                    componentType: 'hero',
                    responsive: { base: {} },
                  },
                ],
              },
            ],
          },
        },
        selectedId: 'hero',
      }}
      catalog={testHostCatalog}
      hostRegistry={testHostRegistry()}
      permissions={{ canEdit: false, canPublish: true, canRestore: true }}
      onDispatch={(command) => reduceBuilderCommand(state, command, testHostRegistry())}
    />,
  );
  expect(screen.queryByRole('button', { name: /Duplicate/ })).toBeNull();
});

it('throws when a compound shell part renders outside BuilderShell.Root', () => {
  expect(() => render(<BuilderShellPalette />)).toThrow(
    /BuilderShell compound parts must render inside BuilderShell\.Root/,
  );
});

it('composes a custom subset of shell parts under BuilderShell', () => {
  render(
    <BuilderShell
      pageKey="home"
      state={state}
      catalog={testHostCatalog}
      hostRegistry={testHostRegistry()}
      onDispatch={(command) => reduceBuilderCommand(state, command, testHostRegistry())}
    >
      <div className="custom-shell">
        <BuilderShellPalette />
        <BuilderShellCanvas />
      </div>
    </BuilderShell>,
  );
  expect(screen.getByRole('textbox', { name: 'Search components' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Section' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Select Page' })).toBeInTheDocument();
  expect(screen.queryByRole('tree', { name: 'Layers' })).toBeNull();
});

it('exposes builderNodeLabels through the i18n port', () => {
  const t = createDefaultTranslate();
  expect(builderNodeLabels(t).section).toBe('Section');
});