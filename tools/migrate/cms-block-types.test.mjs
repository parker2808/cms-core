import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseCmsBlockTypes } from './cms-block-types.mjs';

test('parseCmsBlockTypes trims whitespace and drops empty entries', () => {
  assert.deepEqual([...parseCmsBlockTypes(' prose , hero, , page-header ')], [
    'prose', 'hero', 'page-header',
  ]);
  assert.equal(parseCmsBlockTypes('').size, 0);
  assert.equal(parseCmsBlockTypes(undefined).size, 0);
});