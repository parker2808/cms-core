/**
 * @vitest-environment node
 */
import { type BuilderState, reduceBuilderCommand } from '@parker2808/cms-builder/core';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';

import { testHostCatalog, testHostRegistry } from '../test/host-fixtures';
import { BuilderShell } from './BuilderShell';

const state: BuilderState = {
  document: {
    schemaVersion: 1,
    root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [] },
  },
  selectedId: 'page',
};

it('renders BuilderShell in a node environment without window', () => {
  const registry = testHostRegistry();
  const markup = renderToString(
    <BuilderShell
      pageKey="home"
      state={state}
      catalog={testHostCatalog}
      hostRegistry={registry}
      onDispatch={(command) => reduceBuilderCommand(state, command, registry)}
    />,
  );
  expect(markup).toContain('cms-builder-shell');
  expect(markup).toContain('data-theme="light"');
});