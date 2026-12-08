import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readActiveBuilderDraft } from '../dist/core.js';
import { testRegistry } from './fixtures.mjs';

test('preserves a concurrent legacy restore as a null tree for typed review', async () => {
  const load = async () => ({ mode: 'legacy', revision: '9', tree: null });
  const legacy = await readActiveBuilderDraft('ideas', load, testRegistry);
  assert.deepEqual(legacy, { revision: '9', tree: null });
});

test('rejects an invalid legacy response rather than treating it as an empty page', async () => {
  const load = async () => ({ mode: 'legacy', revision: 'invalid', tree: null });
  await assert.rejects(
    () => readActiveBuilderDraft('ideas', load, testRegistry),
    { message: 'Invalid builder draft response' },
  );
});