// Loopback-only guard for the TiDB scripts that have no TLS: tidb-admin.mjs, reset-tidb-database.mjs,
// spike-tidb-probes.mjs and migrate-from-previous-main.mjs. No database is contacted: refusals happen
// before any connection; the loopback success check uses port 1 (connection refused).
// URLs are fake; the one userinfo case uses the placeholder "x" and no real-looking secret.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loopbackHostOf, LoopbackUrlError } from '../scripts/loopback-db-url.mjs';
import { connectionConfigFromUrl, ProbeError } from '../scripts/spike-tidb-probes.mjs';
import { resolveStudioDbTarget } from '../src/server/db/studio-db-target.ts';

const scriptsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const REMOTE_HOST = 'sentinel-host.example.test';
const REMOTE_URL = `mysql://sentinel-user@${REMOTE_HOST}:4000/studio`;
const LOOPBACK_CLOSED_PORT_URL = 'mysql://root@127.0.0.1:1/mysql';
const REFUSAL = /REFUSED: DB_HOST_NOT_LOOPBACK\./;

function runScript(script, args, env) {
  return spawnSync(process.execPath, [join(scriptsDir, script), ...args], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, DIFF_BASE: '', TIDB_ADMIN_SQL: 'SELECT 1', ...env },
  });
}

describe('loopback-db-url.mjs export surface (mirrored by hand in loopback-db-url.d.mts)', () => {
  it('exports exactly the four names the sidecar declares', async () => {
    const mod = await import('../scripts/loopback-db-url.mjs');
    assert.deepEqual(Object.keys(mod).sort(), [
      'LOOPBACK_DB_HOSTS',
      'LoopbackUrlError',
      'loopbackHostOf',
      'loopbackRefusalMessage',
    ]);
  });
});

describe('loopbackHostOf (shared guard for the TiDB scripts)', () => {
  it('accepts exactly localhost, 127.0.0.1 and [::1] (returns the bare host)', () => {
    assert.equal(loopbackHostOf('mysql://root@localhost:4000/mysql'), 'localhost');
    assert.equal(loopbackHostOf('mysql://root@127.0.0.1:4000/mysql'), '127.0.0.1');
    assert.equal(loopbackHostOf('mysql://root@[::1]:4000/mysql'), '::1');
  });

  it('refuses look-alikes, userinfo confusion and non-canonical spellings with a fixed code', () => {
    const refused = [
      'mysql://root@LOCALHOST:4000/mysql',
      'mysql://root@localhost.:4000/mysql',
      'mysql://root@localhost.evil.test:4000/mysql',
      'mysql://root@127.0.0.2:4000/mysql',
      'mysql://root@127.1:4000/mysql',
      'mysql://localhost@remote.example.test:4000/mysql',
      'mysql://localhost:x@remote.example.test:4000/mysql',
      'mysql://root@0.0.0.0:4000/mysql',
      'mysql://root@[::ffff:127.0.0.1]:4000/mysql',
    ];
    for (const url of refused) {
      assert.throws(
        () => loopbackHostOf(url),
        (err) => err instanceof LoopbackUrlError && err.code === 'DB_HOST_NOT_LOOPBACK',
        url,
      );
    }
  });

  it('refuses padded, tab, non-ASCII and non-mysql values before parsing', () => {
    const notExact = [
      ' mysql://root@localhost:4000/mysql',
      'mysql://root@localhost:4000/mysql ',
      'mysql://root@localhost\t:4000/mysql',
      'mysql://root@localhost\u00a0:4000/mysql',
      'mysql://root@localh\u043est:4000/mysql',
    ];
    for (const url of notExact) {
      assert.throws(
        () => loopbackHostOf(url),
        (err) => err instanceof LoopbackUrlError && err.code === 'DB_URL_NOT_EXACT',
      );
    }
    assert.throws(
      () => loopbackHostOf('postgres://root@localhost:4000/mysql'),
      (err) => err instanceof LoopbackUrlError && err.code === 'DB_URL_PROTOCOL',
    );
  });
});

describe('loopback classification agrees with the app resolver (studio-db-target.ts)', () => {
  // 'loopback': resolver returns the plain URL; 'remote': resolver returns the verified-TLS object;
  // 'refused': resolver throws. The scripts accept only 'loopback'.
  const table = [
    ['mysql://root@localhost:4000/mysql', 'loopback'],
    ['mysql://root@127.0.0.1:4000/mysql', 'loopback'],
    ['mysql://root@[::1]:4000/mysql', 'loopback'],
    ['mysql://root@localhost:4000/mysql?sslaccept=strict', 'loopback'],
    ['mysql://root@LOCALHOST:4000/mysql', 'refused'],
    ['mysql://root@LOCALHOST:4000/mysql?sslaccept=strict', 'remote'],
    ['mysql://root@localhost.:4000/mysql?sslaccept=strict', 'remote'],
    ['mysql://root@127.0.0.2:4000/mysql?sslaccept=strict', 'refused'],
    ['mysql://root@127.1:4000/mysql', 'refused'],
    ['mysql://localhost@remote.example.test:4000/mysql', 'refused'],
    ['mysql://root@remote.example.test:4000/mysql?sslaccept=strict', 'remote'],
    ['mysql://root@localhost:4000/mysql ', 'refused'],
    ['mysql://root@localhost\t:4000/mysql', 'refused'],
  ];

  function resolverClass(url) {
    try {
      return typeof resolveStudioDbTarget(url) === 'string' ? 'loopback' : 'remote';
    } catch {
      return 'refused';
    }
  }

  function scriptClass(url) {
    try {
      loopbackHostOf(url);
      return 'loopback';
    } catch {
      return 'refused';
    }
  }

  for (const [url, expected] of table) {
    it(`${expected}: ${url.replace(/\t/g, '\\t')}`, () => {
      assert.equal(resolverClass(url), expected);
      assert.equal(scriptClass(url), expected === 'loopback' ? 'loopback' : 'refused');
    });
  }
});

describe('tidb-admin.mjs refuses a non-loopback DATABASE_URL before connecting', () => {
  it('exec refuses a remote host with the fixed code and no host text', () => {
    const result = runScript('tidb-admin.mjs', ['exec'], { DATABASE_URL: REMOTE_URL });
    assert.equal(result.status, 1);
    assert.match(result.stderr, REFUSAL);
    assert.doesNotMatch(result.stderr, new RegExp(REMOTE_HOST));
    assert.doesNotMatch(result.stderr, /sentinel-user/);
  });

  it('wait refuses a remote host before the retry loop starts', () => {
    const result = runScript('tidb-admin.mjs', ['wait'], {
      DATABASE_URL: REMOTE_URL,
      TIDB_WAIT_TIMEOUT_MS: '60000',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, REFUSAL);
    assert.doesNotMatch(result.stderr, /did not become reachable/);
  });

  it('a loopback URL passes the guard (the failure is the closed port, not the guard)', () => {
    const result = runScript('tidb-admin.mjs', ['exec'], { DATABASE_URL: LOOPBACK_CLOSED_PORT_URL });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /REFUSED:/);
  });
});

describe('reset-tidb-database.mjs refuses a non-loopback DATABASE_URL through tidb-admin', () => {
  it('exits 1 with the refusal code and runs no SQL', () => {
    const result = runScript('reset-tidb-database.mjs', [], { DATABASE_URL: REMOTE_URL });
    assert.equal(result.status, 1);
    assert.match(result.stderr, REFUSAL);
    assert.doesNotMatch(result.stderr, new RegExp(REMOTE_HOST));
  });
});

describe('spike-tidb-probes.mjs connectionConfigFromUrl refuses a non-loopback host', () => {
  it('throws a ProbeError whose only content is the code', () => {
    assert.throws(
      () => connectionConfigFromUrl(REMOTE_URL),
      (err) => {
        assert.ok(err instanceof ProbeError);
        assert.equal(err.code, 'DB_HOST_NOT_LOOPBACK');
        assert.equal(err.message, err.code);
        return true;
      },
    );
  });

  it('keeps URL_INVALID for a string that does not parse', () => {
    assert.throws(
      () => connectionConfigFromUrl('not a url, sentinel'),
      (err) => err instanceof ProbeError && err.code === 'URL_INVALID',
    );
  });

  it('a loopback URL gives the bare IPv6 host and the decoded parts', () => {
    const config = connectionConfigFromUrl('mysql://root@[::1]:4000/studio_gate');
    assert.equal(config.host, '::1');
    assert.equal(config.port, 4000);
    assert.equal(config.user, 'root');
    assert.equal(config.database, 'studio_gate');
  });
});

describe('migrate-from-previous-main.mjs refuses a non-loopback DATABASE_URL before git or Prisma', () => {
  it('refuses with the fixed code and never reaches the DIFF_BASE check', () => {
    const result = runScript('migrate-from-previous-main.mjs', [], { DATABASE_URL: REMOTE_URL });
    assert.equal(result.status, 1);
    assert.match(result.stderr, REFUSAL);
    assert.doesNotMatch(result.stderr, /DIFF_BASE/);
    assert.doesNotMatch(result.stdout, /prisma|dry-run/);
  });
});
