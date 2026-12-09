import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkMigrationsRoot, runCheckMigrationsCli } from './check-migrations.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const fixturesRoot = join(scriptDir, 'check-migrations-fixtures');
const cliScript = join(scriptDir, 'check-migrations.mjs');

function fixturePath(name) {
  return join(fixturesRoot, name);
}

function runCli(migrationsRoot) {
  return spawnSync(process.execPath, [cliScript, migrationsRoot], {
    encoding: 'utf8',
  });
}

const passingFixtures = [
  ['P10-R3: allows CREATE TABLE expand migration', 'allow-create-table'],
  ['P10-R3: allows ADD nullable column', 'allow-add-nullable'],
  ['P10-R3: allows ADD NOT NULL column with DEFAULT', 'allow-add-default'],
  ['P10-R3: allows CREATE INDEX', 'allow-create-index'],
  ['P10-R3: allows ALTER TABLE ADD INDEX', 'allow-alter-add-index'],
  ['P10-R4: allows ADD FOREIGN KEY with fk-check empty', 'allow-fk-empty'],
  ['P10-R3: allows comment-only migration.sql with no DDL', 'allow-comments-only'],
];

for (const [title, name] of passingFixtures) {
  test(title, () => {
    const result = checkMigrationsRoot(fixturePath(name));
    assert.equal(result.ok, true, result.failures?.join('\n'));
    const cli = runCli(fixturePath(name));
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  });
}

const failingFixtures = [
  ['P10-R3: blocks DROP', 'block-drop'],
  ['P10-R3: blocks RENAME', 'block-rename'],
  ['P10-R3: blocks MODIFY column type', 'block-modify'],
  ['P10-R3: blocks CHANGE column type', 'block-change'],
  ['P10-R3: blocks ADD NOT NULL without DEFAULT', 'block-not-null-no-default'],
  ['P10-R3: blocks ALTER COLUMN SET NOT NULL', 'block-alter-set-not-null'],
  ['P10-R3: blocks TRUNCATE', 'block-truncate'],
  ['P10-R3: blocks DELETE data migration', 'block-delete'],
  ['P10-R3: blocks UPDATE data migration', 'block-update'],
  ['P10-R4: rejects ADD FOREIGN KEY without fk-check comment', 'block-fk-missing-check'],
  ['P10-R4: rejects fk-check value other than empty', 'block-fk-check-other'],
  ['P10-R3: fails unparseable SQL', 'block-unparseable'],
  ['P10-R3: rejects statements outside the allow list', 'block-disallowed-insert'],
];

for (const [title, name] of failingFixtures) {
  test(title, () => {
    const result = checkMigrationsRoot(fixturePath(name));
    assert.equal(result.ok, false);
    assert.ok(result.failures.length > 0);
    const cli = runCli(fixturePath(name));
    assert.notEqual(cli.status, 0, 'expected non-zero exit');
    assert.match(cli.stderr, /Migration classifier failed/);
  });
}

test('P10-R3: missing migrations root passes (no pending migrations)', () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'cms-migrations-empty-'));
  assert.equal(runCheckMigrationsCli(emptyDir), 0);
});

test('check:migrations entry runs the classifier script', () => {
  const passing = runCli(fixturePath('allow-create-table'));
  assert.equal(passing.status, 0);
});