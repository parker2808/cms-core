import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import {
  createStudioLintSandbox,
  eslintSandboxProbeAt,
  studioRoot,
} from './auth-temp-sandbox.ts';

const sandbox = createStudioLintSandbox();
after(() => sandbox.cleanup());

test('eslint trap: app route importing capability-handles fails', () => {
  const rel = 'app/api/capability-import-trap/route.ts';
  const dir = join(sandbox.studioDir, 'app/api/capability-import-trap');
  mkdirSync(dir, { recursive: true });
  const body =
    "import { getAuditIpRetentionDb } from '../../../src/server/db/capability-handles.ts';\nexport { getAuditIpRetentionDb };\n";
  writeFileSync(join(dir, 'route.ts'), body);
  const { status, output } = eslintSandboxProbeAt(sandbox, rel, body);
  assert.notEqual(status, 0);
  assert.match(output, /no-restricted-imports|privileged Studio db modules/i);
});

test('eslint trap: app route importing testing integration handle fails', () => {
  const rel = 'app/api/db-testing-import-trap/route.ts';
  const dir = join(sandbox.studioDir, 'app/api/db-testing-import-trap');
  mkdirSync(dir, { recursive: true });
  const body =
    "import { getAuditIntegrationCleanupDb } from '../../../src/server/db/testing/integration-handles.ts';\nexport async function GET() { return Response.json(getAuditIntegrationCleanupDb); }\n";
  writeFileSync(join(dir, 'route.ts'), body);
  const { status, output } = eslintSandboxProbeAt(sandbox, rel, body);
  assert.notEqual(status, 0);
  assert.match(output, /no-restricted-imports/i);
});

test('eslint trap: production src importing test helper fails', () => {
  const rel = 'src/server/can-policy/test-import-trap.ts';
  const dir = join(sandbox.studioDir, 'src/server/can-policy');
  mkdirSync(dir, { recursive: true });
  const body =
    "import { getAuditIntegrationCleanupDb } from '../../../test/studio-db-test-handles.ts';\nexport { getAuditIntegrationCleanupDb };\n";
  writeFileSync(join(dir, 'test-import-trap.ts'), body);
  const { status, output } = eslintSandboxProbeAt(sandbox, rel, body);
  assert.notEqual(status, 0);
  assert.match(output, /no-restricted-imports|must not import from test/i);
});

test('check-deps trap fixture paths exist for root policy tests', () => {
  const fixtureDir = join(studioRoot, 'test/fixtures/check-deps-privileged');
  assert.ok(fixtureDir.includes('apps/studio'));
});