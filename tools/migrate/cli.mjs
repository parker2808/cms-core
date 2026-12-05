import { lstat, readFile } from 'node:fs/promises';
import process from 'node:process';
import { URL } from 'node:url';

import { importSnapshot, readBundle, readSourceSnapshot, verifyImportedBundle, writeBundle } from './bundle.mjs';

function argumentsFor(command, args) {
  const allowed = command === 'export'
    ? ['--source-connection-file', '--source-commit', '--out', '--age-identity-file']
    : ['import', 'verify'].includes(command)
      ? ['--target-connection-file', '--bundle', '--age-identity-file'] : [];
  if (args.length !== allowed.length * 2) throw new TypeError('Invalid migration arguments');
  const options = new Map();
  for (let index = 0; index < args.length; index += 2) {
    if (!allowed.includes(args[index]) || options.has(args[index]) || !args[index + 1]) {
      throw new TypeError('Invalid migration arguments');
    }
    options.set(args[index], args[index + 1]);
  }
  return options;
}

async function connectFromFile(file, target = false) {
  const stat = await lstat(file);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) {
    throw new TypeError('Connection file must be owner-only (0600)');
  }
  const connectionUrl = new URL((await readFile(file, 'utf8')).trim());
  if (connectionUrl.protocol !== 'mysql:' || !connectionUrl.hostname || !connectionUrl.pathname.slice(1) ||
    connectionUrl.hash || (connectionUrl.search && connectionUrl.search !== '?sslaccept=strict')) {
    throw new TypeError('Unsupported connection configuration');
  }
  const databaseName = decodeURIComponent(connectionUrl.pathname.slice(1));
  if (target && (!/^cms_[a-z0-9_]+$/i.test(databaseName) ||
    databaseName !== process.env.CMS_DATABASE_NAME)) {
    throw new TypeError('Target CMS database identity mismatch');
  }
  const { createConnection } = await import('mysql2/promise');
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(connectionUrl.hostname);
  return createConnection({
    host: connectionUrl.hostname, port: Number(connectionUrl.port || 3306),
    user: decodeURIComponent(connectionUrl.username), password: decodeURIComponent(connectionUrl.password),
    database: databaseName,
    supportBigNumbers: true, bigNumberStrings: true, timezone: 'Z',
    ...(isLocal ? {} : { ssl: { rejectUnauthorized: true } }),
  });
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const options = argumentsFor(command, args);
  if (command === 'export') {
    const connection = await connectFromFile(options.get('--source-connection-file'));
    try {
      const { snapshot, snapshotMarker } = await readSourceSnapshot(connection);
      await writeBundle(snapshot, options.get('--out'), options.get('--source-commit'), snapshotMarker,
        options.get('--age-identity-file'));
    } finally {
      await connection.end();
    }
  } else if (command === 'import' || command === 'verify') {
    const ageIdentityFile = options.get('--age-identity-file');
    const snapshot = await readBundle(options.get('--bundle'), ageIdentityFile);
    const connection = await connectFromFile(options.get('--target-connection-file'), true);
    try {
      if (command === 'import') await importSnapshot(connection, snapshot);
      else await verifyImportedBundle(connection, options.get('--bundle'), ageIdentityFile);
    } finally {
      await connection.end();
    }
  }
}

main().catch(() => {
  process.stderr.write('Migration command failed; connection details and row contents are not logged.\n');
  process.exitCode = 1;
});
