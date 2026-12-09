import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatStructuredLogLine } from '../src/server/structured-log.ts';

test('Part 10 section 6: one JSON line with allowed fields', () => {
  const line = formatStructuredLogLine({
    level: 'info',
    event: 'request.completed',
    requestId: 'req_01J',
    route: 'GET /',
    ms: 12,
    status: 200,
    code: null,
  });
  assert.match(line, /^\{.*\}\n$/);
  const parsed = JSON.parse(line.trim()) as Record<string, unknown>;
  assert.equal(typeof parsed.ts, 'string');
  assert.equal(parsed.level, 'info');
  assert.equal(parsed.event, 'request.completed');
  assert.equal(parsed.requestId, 'req_01J');
  assert.equal(parsed.status, 200);
  assert.equal(parsed.secret, undefined);
});

test('Part 10 section 6: redacts tokens, secrets, raw IPs, and connection strings in allowed fields', () => {
  const secret = 'super-secret-token-value-12345678901234567890';
  const line = formatStructuredLogLine({
    level: 'warn',
    event: 'test.redaction',
    actor: `Bearer ${secret}`,
    route: 'POST /api/studio/sign-in from 203.0.113.10',
    project: 'mysql://user:pass@db.example.com:4000/studio',
    code: secret,
  });
  const text = line.trim();
  assert.doesNotMatch(text, /super-secret-token-value/);
  assert.doesNotMatch(text, /203\.0\.113\.10/);
  assert.doesNotMatch(text, /mysql:\/\/user/);
  assert.match(text, /\[REDACTED\]/);
});