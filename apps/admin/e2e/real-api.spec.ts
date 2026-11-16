import { expect, test } from '@playwright/test';

const key = 'integration-page';
const api = `https://localhost:4100/api/cms/public/pages/${key}`;

test('real API + admin: unpublished draft stays private, published EN/VI persists, logout revokes session', async ({ page, request }) => {
  const unpublished = await request.get(`${api}?locale=en`);
  expect(unpublished.status()).toBe(404);

  await page.goto('/en/login');
  await page.getByRole('textbox', { name: 'Email' }).fill('integration@example.test');
  await page.getByLabel('Password').fill(process.env.CMS_INTEGRATION_PASSWORD!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/en\/pages$/);
  await page.getByRole('link', { name: key }).click();
  await expect(page.getByRole('button', { name: 'Before editing' })).toBeVisible();
  await page.getByRole('button', { name: 'Before editing' }).click();
  await page.getByRole('textbox', { name: /Selected block: Title/ }).fill('Published integration heading');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status')).toHaveText('Draft saved.');
  await expect(page.getByRole('button', { name: 'Published integration heading' })).toBeVisible();

  for (const locale of ['en', 'vi']) {
    expect((await request.get(`${api}?locale=${locale}`)).status()).toBe(404);
  }
  const unpublishedThroughProxy = await page.request.get(`/api/cms/public/pages/${key}?locale=en`);
  expect(unpublishedThroughProxy.status()).toBe(404);

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Published.');
  for (const [locale, title] of [['en', 'Synthetic English'], ['vi', 'Tiêu đề thử nghiệm']]) {
    const response = await request.get(`${api}?locale=${locale}`);
    expect(response.status()).toBe(200);
    const published = await response.json();
    expect(published.seo).toMatchObject({ title, lang: locale });
    expect(published.tree.root.sections[0].content[0].responsive.base.text).toBe('Published integration heading');
    expect(published).not.toHaveProperty('draftTree');
    expect(published).not.toHaveProperty('draftTreeRevision');
    const proxied = await page.request.get(`/api/cms/public/pages/${key}?locale=${locale}`);
    expect(proxied.status()).toBe(200);
    expect((await proxied.json()).seo).toMatchObject({ title, lang: locale });
  }

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/en\/login$/);
  expect((await page.request.get('/api/cms/auth/session')).status()).toBe(401);
  expect((await page.request.get(`/api/cms/admin/pages/${key}`)).status()).toBe(401);

  for (const [locale, title] of [['en', 'Synthetic English'], ['vi', 'Tiêu đề thử nghiệm']]) {
    const consumer = await request.get(`https://localhost:4100/api/public/pages/${key}?locale=${locale}`);
    expect(consumer.status()).toBe(200);
    const envelope = await consumer.json();
    expect(envelope).toMatchObject({ contractVersion: 1, publishedVersion: 1,
      page: { key, seo: { title, lang: locale } } });
  }
});

test('real service denies foreign Origin and admin never indexes', async ({ request }) => {
  const deniedApi = await request.post('https://localhost:4100/api/cms/auth/login', {
    headers: { Origin: 'https://denied.example.test' },
    data: { email: 'integration@example.test', password: 'irrelevant' },
  });
  expect(deniedApi.status()).toBe(403);
  expect(deniedApi.headers()['access-control-allow-origin']).not.toBe('https://denied.example.test');
  const preflight = await request.fetch('https://localhost:4100/api/cms/auth/login', {
    method: 'OPTIONS', headers: {
      Origin: 'https://denied.example.test',
      'Access-Control-Request-Method': 'POST',
    },
  });
  expect(preflight.headers()['access-control-allow-origin']).not.toBe('https://denied.example.test');
  const deniedProxy = await request.post('/api/cms/auth/login', {
    headers: { Origin: 'https://denied.example.test' }, data: {},
  });
  expect(deniedProxy.status()).toBe(403);
  expect((await request.post(`/api/cms/public/pages/${key}`, {
    headers: { Origin: 'https://localhost:3100' }, data: {},
  })).status()).toBe(404);
  for (const path of ['/en/login', '/vi/login', '/api/csrf', '/api/cms/auth/session']) {
    const response = await request.get(path);
    expect(response.headers()['x-robots-tag']).toContain('noindex');
  }
  expect(await (await request.get('/robots.txt')).text()).toContain('Disallow: /');
});
