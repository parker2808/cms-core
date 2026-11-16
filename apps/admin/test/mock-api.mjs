import { createServer } from 'node:http';
import { URL } from 'node:url';

const tree = { schemaVersion: 1, root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [
  { id: 'section', type: 'section', responsive: { base: {} }, content: [
    { id: 'heading', type: 'component', componentType: 'heading', responsive: { base: { text: 'Example page', level: 1 } } },
  ] },
] } };
const respond = (response, status, value, extra = {}) => { response.writeHead(status, { 'content-type': 'application/json', ...extra }); response.end(JSON.stringify(value)); };
createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost:4100');
  if (url.pathname === '/health') return respond(response, 200, { ok: true });
  if (url.pathname === '/api/cms/auth/login') return respond(response, 200, { csrfToken: 'mock-csrf-token-12345678901234567890' }, { 'set-cookie': '__Host-cms_session=mock-session; HttpOnly; Secure; SameSite=Lax; Path=/' });
  if (!request.headers.cookie?.includes('__Host-cms_session=mock-session')) return respond(response, 401, { error: 'Unauthorized' });
  if (url.pathname === '/api/cms/admin/pages') return respond(response, 200, [{ key: 'home' }]);
  if (url.pathname === '/api/cms/admin/pages/home' && request.method === 'GET') return respond(response, 200, { key: 'home', draftTree: tree, draftTreeRevision: '1' });
  if (url.pathname === '/api/cms/admin/pages/home/draft' && request.method === 'PUT') return respond(response, 200, { draftTree: tree, draftTreeRevision: '2' });
  if (url.pathname === '/api/cms/admin/pages/home/publish') return respond(response, 200, { version: 2 });
  return respond(response, 404, { error: 'Not found' });
}).listen(4100, 'localhost');
