import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateTreeForPublish } from '@parker2808/cms-core/tree';

import { hostBlocks, validHostTree } from '../src/lib/blocks.ts';

const component = (id, componentType, props) => ({
  id, type: 'component', componentType, responsive: { base: props },
});
const page = content => ({ schemaVersion: 1, root: {
  id: 'page', type: 'page', responsive: { base: {} }, sections: [{
    id: 'section', type: 'section', responsive: { base: {} }, content,
  }],
} });

test('B3 accepts B2 page-header/prose and hero props, but rejects starter types', () => {
  const header = component('header', 'page-header', {
    eyebrow: { en: 'Page' }, title: { en: 'Example', vi: 'Ví dụ' },
  });
  const prose = component('body', 'prose', { body: { en: 'Body', vi: 'Nội dung' } });
  const hero = component('hero', 'hero', {
    primaryCta: { label: { en: 'Projects', vi: 'Dự án' }, href: '/projects' },
    showDiagram: true, showAvailability: false,
  });
  assert.equal(validHostTree(page([header, prose])), true);
  assert.equal(validateTreeForPublish(page([header, prose]), hostBlocks).ok, true);
  assert.equal(validHostTree(page([hero])), true);
  assert.equal(validHostTree(page([component('old', 'heading', { text: 'Old', level: 1 })])), false);
  assert.equal(validHostTree(page([component('old', 'paragraph', { text: 'Old' })])), false);
});
