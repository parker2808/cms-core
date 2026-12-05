import 'reflect-metadata';

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { hash } from 'argon2';

import { AppModule } from '../src/app.module.js';
import { Database } from '../src/database.js';

let app: Awaited<ReturnType<typeof NestFactory.create>>;
let database: Database;
let origin: string;
let session: string;
let csrfToken: string;
const adminOrigin = 'http://localhost:3000';
const key = 'b2-contract-fixture';
const tree = {
  schemaVersion: 1,
  root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [{
    id: 'section', type: 'section', responsive: { base: {} }, content: [{
      id: 'hero', type: 'component', componentType: 'hero',
      responsive: { base: { primaryCta: { label: { en: 'Projects', vi: 'Dự án' }, href: '/projects' },
        showDiagram: true, showAvailability: true } },
    }],
  }] },
};

async function request(path: string, method = 'GET', body?: unknown, authorized = true) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: adminOrigin };
  if (authorized) {
    headers.cookie = session;
    headers['x-cms-csrf'] = csrfToken;
  }
  return fetch(`${origin}/api/cms${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

before(async () => {
  database = new Database();
  await database.$connect();
  await database.page.deleteMany({ where: { key: key.toUpperCase() } });
  await database.adminUser.deleteMany({ where: { email: 'fixture@example.test' } });
  await database.adminUser.create({ data: {
    email: 'fixture@example.test', passwordHash: await hash('fixture-password-only'),
  } });
  app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/cms', { exclude: [
    { path: 'api/public/pages/:key', method: RequestMethod.GET },
  ] });
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
  const login = await request('/auth/login', 'POST', {
    email: 'fixture@example.test', password: 'fixture-password-only',
  }, false);
  assert.equal(login.status, 201);
  session = login.headers.get('set-cookie')!.split(';')[0]!;
  csrfToken = (await login.json() as { csrfToken: string }).csrfToken;
});

after(async () => {
  await app?.close();
  await database?.revalidateDelivery.deleteMany({ where: { pageKey: key } });
  await database?.page.deleteMany({ where: { key: key.toUpperCase() } });
  await database?.adminUser.deleteMany({ where: { email: 'fixture@example.test' } });
  await database?.$disconnect();
});

test('authenticated Page CAS, immutable publish and public snapshot boundary', async () => {
  const resumedSession = await request('/auth/session');
  assert.equal(resumedSession.status, 200);
  const recovered = await resumedSession.json() as { userId: string; csrfToken: string };
  assert.equal(recovered.csrfToken, csrfToken);
  csrfToken = recovered.csrfToken;
  assert.equal((await request(`/admin/pages/${key}`, 'GET', undefined, false)).status, 401);
  assert.equal((await fetch(`${origin}/api/public/pages/${key}`)).status, 404);
  const created = await request('/admin/pages', 'POST', { key, locale: 'en', title: 'Fixture' });
  assert.equal(created.status, 201);
  assert.equal((await created.json() as { draftTreeRevision: string }).draftTreeRevision, '0');
  const metadata = await request(`/admin/pages/${key}`, 'PATCH', {
    expectedRevision: '0', seoTitleEn: 'Published', seoTitleVi: 'Đã xuất bản',
  });
  assert.equal(metadata.status, 200);
  assert.equal((await metadata.json() as { draftTreeRevision: string }).draftTreeRevision, '1');
  const draft = await request(`/admin/pages/${key}/draft`, 'PUT', { expectedRevision: '1', tree });
  assert.equal(draft.status, 200);
  assert.equal((await draft.json() as { revision: string }).revision, '2');
  assert.equal((await fetch(`${origin}/api/public/pages/${key}`)).status, 404);
  assert.equal((await request(`/admin/pages/${key}/publish`, 'POST',
    { expectedRevision: '1' })).status, 409);
  const published = await request(`/admin/pages/${key}/publish`, 'POST', { expectedRevision: '2' });
  assert.equal(published.status, 201);
  assert.deepEqual(await published.json(), { key, version: 1, revision: '3' });
  const delivery = await database.revalidateDelivery.findFirst({ where: { pageKey: key } });
  assert.ok(delivery);
  assert.equal(delivery?.version, 1);
  assert.equal(delivery?.state, 'pending');
  const publicPage = await fetch(`${origin}/api/public/pages/${key}?locale=vi`);
  assert.equal(publicPage.status, 200);
  const publicDto = await publicPage.json() as Record<string, unknown>;
  assert.equal(publicDto.contractVersion, 1);
  assert.equal(publicDto.publishedVersion, 1);
  const body = publicDto.page as Record<string, unknown>;
  assert.equal(body.key, key);
  assert.deepEqual(body.seo, { title: 'Đã xuất bản', description: null, lang: 'vi' });
  assert.deepEqual(body.tree, tree);
  assert.equal('draftTree' in publicDto, false);
  assert.equal((await request(`/admin/pages/${key}/versions`)).status, 200);
  assert.equal((await request(`/admin/pages/${key}/versions/1/restore`, 'POST',
    { expectedRevision: '2' })).status, 409);
  const restored = await request(`/admin/pages/${key}/versions/1/restore`, 'POST',
    { expectedRevision: '3' });
  assert.equal(restored.status, 201);
  assert.equal((await restored.json() as { revision: string }).revision, '4');
  assert.equal((await request('/auth/logout', 'POST')).status, 201);
  assert.equal((await request('/auth/session')).status, 401);
});
