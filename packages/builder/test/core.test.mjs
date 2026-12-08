import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as core from '../dist/core.js';

test('built ./core exports builder logic entrypoints', () => {
  assert.equal(typeof core.reduceBuilderCommand, 'function');
  assert.equal(typeof core.mergeBuilderRegistry, 'function');
  assert.equal(typeof core.newNode, 'function');
  assert.equal(typeof core.readActiveBuilderDraft, 'function');
});