import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { URL } from 'node:url';

import { createEphemeralIdentityFile } from './age-crypto.mjs';
import { importSnapshot, readBundle, readSourceSnapshot, verifyImportedBundle, writeBundle } from './bundle.mjs';
import { syntheticSnapshot } from './fixture.mjs';
import { verifySnapshots } from './verify.mjs';

const enabled = process.env.CI === 'true' && process.env.CMS_MIGRATION_REHEARSAL === '1';

test('imports the three Page tables into an isolated MySQL database and verifies their rows', { skip: !enabled }, async () => {
  process.env.CMS_BLOCK_TYPES = 'prose';
  const { createConnection } = await import('mysql2/promise');
  const suffix = randomBytes(6).toString('hex');
  const sourceDatabase = `cms_source_fixture_${suffix}`;
  const targetDatabase = `cms_target_fixture_${suffix}`;
  const reader = `cms_reader_${suffix}`;
  const connection = await createConnection({ host: '127.0.0.1', user: 'root', timezone: 'Z' });
  let readerConnection;
  let targetConnection;
  const source = syntheticSnapshot();
  const bundleParent = await mkdtemp(path.join(os.tmpdir(), 'cms-page-db-test-'));
  try {
    await connection.query(`CREATE DATABASE \`${sourceDatabase}\``);
    await connection.query(`CREATE DATABASE \`${targetDatabase}\``);
    await connection.query(`USE \`${sourceDatabase}\``);
    await connection.query(`CREATE TABLE page (
      id INT PRIMARY KEY, \`key\` VARCHAR(64) NOT NULL, title VARCHAR(120), locale VARCHAR(2) NOT NULL,
      seoTitleEn VARCHAR(191), seoTitleVi VARCHAR(191), seoDescriptionEn TEXT, seoDescriptionVi TEXT,
      publishedVersionId INT UNIQUE, publishedAt DATETIME(3), createdAt DATETIME(3) NOT NULL,
      updatedAt DATETIME(3) NOT NULL, draftTree JSON, draftTreeRevision BIGINT NOT NULL
    )`);
    await connection.query(`CREATE TABLE page_version (
      id INT PRIMARY KEY, pageId INT NOT NULL, version INT NOT NULL, snapshot JSON NOT NULL,
      note VARCHAR(200), createdById INT, createdAt DATETIME(3) NOT NULL,
      FOREIGN KEY (pageId) REFERENCES page(id), UNIQUE KEY page_version_number (pageId, version)
    )`);
    await connection.query(`CREATE TABLE page_block (
      id INT PRIMARY KEY, pageId INT NOT NULL, type VARCHAR(48) NOT NULL, \`key\` VARCHAR(48) NOT NULL,
      schemaVersion INT NOT NULL, props JSON NOT NULL, layout VARCHAR(20) NOT NULL,
      surface VARCHAR(20) NOT NULL, sortOrder INT NOT NULL, isVisible BOOLEAN NOT NULL,
      createdAt DATETIME(3) NOT NULL, updatedAt DATETIME(3) NOT NULL,
      FOREIGN KEY (pageId) REFERENCES page(id), UNIQUE KEY page_block_key (pageId, \`key\`)
    )`);
    await connection.query('ALTER TABLE page ADD FOREIGN KEY (publishedVersionId) REFERENCES page_version(id)');

    const [page] = source.page;
    const [version] = source.page_version;
    const [block] = source.page_block;
    assert.equal(verifySnapshots(source, JSON.parse(JSON.stringify(source))).ok, true);
    await connection.execute(`INSERT INTO page VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      [page.id, page.key, page.title, page.locale, page.seoTitleEn, page.seoTitleVi,
        page.seoDescriptionEn, page.seoDescriptionVi, page.publishedAt, new Date(page.createdAt),
        new Date(page.updatedAt), JSON.stringify(page.draftTree), page.draftTreeRevision]);
    await connection.execute(`INSERT INTO page_version VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [version.id, version.pageId, version.version, JSON.stringify(version.snapshot),
        version.note, version.createdById, new Date(version.createdAt)]);
    await connection.execute(`INSERT INTO page_block VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [block.id, block.pageId, block.type, block.key, block.schemaVersion,
        JSON.stringify(block.props), block.layout, block.surface, block.sortOrder,
        block.isVisible, new Date(block.createdAt), new Date(block.updatedAt)]);
    await connection.execute('UPDATE page SET publishedVersionId = ? WHERE id = ?', [page.publishedVersionId, page.id]);

    await connection.query(`CREATE USER '${reader}'@'%' IDENTIFIED BY 'synthetic-reader-only'`);
    for (const table of ['page', 'page_version', 'page_block']) {
      await connection.query(`GRANT SELECT ON \`${sourceDatabase}\`.\`${table}\` TO '${reader}'@'%'`);
    }
    readerConnection = await createConnection({ host: '127.0.0.1', user: reader,
      password: 'synthetic-reader-only', database: sourceDatabase, timezone: 'Z' });
    await assert.rejects(readerConnection.query('UPDATE page SET title = title'));
    const { snapshot: exported, snapshotMarker } = await readSourceSnapshot(readerConnection);
    assert.equal(verifySnapshots(source, exported).ok, true);
    const identityFile = await createEphemeralIdentityFile(bundleParent);
    const bundlePath = path.join(bundleParent, 'bundle');
    await writeBundle(exported, bundlePath, 'a'.repeat(40), snapshotMarker, identityFile);
    const imported = await readBundle(bundlePath, identityFile);
    targetConnection = await createConnection({ host: '127.0.0.1', user: 'root',
      database: targetDatabase, timezone: 'Z', multipleStatements: true });
    const migrationsDir = new URL('../../apps/api/prisma/migrations/', import.meta.url);
    for (const entry of (await readdir(migrationsDir)).sort()) {
      const migration = await readFile(new URL(`${entry}/migration.sql`, migrationsDir), 'utf8');
      await targetConnection.query(migration);
    }
    assert.deepEqual(await importSnapshot(targetConnection, imported), { alreadyImported: false });
    assert.deepEqual(await importSnapshot(targetConnection, imported), { alreadyImported: true });
    assert.equal((await verifyImportedBundle(targetConnection, bundlePath, identityFile)).ok, true);

    const [pages] = await targetConnection.query('SELECT * FROM page ORDER BY id');
    const [versions] = await targetConnection.query('SELECT * FROM page_version ORDER BY id');
    const [blocks] = await targetConnection.query('SELECT * FROM page_block ORDER BY id');
    const dateColumns = new Set(['publishedAt', 'createdAt', 'updatedAt']);
    const jsonColumns = new Set(['draftTree', 'snapshot', 'props']);
    const normalize = (rows) => rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [
      key, value === null ? null : dateColumns.has(key) ? value.toISOString()
        : jsonColumns.has(key) && typeof value === 'string' ? JSON.parse(value)
          : key === 'draftTreeRevision' ? String(value)
            : key === 'isVisible' ? Boolean(value) : value,
    ])));
    const target = { page: normalize(pages), page_version: normalize(versions), page_block: normalize(blocks) };
    assert.equal(verifySnapshots(source, target).ok, true);
    await targetConnection.execute('UPDATE page_block SET sortOrder = 2 WHERE id = ?', [block.id]);
    await assert.rejects(importSnapshot(targetConnection, imported), /Target is not identical/);
    await assert.rejects(verifyImportedBundle(targetConnection, bundlePath, identityFile), /counts or checksums differ/);
    const [modifiedBlocks] = await targetConnection.query('SELECT * FROM page_block ORDER BY id');
    assert.equal(verifySnapshots(source, { ...target, page_block: normalize(modifiedBlocks) }).tables.page_block.mismatches, 1);
  } finally {
    await readerConnection?.end();
    await targetConnection?.end();
    await connection.query(`DROP USER IF EXISTS '${reader}'@'%'`);
    await connection.query(`DROP DATABASE IF EXISTS \`${sourceDatabase}\``);
    await connection.query(`DROP DATABASE IF EXISTS \`${targetDatabase}\``);
    await connection.end();
    await rm(bundleParent, { recursive: true, force: true });
  }
});
