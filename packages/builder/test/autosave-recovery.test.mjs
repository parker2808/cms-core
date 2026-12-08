import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clearRecovery, readRecovery, recoveryKey, writeRecovery } from '../dist/core.js';
import { createMemoryStorage, emptyDocument, testRegistry } from './fixtures.mjs';

const tree = emptyDocument;

test('keeps a valid unsaved tree only for its owner and page', () => {
  const storage = createMemoryStorage();
  const key = recoveryKey(3, 'example');
  assert.equal(writeRecovery(key, tree, testRegistry, storage), true);
  assert.deepEqual(readRecovery(key, testRegistry, storage), tree);
  assert.equal(readRecovery(recoveryKey(4, 'example'), testRegistry, storage), undefined);
  assert.equal(readRecovery(recoveryKey(3, 'other'), testRegistry, storage), undefined);
});

test('rejects old and invalid recovery data instead of silently loading it', () => {
  const storage = createMemoryStorage();
  const key = recoveryKey(3, 'example');
  storage.setItem(key, JSON.stringify({ at: Date.now() - 25 * 60 * 60 * 1000, tree }));
  assert.equal(readRecovery(key, testRegistry, storage), undefined);
  storage.setItem(key, JSON.stringify({ at: Date.now(), tree: { missing: true } }));
  assert.equal(readRecovery(key, testRegistry, storage), undefined);
});

test('does not crash an acknowledged save when storage rejects cleanup', () => {
  const storage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {
      throw new Error('Storage unavailable');
    },
  };
  assert.doesNotThrow(() => clearRecovery(recoveryKey(3, 'example'), storage));
});