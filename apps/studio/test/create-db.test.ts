import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assertDatabaseUrl, createDb } from '../src/server/db/index.ts';
import {
  type RemoteStudioDbConfig,
  resolveStudioDbTarget,
  type StudioDbTarget,
} from '../src/server/db/studio-db-target.ts';

// Fake values built from parts: no literal credentials or user:password@ URLs in this file.
const FAKE_HOST = ['tidb', 'remote', 'example', 'test'].join('.');
const FAKE_USER = ['studio', 'fake', 'user'].join('-');
const FAKE_SECRET = ['fake', 'p@ss', 'word'].join('');
const FAKE_DATABASE = 'studio_ci';

function remoteUrl(query: string): string {
  const url = new URL(`mysql://${FAKE_HOST}/${FAKE_DATABASE}`);
  url.username = FAKE_USER;
  url.password = FAKE_SECRET;
  url.search = query;
  return url.toString();
}

function stubAdapter(): never {
  return { provider: 'mysql', adapterName: 'stub' } as never;
}

function recordTarget(url: string): { target: StudioDbTarget | undefined; calls: number } {
  const seen: { target: StudioDbTarget | undefined; calls: number } = { target: undefined, calls: 0 };
  createDb(
    { url },
    {
      createAdapter: (target) => {
        seen.calls += 1;
        seen.target = target;
        return stubAdapter();
      },
    },
  );
  return seen;
}

function thrownFrom(fn: () => unknown): { code: unknown; message: string } {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof Error);
    return { code: (error as Error & { code?: unknown }).code, message: error.message };
  }
  assert.fail('expected throw');
}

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
    { url: 'mysql://root@localhost:4000/studio_ci' },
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
  assert.throws(() => assertDatabaseUrl('http://localhost/db'), /mysql protocol/i);
  assert.throws(() => assertDatabaseUrl('mysql2://root@localhost:4000/studio_ci'), /mysql protocol/i);
  assert.throws(() => assertDatabaseUrl('mysql://localhost/'), /database name/i);
  assert.equal(assertDatabaseUrl('mysql://root@localhost:4000/studio_ci'), 'mysql://root@localhost:4000/studio_ci');
});

test('a DATABASE_URL that is not exactly its trimmed value is rejected, never trimmed', () => {
  const nbsp = String.fromCharCode(0xa0);
  const lineSeparator = String.fromCharCode(0x2028);
  const eAcute = String.fromCharCode(0xe9);
  const remote = remoteUrl('?sslaccept=strict');
  const loopback = 'mysql://root@localhost:4000/studio_ci';
  const inexact = [
    `${remote}${nbsp}`,
    `${remote}${lineSeparator}`,
    `${remote}\t`,
    `${remote}\n`,
    `${remote} `,
    ` ${remote}`,
    `${nbsp}${remote}`,
    `${lineSeparator}${remote}`,
    `\t${remote}`,
    `\n${remote}`,
    `${loopback}${nbsp}`,
    `${loopback}\n`,
    ` ${loopback}`,
    `mysql://${FAKE_HOST}/studio\tci?sslaccept=strict`,
    `${remote}&x=${eAcute}`,
  ];
  for (const [index, url] of inexact.entries()) {
    const label = `case ${index}`;
    const thrown = thrownFrom(() => resolveStudioDbTarget(url));
    assert.equal(thrown.code, 'STUDIO_DB_URL_NOT_EXACT', label);
    for (const secret of [FAKE_HOST, FAKE_USER, FAKE_SECRET]) {
      assert.equal(thrown.message.includes(secret), false, label);
    }
    assert.throws(() => assertDatabaseUrl(url), /printable ASCII/, label);
    let adapterCalls = 0;
    const createThrown = thrownFrom(() =>
      createDb(
        { url },
        {
          createAdapter: () => {
            adapterCalls += 1;
            return stubAdapter();
          },
        },
      ),
    );
    assert.equal(createThrown.code, 'STUDIO_DB_URL_NOT_EXACT', label);
    assert.equal(adapterCalls, 0, label);
  }
});

test('loopback URLs pass through unchanged, with or without TLS parameters', () => {
  for (const url of [
    'mysql://root@localhost:4000/studio_ci',
    'mysql://root@127.0.0.1:4000/studio_ci',
    'mysql://root@[::1]:4000/studio_ci',
    'mysql://root@localhost:4000/studio_ci?ssl=true',
  ]) {
    assert.equal(recordTarget(url).target, url);
    assert.equal(resolveStudioDbTarget(url), url);
  }
});

test('loopback URL with a host or socketPath parameter is rejected', () => {
  for (const query of [`?host=${FAKE_HOST}`, '?socketPath=/tmp/studio.sock']) {
    const thrown = thrownFrom(() =>
      createDb({ url: `mysql://root@localhost:4000/studio_ci${query}` }, { createAdapter: stubAdapter }),
    );
    assert.equal(thrown.code, 'STUDIO_DB_LOOPBACK_PARAM_REJECTED');
  }
});

test('remote host without sslaccept=strict throws before any adapter is built', () => {
  for (const query of ['', '?sslaccept=none', '?sslaccept=', '?sslaccept=strictX', '?sslaccept=strict&sslaccept=strict', '?ssl=true']) {
    let adapterCalls = 0;
    const thrown = thrownFrom(() =>
      createDb(
        { url: remoteUrl(query) },
        {
          createAdapter: () => {
            adapterCalls += 1;
            return stubAdapter();
          },
        },
      ),
    );
    assert.equal(thrown.code, 'STUDIO_DB_TLS_REQUIRED', `query ${query}`);
    assert.equal(adapterCalls, 0, `query ${query}`);
  }
});

test('remote host with sslaccept=strict gets verified TLS, no redirects and the URL parts', () => {
  const seen = recordTarget(remoteUrl('?sslaccept=strict'));
  assert.equal(seen.calls, 1);
  const target = seen.target as RemoteStudioDbConfig;
  assert.equal(typeof target, 'object');
  assert.equal(target.host, FAKE_HOST);
  assert.equal(target.port, 3306);
  assert.equal(target.user, FAKE_USER);
  assert.equal(target.password, FAKE_SECRET);
  assert.equal(target.database, FAKE_DATABASE);
  assert.equal(target.permitRedirect, false);
  assert.equal(target.ssl.rejectUnauthorized, true);
  assert.equal(target.ssl.servername, FAKE_HOST);
  assert.ok(Array.isArray(target.ssl.ca) && target.ssl.ca.length > 0, 'expects a CA list');
});

test('remote target keeps an explicit port and drops other URL parameters', () => {
  const url = `mysql://${FAKE_HOST}:4100/${FAKE_DATABASE}?sslaccept=strict&host=evil.example.test&socketPath=/tmp/x&ssl=false`;
  const target = resolveStudioDbTarget(url) as RemoteStudioDbConfig;
  assert.equal(target.host, FAKE_HOST);
  assert.equal(target.port, 4100);
  assert.equal(target.ssl.rejectUnauthorized, true);
  assert.equal(Object.hasOwn(target, 'socketPath'), false);
  assert.equal(target.ssl.servername, FAKE_HOST);
});

test('createDb with a remote target builds the default adapter without connecting', () => {
  assert.doesNotThrow(() => createDb({ url: remoteUrl('?sslaccept=strict') }));
});

test('look-alike hosts are not loopback: they need sslaccept=strict', () => {
  for (const host of ['localhost.', 'localhost.evil.test', `${'x'}.localhost`]) {
    const url = `mysql://${host}/${FAKE_DATABASE}`;
    const thrown = thrownFrom(() => createDb({ url }, { createAdapter: stubAdapter }));
    assert.equal(thrown.code, 'STUDIO_DB_TLS_REQUIRED', host);
    const target = resolveStudioDbTarget(`${url}?sslaccept=strict`);
    assert.equal(typeof target, 'object', host);
  }
  const userinfoLookAlike = `mysql://${['x', 'localhost'].join('@')}@${FAKE_HOST}/${FAKE_DATABASE}`;
  assert.equal(thrownFrom(() => resolveStudioDbTarget(userinfoLookAlike)).code, 'STUDIO_DB_TLS_REQUIRED');
  const parsed = resolveStudioDbTarget(`${userinfoLookAlike}?sslaccept=strict`) as RemoteStudioDbConfig;
  assert.equal(parsed.host, FAKE_HOST);
});

test('remote IP literals are rejected even with sslaccept=strict', () => {
  for (const host of ['127.0.0.2', '203.0.113.7', '[2001:db8::1]', '[::2]']) {
    const url = `mysql://${host}:4000/${FAKE_DATABASE}?sslaccept=strict`;
    assert.equal(thrownFrom(() => resolveStudioDbTarget(url)).code, 'STUDIO_DB_HOST_NOT_DNS', host);
  }
});

test('error messages omit the host, user and password', () => {
  const url = remoteUrl('');
  const messages = [
    thrownFrom(() => resolveStudioDbTarget(url)).message,
    thrownFrom(() => resolveStudioDbTarget(`mysql://${FAKE_HOST}:4000/${FAKE_DATABASE}?sslaccept=none`)).message,
    thrownFrom(() => resolveStudioDbTarget(`mysql://203.0.113.7/${FAKE_DATABASE}?sslaccept=strict`)).message,
  ];
  for (const message of messages) {
    for (const secret of [FAKE_HOST, FAKE_USER, FAKE_SECRET, url]) {
      assert.equal(message.includes(secret), false);
    }
  }
});
