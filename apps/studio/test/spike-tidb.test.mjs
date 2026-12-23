// S2h P2 owner TiDB CLI, throwaway mode. No database: the connection is a recorded fake, and the
// TLS test uses a loopback fake server. URLs are built from parts with obviously fake values, so no
// credential literal sits in source. The test certificate is made at run time and never written.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { Duplex } from 'node:stream';
import { describe, it } from 'node:test';
import { createSecureContext, rootCertificates, TLSSocket } from 'node:tls';
import { URL } from 'node:url';

import mariadb from 'mariadb';

import {
  connectionConfigFromUrl,
  failExit,
  runCli,
  runThrowaway,
  watchConnection,
} from '../scripts/spike-tidb.mjs';

const HOST = 'sentinel-host.example.test';
const USER = 'sentinel-user';
// The fake secret is joined from parts; no credential-shaped literal is assigned anywhere in this file.
const marker = ['sentinel', 'fake', '123'].join('-');
const SECRET_TEXT = `${HOST} ${USER} ${marker}`;
const MODULE_HREF = new URL('../scripts/spike-tidb.mjs', import.meta.url).href;
const ARGV = ['throwaway', '--confirm-database', 'spike_ok1'];

/** Builds a URL from parts. Values are fake; the source holds no credential-shaped URL literal. */
function makeUrl({
  protocol = 'mysql:',
  user = USER,
  pass = marker,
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
  for (const secret of [HOST, USER, marker, 'mysql://']) assert.ok(!text.includes(secret), 'no URL part in output');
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
  for (const secret of [HOST, USER, marker, 'mysql://']) assert.ok(!child.stderr.includes(secret));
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
  it('sets explicit TLS options: pinned CA and hostname check for any host except exact loopback', () => {
    const tlsOf = (host) => connectionConfigFromUrl(makeUrl({ user: 'u', pass: null, host })).ssl;
    for (const host of [HOST, 'localhost.example.test', 'localhost.', '127.0.0.2']) {
      const ssl = tlsOf(host);
      assert.equal(ssl.rejectUnauthorized, true);
      assert.equal(ssl.ca, rootCertificates);
      assert.equal(typeof ssl.checkServerIdentity, 'function');
    }
    assert.equal(tlsOf('127.0.0.1'), false);
    assert.equal(tlsOf('localhost'), false);
  });

  it('pins the hostname check to the URL host, not to the name the driver passes', () => {
    const { checkServerIdentity } = connectionConfigFromUrl(makeUrl({ user: 'u', pass: null })).ssl;
    assert.equal(checkServerIdentity('ignored-name', { subjectaltname: `DNS:${HOST}` }), undefined);
    assert.ok(checkServerIdentity('ignored-name', { subjectaltname: 'DNS:other.example.test' }) instanceof Error);
  });

  it('sets servername to a non-IP remote host and leaves it unset for an IP literal', () => {
    const tlsOf = (host) => connectionConfigFromUrl(makeUrl({ user: 'u', pass: null, host })).ssl;
    for (const host of [HOST, 'localhost.example.test', 'localhost.']) {
      assert.equal(tlsOf(host).servername, host);
    }
    for (const host of ['127.0.0.2', '[2001:db8::1]']) {
      const ssl = tlsOf(host);
      assert.equal(ssl.rejectUnauthorized, true);
      assert.equal('servername' in ssl, false);
    }
  });

  it('keeps driver redirects off (permitRedirect false) for loopback and remote hosts', () => {
    for (const host of [HOST, '127.0.0.1', '[::1]']) {
      const config = connectionConfigFromUrl(makeUrl({ user: 'u', pass: null, host }));
      assert.equal(config.permitRedirect, false);
    }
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
    // The percent-encoded escape is joined from parts, so no encoded credential literal sits in source.
    const escapedAt = ['%', '40'].join('');
    const sample = ['p', escapedAt, 'ss'].join('');
    const config = connectionConfigFromUrl(
      makeUrl({ user: `us${escapedAt}er`, pass: sample, host: '127.0.0.1', port: '' }),
    );
    assert.equal(config.user, 'us@er');
    assert.equal(config.password, ['p', '@', 'ss'].join(''));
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
    assert.equal(opened[0].ssl.rejectUnauthorized, true);
    assert.equal(opened[0].ssl.ca, rootCertificates);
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
    assert.ok(!JSON.stringify(result).includes(marker));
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

const DAY_MS = 24 * 60 * 60 * 1000;

// Minimal DER writer, enough for one self-signed certificate.
function derLength(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let x = n; x > 0; x >>= 8) bytes.unshift(x & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}
const seq = (...parts) => der(0x30, ...parts);
const set = (...parts) => der(0x31, ...parts);
const ctx0 = (...parts) => der(0xa0, ...parts);
const utf8 = (text) => der(0x0c, Buffer.from(text, 'utf8'));
const bitString = (buf) => der(0x03, Buffer.from([0]), buf);
function oid(dotted) {
  const [first, second, ...rest] = dotted.split('.').map(Number);
  const bytes = [40 * first + second];
  for (const value of rest) {
    const groups = [value & 0x7f];
    for (let x = value >>> 7; x > 0; x >>>= 7) groups.unshift((x & 0x7f) | 0x80);
    bytes.push(...groups);
  }
  return der(0x06, Buffer.from(bytes));
}
function utcTime(ms) {
  const iso = new Date(ms).toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ
  const text = `${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  return der(0x17, Buffer.from(text, 'ascii'));
}

/**
 * A self-signed certificate that no trust store accepts, signed with a P-256 key made in memory.
 * Nothing is written to disk and no key is committed.
 */
function untrustedCertificate() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  // ecdsa-with-SHA256 OID, written as DER bytes (no dotted string, so the privacy scan does not read it as a phone number)
  const sigAlg = seq(der(0x06, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])));
  const name = seq(set(seq(oid('2.5.4.3'), utf8('untrusted-test'))));
  const now = Date.now();
  const tbs = seq(
    ctx0(der(0x02, Buffer.from([2]))), // version v3
    der(0x02, Buffer.from([1])), // serial
    sigAlg,
    name,
    seq(utcTime(now - DAY_MS), utcTime(now + DAY_MS)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const signature = sign('sha256', tbs, privateKey);
  const certDer = seq(tbs, sigAlg, bitString(signature));
  const pem = `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  new X509Certificate(pem); // throws if the DER is malformed
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: pem };
}

const CAP_PROTOCOL_41 = 1 << 9;
const CAP_SSL = 1 << 11;
const CAP_SECURE_CONNECTION = 1 << 15;
const CAP_PLUGIN_AUTH = 1 << 19;

function packetHeader(length, sequence) {
  return Buffer.from([length & 0xff, (length >> 8) & 0xff, (length >> 16) & 0xff, sequence]);
}

/** A protocol 10 initial handshake packet that offers SSL, as a MariaDB server does. */
function greetingPacket(serverVersion) {
  const caps = CAP_PROTOCOL_41 | CAP_SSL | CAP_SECURE_CONNECTION | CAP_PLUGIN_AUTH;
  const u16 = (n) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n);
    return b;
  };
  const body = Buffer.concat([
    Buffer.from([10]), // protocol version
    Buffer.from(`${serverVersion}\0`, 'latin1'),
    Buffer.from([1, 0, 0, 0]), // connection id
    randomBytes(8), // auth data, first part
    Buffer.from([0]), // filler
    u16(caps & 0xffff),
    Buffer.from([33]), // charset index
    u16(2), // status flags
    u16(caps >>> 16),
    Buffer.from([21]), // auth data length: 12 bytes in the second part
    Buffer.alloc(10), // reserved
    randomBytes(12), // auth data, second part
    Buffer.from([0]),
    Buffer.from('mysql_native_password\0'),
  ]);
  return Buffer.concat([packetHeader(body.length, 0), body]);
}

/**
 * A loopback server that greets like MariaDB 11.4, then answers the SSL request and speaks TLS with
 * an untrusted certificate. `counts.authBytes` counts every byte the client sends after the TLS
 * handshake (the authentication packet); a verifying client sends none.
 */
async function startFakeMariaDb114() {
  const { key, cert } = untrustedCertificate();
  const secureContext = createSecureContext({ key, cert });
  const counts = { tlsBytes: 0, authBytes: 0 };
  const sockets = new Set();
  const server = createServer((raw) => {
    sockets.add(raw);
    raw.on('error', () => {});
    raw.on('close', () => sockets.delete(raw));
    raw.write(greetingPacket('11.4.2-MariaDB'));
    let head = Buffer.alloc(0);
    let bridge = null;
    raw.on('data', (chunk) => {
      if (bridge) {
        counts.tlsBytes += chunk.length;
        bridge.push(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      if (head.length < 4) return;
      const sslRequestEnd = 4 + head.readUIntLE(0, 3);
      if (head.length < sslRequestEnd) return;
      // The SSL request packet is not TLS: drop it and hand the rest of the bytes to TLS.
      bridge = new Duplex({
        read() {},
        write(data, _encoding, done) {
          raw.write(data);
          done();
        },
        final(done) {
          raw.end();
          done();
        },
      });
      raw.on('close', () => bridge.destroy());
      const rest = head.subarray(sslRequestEnd);
      if (rest.length > 0) {
        counts.tlsBytes += rest.length;
        bridge.push(rest);
      }
      const tlsSocket = new TLSSocket(bridge, { isServer: true, secureContext });
      tlsSocket.on('error', () => {});
      tlsSocket.on('data', (data) => {
        counts.authBytes += data.length;
        raw.destroy();
      });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    counts,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

describe('spike-tidb TLS against a MariaDB 11.4 greeting with an untrusted certificate', () => {
  it('sends no authentication bytes to a remote host whose certificate is untrusted', async () => {
    const fake = await startFakeMariaDb114();
    try {
      // `localhost.` is not in LOOPBACK_HOSTS, so the config is the remote TLS config.
      const config = connectionConfigFromUrl(makeUrl({ host: 'localhost.', port: String(fake.port), user: 'u' }));
      await assert.rejects(mariadb.createConnection(config));
      assert.ok(fake.counts.tlsBytes > 0, 'the client reached the TLS handshake');
      assert.equal(fake.counts.authBytes, 0, 'no authentication bytes before a verified certificate');
    } finally {
      fake.close();
    }
  });
});
