// S2h P2 owner TiDB CLI, throwaway mode. No database: the connection is a recorded fake.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { connectionConfigFromUrl, runCli } from '../scripts/spike-tidb.mjs';

const HOST = 'sentinel-host.example.test';
const USER = 'sentinel-user';
const PASS = 'sentinel-pass-123';
const URL_OK = `mysql://${USER}:${PASS}@${HOST}:4000/spike_ok1`;
const ARGV = ['throwaway', '--confirm-database', 'spike_ok1'];

function fakeConn({ database = 'spike_ok1', tables = 0, views = 0, failOn = null } = {}) {
  const sql = [];
  let ended = 0;
  return {
    sql,
    get ended() {
      return ended;
    },
    async query(text) {
      sql.push(text);
      if (/SELECT DATABASE\(\)/.test(text)) {
        if (failOn) throw Object.assign(new Error(`${HOST} ${PASS}`), { code: failOn });
        return [{ db: database }];
      }
      if (/information_schema\.views/.test(text)) return [{ n: views }];
      if (/information_schema\.tables/.test(text)) return [{ n: tables }];
      throw new Error('unexpected statement');
    },
    async end() {
      ended += 1;
    },
  };
}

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
  assert.deepEqual(result.err, [`FAILED: ${code}`]);
  assert.equal(probeCalls, 0, 'no probe runs on a refusal');
  for (const statement of conn.sql) assert.match(statement, /^\s*SELECT\b/i, 'refusal wrote nothing');
  const text = JSON.stringify(result);
  for (const secret of [HOST, USER, PASS, 'mysql://']) assert.ok(!text.includes(secret), 'no URL part in output');
  return opened;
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
    const r = await run({ env: { SPIKE_DATABASE_URL: `${URL_OK}?ssl-mode=DISABLED` } });
    assert.equal(r.opened.length, 0);
    assertRefused(r, 'URL_QUERY_REJECTED');
  });

  it('refuses a non-mysql protocol', async () => {
    assertRefused(await run({ env: { SPIKE_DATABASE_URL: URL_OK.replace('mysql:', 'https:') } }), 'URL_PROTOCOL');
  });

  it('refuses a URL database that differs from the confirmation', async () => {
    const r = await run({ env: { SPIKE_DATABASE_URL: URL_OK.replace('spike_ok1', 'spike_other') } });
    assert.equal(r.opened.length, 0);
    assertRefused(r, 'DATABASE_MISMATCH_URL');
  });

  it('refuses when the live database name differs from the confirmation', async () => {
    assertRefused(await run({ conn: fakeConn({ database: 'prod_app' }) }), 'DATABASE_MISMATCH_LIVE');
  });

  it('refuses when the live database query fails, with the driver message kept out of output', async () => {
    assertRefused(await run({ conn: fakeConn({ failOn: 'ER_ACCESS_DENIED_ERROR' }) }), 'GUARD:ER_ACCESS_DENIED_ERROR');
  });

  it('refuses a non-empty database (tables)', async () => {
    assertRefused(await run({ conn: fakeConn({ tables: 1 }) }), 'DATABASE_NOT_EMPTY');
  });

  it('refuses a database with a view and no counted table', async () => {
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
    assert.deepEqual(connectionConfigFromUrl('mysql://u@localhost.example.test/spike_ok1').ssl, { rejectUnauthorized: true });
    assert.deepEqual(connectionConfigFromUrl('mysql://u@127.0.0.2/spike_ok1').ssl, { rejectUnauthorized: true });
    assert.equal(connectionConfigFromUrl('mysql://u@127.0.0.1/spike_ok1').ssl, false);
    assert.equal(connectionConfigFromUrl('mysql://u@localhost/spike_ok1').ssl, false);
    assert.equal(connectionConfigFromUrl('mysql://u@[::1]/spike_ok1').ssl, false);
  });

  it('decodes user and password and defaults the port to 4000', () => {
    const config = connectionConfigFromUrl('mysql://us%40er:p%40ss@127.0.0.1/spike_ok1');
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
        throw Object.assign(new Error(`${HOST} ${PASS}`), { code: 'DDL:ER_PARSER' });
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
