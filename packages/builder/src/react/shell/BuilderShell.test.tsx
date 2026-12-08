import '../styles.css';

import { type BuilderState,reduceBuilderCommand } from '@parker2808/cms-builder/core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import {
  BLOCK_REGISTRY,
  shellMessageOverridesVi,
  testHostCatalog,
  testHostComponentLabelsVi,
  testHostRegistry,
} from '../test/host-fixtures';
import { BuilderShell } from './BuilderShell';

const state: BuilderState = {
  document: {
    schemaVersion: 1,
    root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [] },
  },
  selectedId: 'page',
};

const registry = testHostRegistry();

function dispatchFor(current: BuilderState) {
  return (command: Parameters<typeof reduceBuilderCommand>[1]) =>
    reduceBuilderCommand(current, command, registry);
}

afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.dispatchEvent(new Event('resize'));
});

it('finds every host tile by its Vietnamese display name', async () => {
  render(
    <BuilderShell
      pageKey="home"
      state={state}
      locale="vi"
      catalog={testHostCatalog}
      hostRegistry={registry}
      componentLabels={testHostComponentLabelsVi}
      messageOverrides={shellMessageOverridesVi}
      onDispatch={dispatchFor(state)}
    />,
  );
  const palette = screen.getByRole('complementary', { name: 'Thành phần' });
  for (const type of Object.keys(BLOCK_REGISTRY)) {
    const localized = testHostComponentLabelsVi[type];
    if (!localized) {
      throw new Error(`Missing VI label fixture for block type ${type}`);
    }
    fireEvent.change(within(palette).getByRole('textbox', { name: 'Tìm thành phần' }), {
      target: { value: localized },
    });
    const escaped = localized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await waitFor(() => {
      expect(
        within(palette).getByRole('button', { name: new RegExp(`^${escaped}`) }),
      ).toBeVisible();
    });
  }
});

it('uses localized host labels in the canvas, layers and selection announcement', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  const hostState: BuilderState = {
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
  };
  render(
    <BuilderShell
      pageKey="home"
      state={hostState}
      catalog={testHostCatalog}
      hostRegistry={registry}
      componentLabels={{ hero: 'Đầu trang' }}
      onDispatch={dispatchFor(hostState)}
      renderProperties={() => null}
    />,
  );
  fireEvent.resize(window);
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Đầu trang' })).toBeInTheDocument(),
  );
  expect(screen.getByRole('button', { name: 'Select Đầu trang' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Select Đầu trang' }));
  expect(screen.getByRole('status')).toHaveTextContent('Selected: Đầu trang');
});

it('mounts Properties once in desktop inspector or mobile/tablet sheet and restores focus', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  const renderProperties = vi.fn(() => <span data-testid="host-properties" />);
  render(
    <BuilderShell
      pageKey="home"
      state={state}
      catalog={testHostCatalog}
      hostRegistry={registry}
      onDispatch={dispatchFor(state)}
      renderProperties={renderProperties}
    />,
  );
  expect(screen.getAllByTestId('host-properties')).toHaveLength(1);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1100 });
  fireEvent.resize(window);
  await waitFor(() => expect(screen.queryByTestId('host-properties')).toBeNull());
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 768 });
  fireEvent.resize(window);
  await waitFor(() => expect(screen.queryByTestId('host-properties')).toBeNull());
  const tabletTrigger = within(screen.getByRole('navigation', { name: 'Page builder' })).getByRole(
    'button',
    { name: 'Properties' },
  );
  fireEvent.click(tabletTrigger);
  const tabletSheet = screen.getByRole('dialog', { name: 'Properties' });
  expect(within(tabletSheet).getByTestId('host-properties')).toBeInTheDocument();
  expect(screen.getAllByTestId('host-properties')).toHaveLength(1);
  fireEvent.keyDown(tabletSheet, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByTestId('host-properties')).toBeNull());
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1101 });
  fireEvent.resize(window);
  await waitFor(() => expect(screen.getAllByTestId('host-properties')).toHaveLength(1));
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  fireEvent.resize(window);
  await waitFor(() => expect(screen.queryByTestId('host-properties')).toBeNull());
  fireEvent.click(
    within(screen.getByRole('navigation', { name: 'Page builder' })).getByRole('button', {
      name: 'Properties',
    }),
  );
  await waitFor(() => expect(screen.getAllByTestId('host-properties')).toHaveLength(1));
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Properties' }), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByTestId('host-properties')).toBeNull());
});

it('traps focus across Properties textarea and select, then restores the sheet trigger', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  render(
    <BuilderShell
      pageKey="home"
      state={state}
      catalog={testHostCatalog}
      hostRegistry={registry}
      onDispatch={dispatchFor(state)}
      status="Draft saved"
      renderProperties={() => (
        <div>
          <textarea aria-label="Text" />
          <select aria-label="Heading level">
            <option>2</option>
          </select>
        </div>
      )}
    />,
  );
  const trigger = within(screen.getByRole('navigation', { name: 'Page builder' })).getByRole(
    'button',
    { name: 'Properties' },
  );
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Properties' });
  expect(within(dialog).getByRole('status')).toHaveTextContent('Draft saved');
  const close = within(dialog).getByRole('button', { name: 'Cancel' });
  const textarea = within(dialog).getByRole('textbox', { name: 'Text' });
  const select = within(dialog).getByRole('combobox', { name: 'Heading level' });
  expect(close).toHaveFocus();
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
  expect(select).toHaveFocus();
  textarea.focus();
  expect(fireEvent.keyDown(textarea, { key: 'Tab' })).toBe(true);
  select.focus();
  fireEvent.keyDown(select, { key: 'Tab' });
  expect(close).toHaveFocus();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await waitFor(() => expect(trigger).toHaveFocus());
});

it('keeps textarea focus when inline messageOverrides changes while the properties sheet is open', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  function Demo() {
    const [, setTick] = useState(0);
    return (
      <div>
        <button type="button" onClick={() => setTick((value) => value + 1)}>
          Bump parent
        </button>
        <BuilderShell
          pageKey="home"
          state={state}
          catalog={testHostCatalog}
          hostRegistry={registry}
          onDispatch={dispatchFor(state)}
          messageOverrides={{ 'properties.title': 'Properties' }}
          renderProperties={() => <textarea aria-label="Draft note" />}
        />
      </div>
    );
  }
  render(<Demo />);
  fireEvent.click(
    within(screen.getByRole('navigation', { name: 'Page builder' })).getByRole('button', {
      name: 'Properties',
    }),
  );
  const dialog = await screen.findByRole('dialog', { name: 'Properties' });
  const textarea = within(dialog).getByRole('textbox', { name: 'Draft note' });
  textarea.focus();
  expect(document.activeElement).toBe(textarea);
  fireEvent.click(screen.getByRole('button', { name: 'Bump parent' }));
  expect(document.activeElement).toBe(textarea);
});

it('navigates the layers tree read-only and blocks palette drag', async () => {
  const readOnlyState: BuilderState = {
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
                responsive: { base: {} },
              },
            ],
          },
        ],
      },
    },
    selectedId: 'page',
  };
  render(
    <BuilderShell
      pageKey="home"
      state={readOnlyState}
      catalog={testHostCatalog}
      hostRegistry={registry}
      permissions={{ canEdit: false, canPublish: false, canRestore: false }}
      onDispatch={dispatchFor(readOnlyState)}
    />,
  );
  const tree = screen.getByRole('tree', { name: 'Layers' });
  const pageItem = within(tree).getByRole('treeitem', { name: /Page/ });
  pageItem.focus();
  fireEvent.keyDown(pageItem, { key: 'ArrowDown' });
  const sectionItem = within(tree).getByRole('treeitem', { name: /Section/ });
  await waitFor(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(sectionItem).toHaveFocus();
  });
  fireEvent.keyDown(sectionItem, { key: 'Enter' });
  expect(screen.getByRole('status')).toHaveTextContent('Selected: Section');
  const sectionsBefore = readOnlyState.document.root.sections.length;
  fireEvent.keyDown(sectionItem, { key: 'Delete' });
  expect(readOnlyState.document.root.sections).toHaveLength(sectionsBefore);
  const headingTile = screen.getByRole('button', { name: /^Heading/ });
  expect(headingTile).toHaveAttribute('aria-disabled', 'true');
  expect(headingTile).toHaveAttribute('title', 'Editing is disabled');
  expect(headingTile.draggable).toBe(false);
});

it('dismisses an open tablet Properties sheet on desktop transition without losing focus', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 768 });
  const { container } = render(
    <BuilderShell
      pageKey="home"
      state={state}
      catalog={testHostCatalog}
      hostRegistry={registry}
      onDispatch={dispatchFor(state)}
      renderProperties={() => <input aria-label="Selected item ID" value="page" readOnly />}
    />,
  );
  const shell = within(container);
  const trigger = within(shell.getByRole('navigation', { name: 'Page builder' })).getByRole(
    'button',
    { name: 'Properties' },
  );
  fireEvent.click(trigger);
  expect(shell.getByRole('dialog', { name: 'Properties' })).toContainElement(
    shell.getByRole('textbox', { name: 'Selected item ID' }),
  );
  for (const width of [1100, 1440, 768, 1101, 768]) {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    fireEvent.resize(window);
    if (width > 1100) {
      await waitFor(() => expect(shell.queryByRole('dialog', { name: 'Properties' })).toBeNull());
      expect(shell.getAllByRole('textbox', { name: 'Selected item ID' })).toHaveLength(1);
      await waitFor(() =>
        expect(shell.getByRole('complementary', { name: 'Properties' })).toHaveFocus(),
      );
    } else {
      expect(shell.queryByRole('complementary', { name: 'Properties' })).toBeNull();
      if (width === 768) {
        await waitFor(() => expect(trigger).toHaveFocus());
        fireEvent.click(trigger);
        const sheet = shell.getByRole('dialog', { name: 'Properties' });
        expect(within(sheet).getAllByRole('textbox', { name: 'Selected item ID' })).toHaveLength(1);
        fireEvent.keyDown(sheet, { key: 'Escape' });
        await waitFor(() => expect(trigger).toHaveFocus());
        fireEvent.click(trigger);
      }
    }
  }
});