import assert from 'node:assert/strict';
import { test } from 'node:test';

import { navigateOutline, visibleOutline } from '../dist/core.js';

const document = {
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
            responsive: { base: { text: 'Hi', level: 1 } },
          },
        ],
      },
      { id: 'second', type: 'section', responsive: { base: {} }, content: [] },
    ],
  },
};

test('navigates only expanded nodes, with Home/End and RTL horizontal directions', () => {
  const collapsed = new Set(['page']);
  assert.deepEqual(
    visibleOutline(document, collapsed).map((item) => item.id),
    ['page', 'section', 'second'],
  );
  assert.equal(navigateOutline(document, collapsed, 'section', 'End').focusId, 'second');
  assert.equal(navigateOutline(document, collapsed, 'section', 'Home').focusId, 'page');
  const opened = navigateOutline(document, collapsed, 'section', 'ArrowRight');
  assert.equal(opened.expanded.has('section'), true);
  assert.equal(navigateOutline(document, opened.expanded, 'section', 'ArrowRight').focusId, 'heading');
  assert.equal(navigateOutline(document, opened.expanded, 'heading', 'ArrowRight', true).focusId, 'section');
  assert.equal(
    navigateOutline(document, opened.expanded, 'section', 'ArrowLeft').expanded.has('section'),
    false,
  );
});