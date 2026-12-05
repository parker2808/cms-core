import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestException } from '@nestjs/common';

import { assertMediaReferences } from '../src/media-policy.js';

test('nested localized Markdown cannot publish an untracked media reference', async () => {
  process.env.CMS_DATABASE_URL = 'mysql://localhost/cms_ci';
  process.env.CMS_DATABASE_NAME = 'cms_ci';
  process.env.CMS_ADMIN_ORIGIN = 'http://localhost:3100';
  process.env.CMS_MEDIA_ORIGINS = '';
  await assert.rejects(
    assertMediaReferences({ blocks: [{ props: { body: { en: '![asset](/api/public/media/42)' } } }] }),
    BadRequestException,
  );
});
