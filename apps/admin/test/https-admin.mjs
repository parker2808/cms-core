import { readFileSync } from 'node:fs';
import https from 'node:https';

import next from 'next';

const [certificate, key] = process.argv.slice(2);
if (!certificate || !key) throw new Error('Local test certificate and key required');
const app = next({ dev: false, hostname: 'localhost', port: 3100 });
await app.prepare();
const handle = app.getRequestHandler();
https.createServer({ cert: readFileSync(certificate), key: readFileSync(key) },
  (request, response) => void handle(request, response)).listen(3100);
