import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';

import { importSnapshot, readBundle, readSourceSnapshot, writeBundle } from './bundle.mjs';
import { syntheticSnapshot } from './fixture.mjs';
import { verifySnapshots } from './verify.mjs';

const enabled = process.env.CI === 'true' && process.env.CMS_MIGRATION_REHEARSAL === '1';

test('imports the three Page tables into an isolated MySQL database and verifies their rows', { skip: !enabled }, async () => {
  const { createConnection } = await import('mysql2/promise');
  const database = `cms_migration_rehearsal_${randomBytes(6).toString('hex')}`;
  const connection = await createConnection({ host: '127.0.0.1', user: 'root', timezone: 'Z' });
  const source = syntheticSnapshot();
  const bundleParent = await mkdtemp(path.join(os.tmpdir(), 'cms-page-db-test-'));
  try {
    await connection.query(`CREATE DATABASE \`${database}\``);
    await connection.query(`USE \`${database}\``);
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

    const { snapshot: exported, snapshotMarker } = await readSourceSnapshot(connection);
    assert.equal(verifySnapshots(source, exported).ok, true);
    const bundlePath = path.join(bundleParent, 'bundle');
    await writeBundle(exported, bundlePath, 'a'.repeat(40), snapshotMarker);
    const imported = await readBundle(bundlePath);
    await connection.execute('UPDATE page SET publishedVersionId = NULL');
    await connection.execute('DELETE FROM page_block');
    await connection.execute('DELETE FROM page_version');
    await connection.execute('DELETE FROM page');
    assert.deepEqual(await importSnapshot(connection, imported), { alreadyImported: false });
    assert.deepEqual(await importSnapshot(connection, imported), { alreadyImported: true });

    const [pages] = await connection.query('SELECT * FROM page ORDER BY id');
    const [versions] = await connection.query('SELECT * FROM page_version ORDER BY id');
    const [blocks] = await connection.query('SELECT * FROM page_block ORDER BY id');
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
    await connection.execute('UPDATE page_block SET sortOrder = 2 WHERE id = ?', [block.id]);
    await assert.rejects(importSnapshot(connection, imported), /Target is not identical/);
    const [modifiedBlocks] = await connection.query('SELECT * FROM page_block ORDER BY id');
    assert.equal(verifySnapshots(source, { ...target, page_block: normalize(modifiedBlocks) }).tables.page_block.mismatches, 1);
  } finally {
    await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
    await connection.end();
    await rm(bundleParent, { recursive: true, force: true });
  }
});
