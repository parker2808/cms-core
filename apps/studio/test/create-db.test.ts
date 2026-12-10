import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assertDatabaseUrl, createDb } from '../src/server/db/index.ts';

test('createDb rejects missing URL without echoing input', () => {
  assert.throws(() => createDb({ url: '' }), /database URL is required/i);
  assert.throws(
    () => createDb({ url: '   ' }),
    /database URL is required/i,
  );
});

test('createDb rejects invalid URL without echoing secrets', () => {
  try {
    createDb({ url: 'not-a-url' });
    assert.fail('expected throw');
  } catch (error) {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /not-a-url/);
  }
});

test('createDb returns a client with stub adapter and does not connect on creation', () => {
  let adapterCalls = 0;
  const client = createDb(
    { url: 'mysql://root@127.0.0.1:4000/studio_ci' },
    {
      createAdapter: (url) => {
        adapterCalls += 1;
        assertDatabaseUrl(url);
        return { provider: 'mysql', adapterName: 'stub' } as never;
      },
    },
  );
  assert.equal(adapterCalls, 1);
  assert.equal(typeof client.$disconnect, 'function');
});

test('assertDatabaseUrl requires mysql protocol and database name', () => {
  assert.throws(() => assertDatabaseUrl('http://127.0.0.1/db'), /mysql protocol/i);
  assert.throws(() => assertDatabaseUrl('mysql://127.0.0.1/'), /database name/i);
  assert.equal(assertDatabaseUrl('mysql://root@127.0.0.1:4000/studio_ci'), 'mysql://root@127.0.0.1:4000/studio_ci');
});