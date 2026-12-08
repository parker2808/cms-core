/**
 * @vitest-environment node
 */
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import { createHostTestDraft, createHostTestPorts, emptyTree } from '../test/host-test-ports';
import { BuilderHost } from './BuilderHost';

it('renders the loaded shell on the server without accessing window', () => {
  const draft = createHostTestDraft();
  const ports = createHostTestPorts({ draft });
  ports.bootstrapDraft = { mode: 'tree', revision: '1', tree: emptyTree };
  const html = renderToString(<BuilderHost pageKey="ideas" userId={1} ports={ports} />);
  expect(html).toContain('cms-builder-shell');
  expect(html).not.toContain('cms-builder-host-loading');
});

it('renders local study mode on the server without accessing window', () => {
  const draft = createHostTestDraft();
  const html = renderToString(
    <BuilderHost
      pageKey="study"
      userId={1}
      localStudy
      ports={createHostTestPorts({ draft })}
    />,
  );
  expect(html).toContain('cms-builder-shell');
  expect(html).toContain('Local study');
});