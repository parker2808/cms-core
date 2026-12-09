import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkMigrationSql,
  checkMigrationsRoot,
  runCheckMigrationsCli,
} from './check-migrations.mjs';

const NOT_NULL_RULE = /blocked NOT NULL without DEFAULT \(expand classifier\)/;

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

function assertFailure(result, expectedSubstring) {
  assert.equal(result.ok, false);
  assert.equal(result.failures.length, 1, result.failures?.join('\n'));
  assert.match(result.failures[0], expectedSubstring);
}

const passingFixtures = [
  ['P10-R3: allows CREATE TABLE expand migration', 'allow-create-table'],
  ['P10-R3: allows ADD nullable column', 'allow-add-nullable'],
  ['P10-R3: allows ADD NOT NULL column with DEFAULT', 'allow-add-default'],
  ['P10-R3: allows CREATE INDEX', 'allow-create-index'],
  ['P10-R3: allows ALTER TABLE ADD INDEX', 'allow-alter-add-index'],
  ['P10-R4: allows ADD FOREIGN KEY with fk-check empty', 'allow-fk-empty'],
  ['P10-R3: allows comment-only migration.sql with no DDL', 'allow-comments-only'],
  ['P10-R3: allows nullable ADD COLUMN named key', 'allow-add-nullable-key'],
  ['P10-R3: allows ALTER TABLE ADD KEY', 'allow-alter-add-key'],
  [
    'P10-R3: allows ADD COLUMN parenthesized nullable mix (P2 parenthesized)',
    'allow-add-paren-nullable-mix',
  ],
  [
    'P10-R3: allows ADD parenthesized NOT NULL with DEFAULT (P2 parenthesized)',
    'allow-add-paren-not-null-with-default',
  ],
  [
    'P10-R3: allows DEFAULT with double-dash arithmetic and line comments (P2 lexer)',
    'allow-double-dash-arithmetic-comment',
  ],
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
  ['P10-R3: blocks DROP', 'block-drop', /blocked DROP \(P10-R3/],
  ['P10-R3: blocks RENAME', 'block-rename', /blocked RENAME/],
  ['P10-R3: blocks MODIFY column type', 'block-modify', /blocked column type change MODIFY\/CHANGE/],
  ['P10-R3: blocks CHANGE column type', 'block-change', /blocked column type change MODIFY\/CHANGE/],
  [
    'P10-R3: blocks ADD NOT NULL without DEFAULT',
    'block-not-null-no-default',
    /blocked NOT NULL without DEFAULT/,
  ],
  ['P10-R3: blocks ALTER COLUMN SET NOT NULL', 'block-alter-set-not-null', /blocked NOT NULL without DEFAULT/],
  ['P10-R3: blocks TRUNCATE', 'block-truncate', /blocked TRUNCATE/],
  ['P10-R3: blocks DELETE data migration', 'block-delete', /blocked DELETE data migration/],
  ['P10-R3: blocks UPDATE data migration', 'block-update', /blocked UPDATE data migration/],
  [
    'P10-R4: rejects ADD FOREIGN KEY without fk-check comment',
    'block-fk-missing-check',
    /ADD FOREIGN KEY requires -- fk-check: empty/,
  ],
  [
    'P10-R4: rejects fk-check value other than empty',
    'block-fk-check-other',
    /-- fk-check must be "empty" when present/,
  ],
  ['P10-R3: fails unparseable SQL', 'block-unparseable', /migration SQL is not parseable/],
  [
    'P10-R3: rejects statements outside the allow list',
    'block-disallowed-insert',
    /statement not in the expand allow list/,
  ],
  [
    'P10-R3: blocks DROP hidden in MySQL executable comment (P1-1)',
    'block-bypass-mysql-exec-comment',
    /blocked DROP \(P10-R3/,
  ],
  [
    'P10-R3: blocks DROP hidden in TiDB executable comment (P1-1)',
    'block-bypass-tidb-exec-comment',
    /blocked DROP \(P10-R3/,
  ],
  [
    'P10-R3: blocks NOT NULL spliced with block comment (P1-2)',
    'block-bypass-comment-splice-not-null',
    /blocked NOT NULL without DEFAULT/,
  ],
  [
    'P10-R3: blocks comma-separated ADD NOT NULL with allowed sibling (P1-3)',
    'block-bypass-comma-not-null-sibling',
    /blocked NOT NULL without DEFAULT/,
  ],
  [
    'P10-R3: blocks ADD NOT NULL with COMMENT default word (P1-3)',
    'block-bypass-not-null-comment-literal',
    /blocked NOT NULL without DEFAULT/,
  ],
  [
    'P10-R3: blocks ADD INDEX then ADD NOT NULL in one ALTER (P1-3)',
    'block-bypass-comma-index-then-not-null',
    /blocked NOT NULL without DEFAULT/,
  ],
  [
    'P10-R3: blocks ADD NOT NULL before ADD FOREIGN KEY without note (P1-3)',
    'block-bypass-comma-not-null-then-fk',
    /blocked NOT NULL without DEFAULT/,
  ],
  [
    'P10-R3: fails unterminated block comment (P2-4)',
    'block-bypass-unterminated-block',
    /migration SQL is not parseable \(unclosed delimiter\)/,
  ],
  [
    'P10-R3: blocks NOT NULL with MySQL hash comment (P2-5)',
    'block-bypass-hash-comment-not-null',
    /blocked NOT NULL without DEFAULT/,
  ],
  [
    'P10-R3: blocks NOT NULL with backtick identifier (P2-5)',
    'block-bypass-backtick-not-null',
    /blocked NOT NULL without DEFAULT/,
  ],
  [
    'P10-R3: blocks RENAME spliced with block comment (P1-2)',
    'block-bypass-rename-comment-splice',
    /blocked RENAME/,
  ],
  [
    'P10-R4: rejects fk-check note inside block comment (P3-8)',
    'block-fk-check-in-block-comment',
    /ADD FOREIGN KEY requires -- fk-check: empty/,
  ],
  [
    'P10-R3: blocks ADD COLUMN `key` NOT NULL (masked clause head P1-R2)',
    'block-not-null-column-key',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks ADD COLUMN `index` NOT NULL (masked clause head P1-R2)',
    'block-not-null-column-index',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks ADD NOT NULL PRIMARY KEY column (masked clause head P1-R2)',
    'block-not-null-primary-key-column',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks ADD NOT NULL UNIQUE KEY column (masked clause head P1-R2)',
    'block-not-null-unique-key-column',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks ADD NOT NULL with COMMENT key literal (masked clause head P1-R2)',
    'block-not-null-comment-key',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks ADD NOT NULL AFTER index column (masked clause head P1-R2)',
    'block-not-null-after-index',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks ADD COLUMN parenthesized NOT NULL with sibling DEFAULT (P2)',
    'block-add-paren-not-null-sibling-column',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks ADD parenthesized NOT NULL with sibling DEFAULT (P2)',
    'block-add-paren-not-null-sibling',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks parenthesized ADD hidden by MySQL exec COMMENT splice (P2 root cause)',
    'block-bypass-exec-paren-add-column',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks parenthesized ADD with empty MySQL exec comment (P2 root cause)',
    'block-bypass-exec-paren-empty',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks ADD parenthesized list inside MySQL exec comment (P2 root cause)',
    'block-bypass-exec-wrap-add-paren',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks nested MySQL exec comment in parenthesized ADD (P2 root cause)',
    'block-bypass-exec-nested-in-paren-list',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks parenthesized ADD with /*!50000 ... */ splice (P2 root cause)',
    'block-bypass-exec-50000-paren-add',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks parenthesized ADD with TiDB /*T![...]*/ splice (P2 root cause)',
    'block-bypass-tidb-exec-paren-add',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: rejects ADD COLUMN IF NOT EXISTS parenthesized list (P2 root cause)',
    'block-add-paren-if-not-exists',
    /statement not in the expand allow list/,
  ],
  [
    'P10-R3: fails MariaDB /*M!*/ executable comment (P2 root cause)',
    'block-mariadb-exec-comment',
    /migration SQL is not parseable/,
  ],
  [
    'P10-R3: blocks DROP hidden after CHECK double-dash arithmetic (P2 lexer)',
    'block-bypass-double-dash-check-drop',
    /blocked DROP \(P10-R3/,
  ],
  [
    'P10-R3: blocks DROP hidden after DEFAULT double-dash arithmetic (P2 lexer)',
    'block-bypass-double-dash-default-drop',
    /blocked DROP \(P10-R3/,
  ],
  [
    'P10-R3: blocks NOT NULL sibling after double-dash DEFAULT arithmetic (P2 lexer)',
    'block-bypass-double-dash-add-not-null',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks NOT NULL after double-dash tab line comment (P2 lexer)',
    'block-bypass-double-dash-tab-not-null',
    NOT_NULL_RULE,
  ],
  [
    'P10-R3: blocks NOT NULL with hash inside COMMENT string (P2 lexer)',
    'block-bypass-hash-in-string-not-null',
    NOT_NULL_RULE,
  ],
];

for (const [title, name, pattern] of failingFixtures) {
  test(title, () => {
    const result = checkMigrationsRoot(fixturePath(name));
    assertFailure(result, pattern);
    const cli = runCli(fixturePath(name));
    assert.notEqual(cli.status, 0, 'expected non-zero exit');
    assert.match(cli.stderr, pattern);
  });
}

test('P10-R3: migration directory without migration.sql fails (P3-9)', () => {
  const result = checkMigrationsRoot(fixturePath('block-missing-migration-sql'));
  assert.equal(result.ok, false);
  assert.match(result.failures.join('\n'), /missing migration\.sql in migration directory/);
});

test('P10-R3: missing migrations root passes (no pending migrations)', () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'cms-migrations-empty-'));
  assert.equal(runCheckMigrationsCli(emptyDir), 0);
});

test('check:migrations entry runs the classifier script', () => {
  const passing = runCli(fixturePath('allow-create-table'));
  assert.equal(passing.status, 0);
});

test('P10-R3: clause probes use SET_NOT_NULL rule on masked ADD COLUMN (P1-R2)', () => {
  const blocked = [
    'ALTER TABLE `Setting` ADD COLUMN `key` VARCHAR(191) NOT NULL;',
    'ALTER TABLE `T` ADD COLUMN `index` INTEGER NOT NULL;',
    'ALTER TABLE `t` ADD COLUMN `a` INT NOT NULL PRIMARY KEY;',
    'ALTER TABLE `t` ADD COLUMN `a` INT NOT NULL UNIQUE KEY;',
    "ALTER TABLE `t` ADD COLUMN `a` INT NOT NULL COMMENT 'key';",
    'ALTER TABLE `t` ADD COLUMN `a` INT NOT NULL AFTER `index`;',
  ];
  for (const sql of blocked) {
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, false, sql);
    assert.match(result.message, NOT_NULL_RULE, sql);
  }
  const allowed = [
    'ALTER TABLE `Widget` ADD INDEX `i`(`a`);',
    'ALTER TABLE `Widget` ADD KEY `k`(`a`);',
    'ALTER TABLE `Widget` ADD UNIQUE KEY `u`(`a`);',
    'ALTER TABLE `Widget` ADD COLUMN `key` VARCHAR(191) NULL;',
    'ALTER TABLE `Widget` ADD COLUMN `key` VARCHAR(191) NOT NULL DEFAULT \'\';',
  ];
  for (const sql of allowed) {
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, true, result.message ?? sql);
  }
});

test('P10-R3: parenthesized ADD column list uses SET_NOT_NULL per column (P2)', () => {
  const blocked = [
    'ALTER TABLE `t` ADD COLUMN (`a` INT NOT NULL, `b` INT DEFAULT 1);',
    'ALTER TABLE `t` ADD (`a` INT NOT NULL, `b` INT DEFAULT 1);',
  ];
  for (const sql of blocked) {
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, false, sql);
    assert.match(result.message, NOT_NULL_RULE, sql);
  }
  const allowed = [
    'ALTER TABLE `t` ADD COLUMN (`a` INT NULL, `b` INT DEFAULT 1);',
    'ALTER TABLE `t` ADD (`a` INT NOT NULL DEFAULT 0);',
  ];
  for (const sql of allowed) {
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, true, result.message ?? sql);
  }
});

test('P10-R3: unwraps MySQL and TiDB executable comments for parenthesized ADD (P2 root cause)', () => {
  const blocked = [
    'ALTER TABLE `t` ADD /*! COLUMN */ (`a` INT NOT NULL, `b` INT DEFAULT 1);',
    'ALTER TABLE `t` ADD /*!*/ (`a` INT NOT NULL, `b` INT DEFAULT 1);',
    'ALTER TABLE `t` /*! ADD (`a` INT NOT NULL, `b` INT DEFAULT 1) */;',
    'ALTER TABLE `t` ADD COLUMN (`a` INT NULL, /*! */ `b` INT NOT NULL);',
    'ALTER TABLE `t` ADD /*!50000 COLUMN */ (`a` INT NOT NULL, `b` INT DEFAULT 1);',
    'ALTER TABLE `t` ADD /*T![auto_rand] COLUMN */ (`a` INT NOT NULL, `b` INT DEFAULT 1);',
    'ALTER TABLE `t` ADD COLUMN IF NOT EXISTS (`a` INT NULL);',
  ];
  for (const sql of blocked) {
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, false, sql);
  }
  assert.match(
    checkMigrationSql(blocked[0], 'probe').message,
    NOT_NULL_RULE,
    blocked[0],
  );
  assert.match(
    checkMigrationSql(blocked[6], 'probe').message,
    /statement not in the expand allow list/,
    blocked[6],
  );
  const maria = 'ALTER TABLE `t` /*M!50701 ADD COLUMN `a` INT NULL */ ADD COLUMN `b` INT NULL;';
  const mariaResult = checkMigrationSql(maria, 'probe');
  assert.equal(mariaResult.ok, false, maria);
  assert.match(mariaResult.message, /migration SQL is not parseable/);
});

test('P10-R3: shared MySQL lexer probes for dash comments and quoted literals (P2 lexer)', () => {
  const dropRule = /blocked DROP \(P10-R3/;
  const blockedDash = [
    'ALTER TABLE `t` ADD CONSTRAINT `c` CHECK (`a` > 1--1), DROP COLUMN `b`;',
    'ALTER TABLE `t` ADD `x` INT--x NOT NULL;',
    'ALTER TABLE `t` ADD `y` INT DEFAULT (2--1), ADD `z` INT NOT NULL;',
    'ALTER TABLE `t` ADD `w` INT DEFAULT 0, DROP COLUMN `w`--DROP',
  ];
  for (const sql of blockedDash) {
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, false, sql);
    const pattern = /DROP COLUMN/.test(sql) ? dropRule : NOT_NULL_RULE;
    assert.match(result.message, pattern, sql);
  }

  const blockedLiterals = [
    "ALTER TABLE `t` ADD `c` INT NOT NULL COMMENT 'hash # inside';",
    'ALTER TABLE `t` ADD `c` INT NOT NULL COMMENT \'quote \\\' end\';',
    'ALTER TABLE `t` ADD COLUMN `a``b` INT NOT NULL;',
  ];
  for (const sql of blockedLiterals) {
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, false, sql);
    assert.match(result.message, NOT_NULL_RULE, sql);
  }

  const allowed = [
    'ALTER TABLE `t` ADD COLUMN `c` INT NULL DEFAULT \'a--b\';',
    "ALTER TABLE `t` ADD COLUMN `c` INT NULL DEFAULT 'don''t';",
    'ALTER TABLE `t` ADD COLUMN `col` INT NULL;',
    '-- only metadata\n',
    'ALTER TABLE `t` ADD `n` INT NULL DEFAULT (1--1)--\n',
  ];
  for (const sql of allowed) {
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, true, result.message ?? sql);
  }
});