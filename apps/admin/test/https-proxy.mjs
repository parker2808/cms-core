import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const [certificate, key] = process.argv.slice(2);
if (!certificate || !key) throw new Error('Local test certificate and key required');
const tls = { cert: readFileSync(certificate), key: readFileSync(key) };

for (const [publicPort, internalPort] of [[3100, 3101], [4100, 4101]]) {
  https.createServer(tls, (request, response) => {
    const upstream = http.request({ hostname: '127.0.0.1', port: internalPort,
      path: request.url, method: request.method,
      headers: { ...request.headers, host: `localhost:${publicPort}`,
        'x-forwarded-host': `localhost:${publicPort}`, 'x-forwarded-proto': 'https' } },
    (result) => {
      response.writeHead(result.statusCode ?? 502, result.headers);
      result.pipe(response);
    });
    upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    request.pipe(upstream);
  }).listen(publicPort);
}
