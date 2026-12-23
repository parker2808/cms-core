// S2h P2 owner TiDB CLI, throwaway mode. No database: the connection is a recorded fake.
// URLs are built from parts with obviously fake values, so no credential literal sits in source.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { URL } from 'node:url';

import {
  connectionConfigFromUrl,
  failExit,
  runCli,
  runThrowaway,
  watchConnection,
} from '../scripts/spike-tidb.mjs';

const HOST = 'sentinel-host.example.test';
const USER = 'sentinel-user';
const PASS = 'sentinel-pass-123';
const SECRET_TEXT = `${HOST} ${USER} ${PASS}`;
const MODULE_HREF = new URL('../scripts/spike-tidb.mjs', import.meta.url).href;
const ARGV = ['throwaway', '--confirm-database', 'spike_ok1'];

/** Builds a URL from parts. Values are fake; the source holds no credential-shaped URL literal. */
function makeUrl({
  protocol = 'mysql:',
  user = USER,
  pass = PASS,
  host = HOST,
  port = '4000',
  db = 'spike_ok1',
  search = '',
} = {}) {
  const u = new URL(`${protocol}//${host}`);
  u.username = user;
  if (pass !== null) u.password = pass;
  u.port = port;
  u.pathname = `/${db}`;
  u.search = search;
  return u.href;
}
const URL_OK = makeUrl();

/** A recorded fake connection. It is an EventEmitter so tests can emit idle errors on it. */
class FakeConn extends EventEmitter {
  constructor({ database = 'spike_ok1', tables = 0, views = 0, failOn = null } = {}) {
    super();
    this.sql = [];
    this.ended = 0;
    this.database = database;
    this.tables = tables;
    this.views = views;
    this.failOn = failOn;
  }

  async query(text) {
    this.sql.push(text);
    if (/SELECT DATABASE\(\)/.test(text)) {
      if (this.failOn) throw Object.assign(new Error(SECRET_TEXT), { code: this.failOn });
      return [{ db: this.database }];
    }
    if (/information_schema\.views/.test(text)) return [{ n: this.views }];
    if (/information_schema\.tables/.test(text)) return [{ n: this.tables }];
    throw new Error('unexpected statement');
  }

  async end() {
    this.ended += 1;
  }
}

const fakeConn = (options) => new FakeConn(options);

/** Runs the CLI with a recorded fake connection and a probe stub that must never run on a refusal. */
async function run({ argv = ARGV, env = { SPIKE_DATABASE_URL: URL_OK }, conn = fakeConn(), open } = {}) {
  const opened = [];
  let probeCalls = 0;
  const result = await runCli(argv, env, {
    openConnection: async (config) => {
      opened.push(config);
      if (open) await open(config);
      return conn;
    },
    runProbes: async () => {
      probeCalls += 1;
      return [{ id: 'T4', observed: 'pessimistic' }];
    },
  });
  return { result, opened, conn, probeCalls };
}

function assertRefused(attempt, code) {
  const { result, opened, conn, probeCalls } = attempt;
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.out, []);
  if (code === 'DATABASE_NOT_EMPTY') {
    assert.equal(result.err.length, 2);
    assert.equal(result.err[0], `FAILED: ${code}`);
    assert.match(result.err[1], /^HINT: spike_ tables or views may be left from an earlier run\./);
  } else {
    assert.deepEqual(result.err, [`FAILED: ${code}`]);
  }
  assert.equal(probeCalls, 0, 'no probe runs on a refusal');
  for (const statement of conn.sql) assert.match(statement, /^\s*SELECT\b/i, 'refusal wrote nothing');
  const text = JSON.stringify(result);
  for (const secret of [HOST, USER, PASS, 'mysql://']) assert.ok(!text.includes(secret), 'no URL part in output');
  return opened;
}

/** Runs a child node process that imports the module, installs the process handlers and runs `body`. */
function runChild(body) {
  const script = [
    "import { EventEmitter } from 'node:events';",
    `import { installProcessHandlers, watchConnection } from ${JSON.stringify(MODULE_HREF)};`,
    'installProcessHandlers();',
    body,
  ].join('\n');
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 20000,
  });
}

function assertChildCode(child, code) {
  assert.equal(child.status, 1);
  assert.equal(child.stderr, `FAILED: ${code}\n`);
  assert.equal(child.stdout, '');
  for (const secret of [HOST, USER, PASS, 'mysql://']) assert.ok(!child.stderr.includes(secret));
}

describe('spike-tidb throwaway guards (every refusal runs no write)', () => {
  it('refuses a missing URL and never reads DATABASE_URL', async () => {
    const r = await run({ env: { DATABASE_URL: URL_OK } });
    assert.equal(r.opened.length, 0);
    assertRefused(r, 'URL_MISSING');
  });

  it('refuses a confirmation that is missing or does not start with spike_', async () => {
    assertRefused(await run({ argv: ['throwaway'] }), 'CONFIRM_DATABASE_INVALID');
    assertRefused(
      await run({ argv: ['throwaway', '--confirm-database', 'prod_app'] }),
      'CONFIRM_DATABASE_INVALID',
    );
  });

  it('refuses query parameters before connecting', async () => {
    const r = await run({ env: { SPIKE_DATABASE_URL: makeUrl({ search: '?ssl-mode=DISABLED' }) } });
    assert.equal(r.opened.length, 0);
    assertRefused(r, 'URL_QUERY_REJECTED');
  });

  it('refuses a non-mysql protocol', async () => {
    assertRefused(await run({ env: { SPIKE_DATABASE_URL: makeUrl({ protocol: 'https:' }) } }), 'URL_PROTOCOL');
  });

  it('refuses a URL database that differs from the confirmation', async () => {
    const r = await run({ env: { SPIKE_DATABASE_URL: makeUrl({ db: 'spike_other' }) } });
    assert.equal(r.opened.length, 0);
    assertRefused(r, 'DATABASE_MISMATCH_URL');
  });

  it('refuses when the live database name differs from the confirmation', async () => {
    assertRefused(await run({ conn: fakeConn({ database: 'prod_app' }) }), 'DATABASE_MISMATCH_LIVE');
  });

  it('refuses when the live database query fails, with the driver message kept out of output', async () => {
    assertRefused(await run({ conn: fakeConn({ failOn: 'ER_ACCESS_DENIED_ERROR' }) }), 'GUARD:ER_ACCESS_DENIED_ERROR');
  });

  it('refuses a non-empty database (tables) and prints the leftover-tables hint', async () => {
    assertRefused(await run({ conn: fakeConn({ tables: 1 }) }), 'DATABASE_NOT_EMPTY');
  });

  it('refuses a database with a view and no counted table, with the same hint', async () => {
    assertRefused(await run({ conn: fakeConn({ views: 1 }) }), 'DATABASE_NOT_EMPTY');
  });

  it('fails closed on an unreadable count', async () => {
    assertRefused(await run({ conn: fakeConn({ tables: null }) }), 'COUNT_INVALID');
  });

  it('reports a connect failure as a code only', async () => {
    const r = await run({
      open: async () => {
        throw Object.assign(new Error(`connect to ${HOST} as ${USER} failed`), { code: 'ECONNREFUSED' });
      },
    });
    assertRefused(r, 'CONNECT:ECONNREFUSED');
  });

  it('refuses a mode other than throwaway', async () => {
    assertRefused(await run({ argv: ['readonly', '--confirm-database', 'spike_ok1'] }), 'MODE_UNSUPPORTED');
  });

  it('refuses an unknown flag with its parser code only', async () => {
    assertRefused(await run({ argv: ['throwaway', '--confirm-databse', 'spike_ok1'] }), 'ERR_PARSE_ARGS_UNKNOWN_OPTION');
  });
});

describe('spike-tidb connection options and success path', () => {
  it('sets explicit TLS options: verified for any host except exact loopback', () => {
    assert.deepEqual(connectionConfigFromUrl(URL_OK).ssl, { rejectUnauthorized: true });
    assert.deepEqual(
      connectionConfigFromUrl(makeUrl({ user: 'u', pass: null, host: 'localhost.example.test' })).ssl,
      { rejectUnauthorized: true },
    );
    assert.deepEqual(connectionConfigFromUrl(makeUrl({ user: 'u', pass: null, host: '127.0.0.2' })).ssl, {
      rejectUnauthorized: true,
    });
    assert.equal(connectionConfigFromUrl(makeUrl({ user: 'u', pass: null, host: '127.0.0.1' })).ssl, false);
    assert.equal(connectionConfigFromUrl(makeUrl({ user: 'u', pass: null, host: 'localhost' })).ssl, false);
  });

  it('strips IPv6 brackets before connecting, and keeps TLS off for [::1]', () => {
    const config = connectionConfigFromUrl(makeUrl({ user: 'u', pass: null, host: '[::1]' }));
    assert.equal(config.host, '::1');
    assert.equal(config.ssl, false);
  });

  it('connects to [::1] through the CLI with the bare address and no TLS', async () => {
    const r = await run({ env: { SPIKE_DATABASE_URL: makeUrl({ user: 'u', pass: null, host: '[::1]' }) } });
    assert.equal(r.result.exitCode, 0);
    assert.equal(r.opened[0].host, '::1');
    assert.equal(r.opened[0].ssl, false);
  });

  it('decodes user and password and defaults the port to 4000', () => {
    const config = connectionConfigFromUrl(makeUrl({ user: 'us%40er', pass: 'p%40ss', host: '127.0.0.1', port: '' }));
    assert.equal(config.user, 'us@er');
    assert.equal(config.password, 'p@ss');
    assert.equal(config.port, 4000);
    assert.equal(config.database, 'spike_ok1');
    assert.equal(config.multipleStatements, false);
  });

  it('runs the probes only after the guards pass, prints rows, and closes both connections', async () => {
    const conn = fakeConn();
    const opened = [];
    let probeArgs = null;
    const result = await runCli(ARGV, { SPIKE_DATABASE_URL: URL_OK }, {
      openConnection: async (config) => {
        opened.push(config);
        return conn;
      },
      runProbes: async (c, observer) => {
        probeArgs = [c, observer];
        return [{ id: 'T4', observed: 'pessimistic' }];
      },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(opened.length, 2);
    assert.deepEqual(opened[0].ssl, { rejectUnauthorized: true });
    assert.equal(probeArgs[0], conn);
    assert.equal(conn.ended, 2);
    assert.deepEqual(result.err, []);
    assert.match(result.out[1], /^T4\t"pessimistic"\t\d{4}-\d{2}-\d{2}$/);
    for (const statement of conn.sql) assert.match(statement, /^\s*SELECT\b/i);
  });

  it('prints a probe failure as its code only', async () => {
    const result = await runCli(ARGV, { SPIKE_DATABASE_URL: URL_OK }, {
      openConnection: async () => fakeConn(),
      runProbes: async () => {
        throw Object.assign(new Error(SECRET_TEXT), { code: 'DDL:ER_PARSER' });
      },
    });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.err, ['FAILED: DDL:ER_PARSER']);
    assert.ok(!JSON.stringify(result).includes(PASS));
  });

  it('prints usage for --help without reading the URL', async () => {
    const result = await runCli(['--help'], {});
    assert.equal(result.exitCode, 0);
    assert.match(result.out[0], /^Usage: node scripts\/spike-tidb\.mjs throwaway/);
    assert.ok(!result.out[0].includes(HOST));
  });
});

describe('spike-tidb idle errors and process exits print one code', () => {
  it('watchConnection hands an idle error to onFail', () => {
    const conn = new EventEmitter();
    const seen = [];
    watchConnection(conn, (err) => seen.push(err));
    const boom = Object.assign(new Error(SECRET_TEXT), { code: 'ECONNRESET' });
    conn.emit('error', boom);
    assert.deepEqual(seen, [boom]);
  });

  it('failExit prints one code and exits 1, never the message', () => {
    const out = [];
    let exitCode = null;
    failExit(Object.assign(new Error(SECRET_TEXT), { code: 'ECONNRESET' }), {
      write: (s) => out.push(s),
      exit: (c) => {
        exitCode = c;
      },
    });
    assert.deepEqual(out, ['FAILED: ECONNRESET\n']);
    assert.equal(exitCode, 1);
  });

  it('failExit prints UNKNOWN for a missing or unsafe code', () => {
    const cases = [new Error(SECRET_TEXT), Object.assign(new Error(SECRET_TEXT), { code: SECRET_TEXT })];
    for (const err of cases) {
      const out = [];
      failExit(err, { write: (s) => out.push(s), exit: () => {} });
      assert.deepEqual(out, ['FAILED: UNKNOWN\n']);
    }
  });

  it('runThrowaway routes an idle error on a probe connection to onIdleError', async () => {
    const made = [];
    const seen = [];
    const result = await runThrowaway({
      url: URL_OK,
      confirmDatabase: 'spike_ok1',
      openConnection: async () => {
        const conn = fakeConn();
        made.push(conn);
        return conn;
      },
      runProbes: async (conn) => {
        conn.emit('error', Object.assign(new Error(SECRET_TEXT), { code: 'PROTOCOL_CONNECTION_LOST' }));
        return [{ id: 'T4', observed: 'pessimistic' }];
      },
      onIdleError: (err) => seen.push(err.code),
    });
    assert.deepEqual(seen, ['PROTOCOL_CONNECTION_LOST']);
    assert.equal(made[0].ended, 1);
    assert.deepEqual(result, [{ id: 'T4', observed: 'pessimistic' }]);
  });

  it('a child process with an idle connection error prints one code to stderr and exits 1', () => {
    const child = runChild(`
      const conn = new EventEmitter();
      watchConnection(conn);
      conn.emit('error', Object.assign(new Error(${JSON.stringify(SECRET_TEXT)}), { code: 'PROTOCOL_CONNECTION_LOST' }));
      console.log('UNREACHED');
    `);
    assertChildCode(child, 'PROTOCOL_CONNECTION_LOST');
  });

  it('a child process with an uncaught exception prints one code to stderr and exits 1', () => {
    const child = runChild(
      `setTimeout(() => { throw Object.assign(new Error(${JSON.stringify(SECRET_TEXT)}), { code: 'ER_UNCAUGHT' }); }, 0);`,
    );
    assertChildCode(child, 'ER_UNCAUGHT');
  });

  it('a child process with an unhandled rejection prints one code to stderr and exits 1', () => {
    const child = runChild(
      `Promise.reject(Object.assign(new Error(${JSON.stringify(SECRET_TEXT)}), { code: 'ER_REJECTED' }));`,
    );
    assertChildCode(child, 'ER_REJECTED');
  });
});
