import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestException } from '@nestjs/common';

import { targetDatabaseUrl } from '../src/database-identity.js';
import { assertMediaReferences } from '../src/media-policy.js';

test('target database identity rejects unrelated and mismatched URLs', () => {
  assert.throws(() => targetDatabaseUrl({ CMS_DATABASE_URL: 'mysql://localhost/portfolio_test',
    CMS_DATABASE_NAME: 'portfolio_test' }), /target database identity/);
  assert.throws(() => targetDatabaseUrl({ CMS_DATABASE_URL: 'mysql://localhost/portfolio_test',
    CMS_DATABASE_NAME: 'cms_ci' }), /identity mismatch/);
  assert.equal(targetDatabaseUrl({ CMS_DATABASE_URL: 'mysql://localhost/cms_ci',
    CMS_DATABASE_NAME: 'cms_ci' }), 'mysql://localhost/cms_ci');
});

test('media policy rejects unmapped IDs, unapproved hosts and missing assets', async () => {
  process.env.CMS_DATABASE_URL = 'mysql://localhost/cms_ci';
  process.env.CMS_DATABASE_NAME = 'cms_ci';
  process.env.CMS_ADMIN_ORIGIN = 'http://localhost:3000';
  process.env.CMS_MEDIA_ORIGINS = 'https://assets.example.test';
  await assert.rejects(assertMediaReferences({ mediaId: 42 }), BadRequestException);
  await assert.rejects(assertMediaReferences({ image: { id: 42 } }), BadRequestException);
  await assert.rejects(assertMediaReferences({ blocks: [{ props: { asset: { details: { id: 42 } } } }] }),
    BadRequestException);
  await assertMediaReferences({ blocks: [{ id: 42, props: { label: 'Safe' } }] });
  await assert.rejects(assertMediaReferences({ src: 'https://unapproved.example.test/image.png' }),
    BadRequestException);
  await assert.rejects(assertMediaReferences({ image: { url: 'https://unapproved.example.test/image.png' } }),
    BadRequestException);
  await assert.rejects(assertMediaReferences({ image: 'https://unapproved.example.test/image.png' }),
    BadRequestException);
  await assert.rejects(assertMediaReferences({ imageUrl: 'https://assets.example.test/missing.png' },
    async () => false), BadRequestException);
  await assertMediaReferences({ imageUrl: 'https://assets.example.test/present.png' }, async () => true);
  await assertMediaReferences({ image: { url: 'https://assets.example.test/present.png' } },
    async () => true);
  await assert.rejects(assertMediaReferences({ props: { body: {
    en: '![asset](/api/public/media/42)', vi: 'Nội dung',
  } } }), BadRequestException);
});
