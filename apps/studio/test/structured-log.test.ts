import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatStructuredLogLine } from '../src/server/structured-log.ts';

const REQUEST_ID = 'req_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const ACTOR_ID = 'u_01ARZ3NDEKTSV4RRFFQ69G5FAV';

test('Part 10 section 6: one JSON line with P10 field names', () => {
  const line = formatStructuredLogLine({
    level: 'info',
    event: 'request.completed',
    requestId: REQUEST_ID,
    route: 'GET /',
    ms: 12,
    status: 200,
    code: null,
  });
  assert.match(line, /^\{.*\}\n$/);
  const parsed = JSON.parse(line.trim()) as Record<string, unknown>;
  assert.equal(typeof parsed.t, 'string');
  assert.equal(parsed.lvl, 'info');
  assert.equal(parsed.event, 'request.completed');
  assert.equal(parsed.rid, REQUEST_ID);
  assert.equal(parsed.status, 200);
  assert.equal(parsed.secret, undefined);
});

test('Part 10 section 6: identity-shaped fields survive generic long-token redaction', () => {
  const line = formatStructuredLogLine({
    level: 'info',
    event: 'studio.release.published',
    requestId: REQUEST_ID,
    actor: ACTOR_ID,
    route: 'POST /api/studio/releases',
  });
  const parsed = JSON.parse(line.trim()) as Record<string, unknown>;
  assert.equal(parsed.event, 'studio.release.published');
  assert.equal(parsed.rid, REQUEST_ID);
  assert.equal(parsed.actor, ACTOR_ID);
  assert.equal(parsed.route, 'POST /api/studio/releases');
});

test('Part 10 section 6: redacts tokens, secrets, raw IPs, and connection strings', () => {
  const secret = ['super', 'secret', 'token', 'value'].join('-');
  const docIp = ['203', '0', '113', '10'].join('.');
  const line = formatStructuredLogLine({
    level: 'warn',
    event: 'test.redaction',
    actor: `Bearer ${secret}`,
    route: `POST /api/studio/sign-in at ${docIp}`,
    project: `mysql://${['user', 'pass'].join(':')}@db.example.invalid:4000/studio`,
    code: secret,
  });
  const text = line.trim();
  assert.doesNotMatch(text, /super-secret-token-value/);
  assert.doesNotMatch(text, /203\.0\.113\.10/);
  assert.doesNotMatch(text, /mysql:\/\/user/);
  assert.match(text, /\[REDACTED\]/);
});

test('Part 10 section 6: avoids redacting time-like and short version-shaped strings', () => {
  const line = formatStructuredLogLine({
    level: 'debug',
    event: 'build.trace',
    route: 'GET / at 12:30:45',
    project: '1.2.3.4',
    code: 'a::b',
  });
  const parsed = JSON.parse(line.trim()) as Record<string, unknown>;
  assert.equal(parsed.route, 'GET / at 12:30:45');
  assert.equal(parsed.project, '1.2.3.4');
  assert.equal(parsed.code, 'a::b');
});