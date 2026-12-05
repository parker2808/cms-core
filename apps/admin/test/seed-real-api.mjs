import assert from 'node:assert/strict';

const origin = 'https://localhost:3100';
const api = 'https://localhost:4100/api/cms';
const key = 'integration-page';
const password = process.env.CMS_INTEGRATION_PASSWORD;
assert.ok(password, 'Synthetic integration password is required');

async function request(path, method, body, cookie, csrf) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      origin,
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
      ...(csrf ? { 'x-cms-csrf': csrf } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(response.ok, `Synthetic setup ${method} ${path}: ${response.status}`);
  return response;
}

const login = await request('/auth/login', 'POST', {
  email: 'integration@example.test', password,
});
const cookie = login.headers.get('set-cookie')?.split(';')[0];
const { csrfToken } = await login.json();
assert.ok(cookie && csrfToken);
const created = await request('/admin/pages', 'POST', {
  key, locale: 'en', title: 'Synthetic integration page',
}, cookie, csrfToken);
assert.equal((await created.json()).draftTreeRevision, '0');
const tree = { schemaVersion: 1, root: {
  id: 'page', type: 'page', responsive: { base: {} }, sections: [{
    id: 'section', type: 'section', responsive: { base: {} }, content: [{
      id: 'page-header', type: 'component', componentType: 'page-header',
      responsive: { base: {
        eyebrow: { en: 'Page', vi: 'Trang' },
        title: { en: 'Before editing', vi: 'Trước khi chỉnh sửa' },
      } },
    }],
  }],
} };
const draft = await request(`/admin/pages/${key}/draft`, 'PUT', {
  expectedRevision: '0', tree,
}, cookie, csrfToken);
assert.equal((await draft.json()).revision, '1');
const metadata = await request(`/admin/pages/${key}`, 'PATCH', {
  expectedRevision: '1', seoTitleEn: 'Synthetic English', seoTitleVi: 'Tiêu đề thử nghiệm',
}, cookie, csrfToken);
assert.equal((await metadata.json()).draftTreeRevision, '2');
console.log('Synthetic unpublished CMS fixture ready');
