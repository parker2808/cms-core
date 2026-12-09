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
  splitRawStatements,
} from './check-migrations.mjs';
import { hasUnclosedDelimiters, splitStatements, stripSqlComments, tokenizeSql } from './sql-tokenizer.mjs';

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
  [
    'P10-R3: allows apostrophe in string without fake statement merge (P10-R3 splitter)',
    'allow-split-string-apostrophe-semicolon',
  ],
  [
    'P10-R3: allows semicolon inside line comment without statement split (P10-R3 splitter)',
    'allow-comment-semicolon-no-split',
  ],
  [
    'P10-R3: allows nested executable comment unwrap in statement split (P10-R3 splitter)',
    'allow-nested-executable-comment-split',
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
  [
    'P10-R3: blocks UPDATE after apostrophe in double-dash comment fakes merge (P10-R3 splitter)',
    'block-split-dash-comment-apostrophe',
    /blocked UPDATE data migration/,
  ],
  [
    'P10-R3: blocks UPDATE after apostrophe in hash comment fakes merge (P10-R3 splitter)',
    'block-split-hash-comment-apostrophe',
    /blocked UPDATE data migration/,
  ],
  [
    'P10-R3: blocks UPDATE after apostrophe in block comment fakes merge (P10-R3 splitter)',
    'block-split-block-comment-apostrophe',
    /blocked UPDATE data migration/,
  ],
  [
    'P10-R3: blocks UPDATE after ADD INDEX when comment split was wrong (P10-R3 splitter)',
    'block-split-index-then-update',
    /blocked UPDATE data migration/,
  ],
  [
    'P10-R3: blocks INSERT after CREATE TABLE when statements merged (P10-R3 splitter)',
    'block-split-create-then-insert',
    /statement not in the expand allow list/,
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

function referenceSplitOnTokenizerCodeSemicolons(sql) {
  const statements = [];
  let current = '';
  for (const token of tokenizeSql(sql)) {
    if (token.kind === 'code') {
      const text = token.text ?? '';
      let from = 0;
      for (let j = 0; j < text.length; j++) {
        if (text[j] === ';') {
          current += text.slice(from, j);
          const trimmed = current.trim();
          if (trimmed) statements.push(trimmed);
          current = '';
          from = j + 1;
        }
      }
      current += text.slice(from);
      continue;
    }
    if (token.kind === 'string' || token.kind === 'identifier') {
      current += token.raw ?? '';
      continue;
    }
    if (token.kind === 'comment') {
      if (!token.line && !token.executable && !token.mariaDb) {
        current += ' ';
      }
    }
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 2 ** 32;
  };
}

function fuzzSqlPiece(rand) {
  const pieces = [
    'CREATE TABLE t (a INT)',
    'ALTER TABLE t ADD COLUMN b INT NULL',
    "-- it is\n",
    '# hash\n',
    '/* block */',
    "DEFAULT 'don''t'",
    'DEFAULT "a;\\"b"',
    '`id`',
    '/*!50000 ADD */',
    '/*T![auto] x */',
    ';',
    "'",
    '"',
    '`',
    '\\',
    '--',
    '/*',
    '*/',
  ];
  const count = 1 + Math.floor(rand() * 4);
  let out = '';
  for (let i = 0; i < count; i++) {
    out += pieces[Math.floor(rand() * pieces.length)];
  }
  return out;
}

test('P10-R3 R2 P1-1: COMMENT FOREIGN KEY still blocked NOT NULL with fk-check note (P10-R3)', () => {
  const sql = `-- fk-check: empty
ALTER TABLE t ADD a INT NOT NULL COMMENT 'FOREIGN KEY';`;
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, false);
  assert.match(result.message, NOT_NULL_RULE);
});

test('P10-R3 R2 P1-1: parenthesized COMMENT FOREIGN KEY blocked NOT NULL with fk-check (P10-R3)', () => {
  const sql = `-- fk-check: empty
ALTER TABLE t ADD (a INT NOT NULL COMMENT 'FOREIGN KEY');`;
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, false);
  assert.match(result.message, NOT_NULL_RULE);
});

test('P10-R3 R2 P1-1: column named FOREIGN KEY blocked NOT NULL with fk-check (P10-R3)', () => {
  const sql = `-- fk-check: empty
ALTER TABLE t ADD \`FOREIGN KEY\` INT NOT NULL;`;
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, false);
  assert.match(result.message, NOT_NULL_RULE);
});

test('P10-R3 R2 P1-1: ENGINE COMMENT FOREIGN KEY disallowed not FK bypass (P10-R3)', () => {
  const sql = `-- fk-check: empty
ALTER TABLE t ENGINE=MyISAM COMMENT='FOREIGN KEY';`;
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, false);
  assert.match(result.message, /statement not in the expand allow list/);
});

test('P10-R3 R2 P1-1: EXCHANGE PARTITION COMMENT FOREIGN KEY disallowed (P10-R3)', () => {
  const sql = `-- fk-check: empty
ALTER TABLE t EXCHANGE PARTITION p WITH TABLE x COMMENT 'FOREIGN KEY';`;
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, false);
  assert.match(result.message, /statement not in the expand allow list/);
});

test('P10-R3 R2 P2-2: ALTER ENGINE=add disallowed explicit ADD head (P10-R3)', () => {
  const blocked = [
    'ALTER TABLE t ENGINE=add;',
    "ALTER TABLE t COMMENT='add';",
    'ALTER TABLE t EXCHANGE PARTITION p WITH TABLE add;',
    'ALTER TABLE t CONVERT TO CHARACTER SET utf8mb4 COLLATE add;',
    "ALTER TABLE t ALTER COLUMN a SET DEFAULT 'add';",
  ];
  for (const sql of blocked) {
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, false, sql);
    assert.match(result.message, /statement not in the expand allow list/, sql);
  }
});

test('P10-R3 R2 P2-2: legit ADD COLUMN with add word in string passes (P10-R3)', () => {
  const sql = "ALTER TABLE t ADD COLUMN c VARCHAR(10) NULL COMMENT 'add column';";
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, true, result.message ?? sql);
});

test('P10-R4 R2: legit ADD FOREIGN KEY with fk-check on valid clause passes (P10-R4)', () => {
  const sql = `-- fk-check: empty
ALTER TABLE t ADD CONSTRAINT fk_t FOREIGN KEY (a) REFERENCES o(id);`;
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, true, result.message ?? sql);
});

test('P10-R3 R2 P2-3: executable comment body with double-dash fails closed (P10-R3)', () => {
  const sql = 'CREATE TABLE a (i INT);\n/*! -- */ DROP TABLE a;';
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, false);
  assert.match(result.message, /migration SQL is not parseable/);
});

test('P10-R3 R2 P2-3: executable comment body with hash fails closed in ALTER (P10-R3)', () => {
  const sql = 'ALTER TABLE t ADD a INT NULL /*! # */ , DROP COLUMN b;';
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, false);
  assert.match(result.message, /migration SQL is not parseable/);
});

test('P10-R3 R2 P2-3: single-pass split blocks DROP after CREATE with exec dash (P10-R3)', () => {
  const sql = 'CREATE TABLE a (i INT);\n/*! -- */ DROP TABLE a;';
  const stmts = splitStatements(sql);
  assert.equal(stmts.length, 2);
  assert.match(stmts[1], /DROP TABLE/i);
});

test('P10-R3 R2: apostrophe inside DEFAULT string on allowed ADD passes (P10-R3)', () => {
  const sql = "ALTER TABLE t ADD COLUMN c VARCHAR(10) NOT NULL DEFAULT 'won''t';";
  const result = checkMigrationSql(sql, 'probe');
  assert.equal(result.ok, true, result.message ?? sql);
});

function fuzzMigrationInvariantPiece(rand) {
  const noise = [
    "DEFAULT 'a;\\'b'",
    '`x`',
    '/* block */',
    '--\n',
    '#\n',
    "COMMENT 'noise'",
    "'",
    '/*!50000 */',
  ];
  const prefix = noise[Math.floor(rand() * noise.length)];
  return `${prefix}; DROP TABLE fuzz_hidden;`;
}

test('P10-R3 R2 P3-4: splitRawStatements and checkMigrationSql flag hidden DROP (P10-R3)', () => {
  const rand = mulberry32(0x9e3779b1);
  const start = Date.now();
  for (let n = 0; n < 4000; n++) {
    const sql = fuzzMigrationInvariantPiece(rand);
    const raw = splitRawStatements(sql);
    assert.ok(raw.length >= 1, `raw empty at ${n}`);
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, false, `expected block at ${n}: ${JSON.stringify(sql).slice(0, 80)}`);
    assert.match(
      result.message,
      /blocked DROP \(P10-R3|migration SQL is not parseable/,
      result.message,
    );
  }
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 15_000, `invariant fuzz too slow: ${elapsed}ms`);
});

test('P10-R3 R2 P3-4: noise around allowed DDL only passes (P10-R3)', () => {
  const rand = mulberry32(0x6a09e667);
  const allowed = [
    'CREATE TABLE t (id INT PRIMARY KEY)',
    'ALTER TABLE t ADD COLUMN c INT NULL',
    'CREATE INDEX i ON t (c)',
  ];
  const start = Date.now();
  for (let n = 0; n < 2000; n++) {
    const stmt = allowed[Math.floor(rand() * allowed.length)];
    const sql = `/* ${n} */ ${stmt};`;
    const result = checkMigrationSql(sql, 'probe');
    assert.equal(result.ok, true, `${n}: ${result.message ?? sql}`);
  }
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 10_000, `allowed fuzz too slow: ${elapsed}ms`);
});

test('P10-R3: statement splitter matches tokenizer code semicolons seeded fuzz (P10-R3 splitter)', () => {
  const rand = mulberry32(0x5a2b1c3d);
  const iterations = 12_000;
  const start = Date.now();
  for (let n = 0; n < iterations; n++) {
    const sql = fuzzSqlPiece(rand);
    const a = splitStatements(sql);
    const b = referenceSplitOnTokenizerCodeSemicolons(sql);
    assert.deepEqual(a, b, `mismatch at iteration ${n}: ${JSON.stringify(sql).slice(0, 120)}`);
    const stripped = stripSqlComments(sql);
    if (stripped.ok) {
      assert.equal(hasUnclosedDelimiters(stripped.sql), false, `unclosed after strip at ${n}`);
    }
  }
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 15_000, `fuzz too slow: ${elapsed}ms`);
});