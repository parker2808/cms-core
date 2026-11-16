import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { URL } from 'node:url';

const tree = { schemaVersion: 1, root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [
  { id: 'section', type: 'section', responsive: { base: {} }, content: [
    { id: 'page-header', type: 'component', componentType: 'page-header', responsive: { base: {
      eyebrow: { en: 'Page' }, title: { en: 'Example page' },
    } } },
  ] },
] } };
const respond = (response, status, value, extra = {}) => { response.writeHead(status, { 'content-type': 'application/json', ...extra }); response.end(JSON.stringify(value)); };
createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost:4100');
  if (url.pathname === '/health') return respond(response, 200, { ok: true });
  if (url.pathname === '/api/cms/auth/login') return respond(response, 200, { csrfToken: 'mock-csrf-token-12345678901234567890' }, { 'set-cookie': '__Host-cms_session=mock-session; HttpOnly; Secure; SameSite=Lax; Path=/' });
  if (!request.headers.cookie?.includes('__Host-cms_session=mock-session')) return respond(response, 401, { error: 'Unauthorized' });
  if (url.pathname === '/api/cms/admin/pages') return respond(response, 200, [{ key: 'home' }]);
  if (url.pathname === '/api/cms/admin/pages/legacy' && request.method === 'GET') return respond(response, 200, {
    key: 'legacy', draftTree: null, draftTreeRevision: '1', blocks: [{ key: 'legacy-heading', type: 'heading', props: { text: 'Existing content' } }], seoTitleEn: null, seoTitleVi: null,
  });
  if (url.pathname === '/api/cms/admin/pages/home' && request.method === 'GET') return respond(response, 200, {
    key: 'home', draftTree: tree, draftTreeRevision: '1', blocks: [], seoTitleEn: null, seoTitleVi: null,
  });
  if (url.pathname === '/api/cms/admin/pages/home' && request.method === 'PATCH') {
    if (request.headers.origin !== 'http://localhost:3100' || request.headers['x-cms-csrf'] !== 'mock-csrf-token-12345678901234567890') return respond(response, 403, { error: 'Forbidden' });
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body.expectedRevision !== '1') return respond(response, 409, { error: 'Conflict' });
    return respond(response, 200, { key: 'home', draftTree: tree, draftTreeRevision: '2',
      seoTitleEn: body.seoTitleEn, seoTitleVi: body.seoTitleVi });
  }
  if (url.pathname === '/api/cms/admin/pages/home/draft' && request.method === 'PUT') {
    if (request.headers.origin !== 'http://localhost:3100' || request.headers['x-cms-csrf'] !== 'mock-csrf-token-12345678901234567890') return respond(response, 403, { error: 'Forbidden' });
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body.expectedRevision !== '2') return respond(response, 409, { error: 'Conflict' });
    return respond(response, 200, { mode: 'tree', tree: body.tree, revision: '3' });
  }
  if (url.pathname === '/api/cms/admin/pages/home/publish' && request.method === 'POST') {
    if (request.headers.origin !== 'http://localhost:3100' || request.headers['x-cms-csrf'] !== 'mock-csrf-token-12345678901234567890') return respond(response, 403, { error: 'Forbidden' });
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body.expectedRevision !== '3') return respond(response, 409, { error: 'Conflict' });
    return respond(response, 200, { key: 'home', version: 2, revision: '4' });
  }
  return respond(response, 404, { error: 'Not found' });
}).listen(4100, 'localhost');
