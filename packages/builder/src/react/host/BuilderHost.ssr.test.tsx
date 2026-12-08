import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import { createHostTestDraft, createHostTestPorts, emptyTree } from '../test/host-test-ports';
import { BuilderHost } from './BuilderHost';

it('renders BuilderHost on the server without accessing window', () => {
  const draft = createHostTestDraft();
  vi.mocked(draft.load).mockResolvedValue({ mode: 'tree', revision: '1', tree: emptyTree });
  const html = renderToString(
    <BuilderHost pageKey="ideas" userId={1} ports={createHostTestPorts({ draft })} />,
  );
  expect(html).toContain('Loading draft');
});