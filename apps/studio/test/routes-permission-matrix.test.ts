// S3 P18 (P2-R36 on the real routes). Every (route, method) of the project and channel routes
// x anonymous, unassigned, viewer, editor, owner and a member assigned only to another project.
// The table is literal. Discovery finds every route file under app/api (any route.* extension),
// imports it, and fails when its exported HTTP method names differ from the table, or when a
// table directory has no route file. Real route modules, real services and the real wrapper
// run; only the storage is a small in-memory fake (same overlay pattern as http-channel-resource).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { draftSetChecksum } from '../src/server/releases/release-doc.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  type SeededSession,
  seedSession,
} from './http-test-helpers.ts';

// Route modules read the environment when they are imported, so it is set before the first import.
const DB_URL = 'mysql://studio-permission-matrix-test';
process.env.DATABASE_URL = DB_URL;
process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;

type Json = Record<string, unknown>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Actor = 'anonymous' | 'unassigned' | 'viewer' | 'editor' | 'owner' | 'other';
type Statuses = readonly [number, number, number, number, number, number];
type Handler = (request: never, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** One row per (route, method). `status` is in ACTORS order. `ownerReason` is the owner's allowed business answer. */
type Row = {
  dir: string;
  method: Method;
  action: string;
  url: string;
  params: Record<string, string>;
  body?: Json;
  /** Extra request headers (S5 P9b publish sends its Idempotency-Key here). */
  headers?: Record<string, string>;
  archived?: true;
  status: Statuses;
  ownerReason?: string;
};

const ACTORS: readonly Actor[] = ['anonymous', 'unassigned', 'viewer', 'editor', 'owner', 'other'];
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

// S5 P9b: the publish body for the matrix's fake world. With no release and no draft, the change set is empty, and the one
// latest channel of an active project is alpha/production (on no release). The key is fresh per run, not a literal.
const MATRIX_EMPTY_SET = draftSetChecksum({
  baseSeq: 0,
  checksumDrafts: [],
  channels: [{ projectKey: 'alpha', channelName: 'production', releaseId: null }],
});
const MATRIX_PUBLISH_KEY = randomUUID();

/** Routes under app/api that are not project or channel routes, with the reason each is out of this table. */
const EXCLUDED: Record<string, string> = {
  'auth/[...nextauth]': 'Auth.js sign-in and CSRF; not defineRoute (P2-R35 deviation)',
  health: 'unauthenticated health probe (P2-R35 allowlist)',
  'cron/housekeeping': 'cron route with its own secret (P2-R64)',
  'delivery/v1/[project]/[channel]':
    'S6 P6 delivery read: per-project bearer token, not a session route; GET only; covered by test/delivery-*.test.ts',
  'studio/session/csrf': 'CSRF issue route; not defineRoute (P2-R35 deviation)',
  'studio/_test/project-read': 'test harness, not a project route; used by http-wrapper.test.ts',
  'studio/_test/wrapper': 'test harness, not a project route; used by http-wrapper.test.ts',
};

// Expected statuses, written literally from the policy: owner passes everything; a project
// route needs an assignment to that project (else 404); viewer and editor are refused 403 on a
// manage or move action; the shared project list needs any assignment (else 404). The
// "other" member is assigned only to beta, so alpha is 404 and the shared list is 200.
const ROWS: Row[] = [
  { dir: 'studio/projects', method: 'GET', action: 'project.read', url: '/api/studio/projects', params: {}, status: [401, 404, 200, 200, 200, 200] },
  { dir: 'studio/projects', method: 'POST', action: 'project.manage', url: '/api/studio/projects', params: {}, body: { key: 'gamma', name: 'Gamma' }, status: [401, 403, 403, 403, 200, 403] },
  { dir: 'studio/projects/[key]', method: 'GET', action: 'project.read', url: '/api/studio/projects/alpha', params: { key: 'alpha' }, status: [401, 404, 200, 200, 200, 404] },
  { dir: 'studio/projects/[key]', method: 'PATCH', action: 'project.manage', url: '/api/studio/projects/alpha', params: { key: 'alpha' }, body: { name: 'Alpha two' }, status: [401, 404, 403, 403, 200, 404] },
  { dir: 'studio/projects/[key]/archive', method: 'POST', action: 'project.manage', url: '/api/studio/projects/alpha/archive', params: { key: 'alpha' }, body: { confirmKey: 'alpha' }, status: [401, 404, 403, 403, 200, 404] },
  // Alpha starts archived, so an owner restore writes and a denied restore must leave it archived.
  { dir: 'studio/projects/[key]/restore', method: 'POST', action: 'project.manage', url: '/api/studio/projects/alpha/restore', params: { key: 'alpha' }, body: {}, archived: true, status: [401, 404, 403, 403, 200, 404] },
  { dir: 'studio/projects/[key]/channels', method: 'GET', action: 'project.read', url: '/api/studio/projects/alpha/channels', params: { key: 'alpha' }, status: [401, 404, 200, 200, 200, 404] },
  { dir: 'studio/projects/[key]/channels', method: 'POST', action: 'channel.manage', url: '/api/studio/projects/alpha/channels', params: { key: 'alpha' }, body: { name: 'hotfix', policy: 'latest' }, status: [401, 404, 403, 403, 200, 404] },
  { dir: 'studio/projects/[key]/channels/[name]', method: 'PATCH', action: 'channel.manage', url: '/api/studio/projects/alpha/channels/staging', params: { key: 'alpha', name: 'staging' }, body: { policy: 'latest', expectedRevision: 1 }, status: [401, 404, 403, 403, 200, 404] },
  { dir: 'studio/projects/[key]/channels/[name]', method: 'DELETE', action: 'channel.manage', url: '/api/studio/projects/alpha/channels/staging', params: { key: 'alpha', name: 'staging' }, body: { confirmName: 'staging' }, status: [401, 404, 403, 403, 200, 404] },
  // Owner is allowed; the test store has no release row, so releasePort finds none and the owner cell is 422 release_not_found.
  { dir: 'studio/projects/[key]/channels/[name]/move', method: 'POST', action: 'channel.move', url: '/api/studio/projects/alpha/channels/staging/move', params: { key: 'alpha', name: 'staging' }, body: { toReleaseId: 'rel-1', reason: 'manual', expectedRevision: 1 }, status: [401, 404, 403, 403, 422, 404], ownerReason: 'release_not_found' },
  // The rollback reason is checked against release.rollback inside the service; same answers for owner.
  { dir: 'studio/projects/[key]/channels/[name]/move', method: 'POST', action: 'release.rollback', url: '/api/studio/projects/alpha/channels/staging/move', params: { key: 'alpha', name: 'staging' }, body: { toReleaseId: 'rel-1', reason: 'rollback', expectedRevision: 1 }, status: [401, 404, 403, 403, 422, 404], ownerReason: 'release_not_found' },
  // S6 P8 webhook configuration, owner only (delivery.manage). The owner's PUT sends no url and no stored webhook exists,
  // so it is a 422 before any key is read or any row is written.
  { dir: 'studio/projects/[key]/webhook', method: 'GET', action: 'delivery.manage', url: '/api/studio/projects/alpha/webhook', params: { key: 'alpha' }, status: [401, 404, 403, 403, 200, 404] },
  { dir: 'studio/projects/[key]/webhook', method: 'PUT', action: 'delivery.manage', url: '/api/studio/projects/alpha/webhook', params: { key: 'alpha' }, body: { enabled: true }, status: [401, 404, 403, 403, 422, 404], ownerReason: 'invalid_body' },
  // S6 P8 test send, owner only. With no stored webhook the owner gets 404 before any send, so the matrix makes no network call.
  { dir: 'studio/projects/[key]/webhook/test', method: 'POST', action: 'delivery.manage', url: '/api/studio/projects/alpha/webhook/test', params: { key: 'alpha' }, status: [401, 404, 403, 403, 404, 404] },
  // S6 P5 delivery tokens (design section 3): owner only (delivery.manage). An assigned editor or viewer is 403, an unassigned
  // member or a member of another project is 404, before any read or write. The owner lists (200) and creates (201).
  { dir: 'studio/projects/[key]/delivery-tokens', method: 'GET', action: 'delivery.manage', url: '/api/studio/projects/alpha/delivery-tokens', params: { key: 'alpha' }, status: [401, 404, 403, 403, 200, 404] },
  { dir: 'studio/projects/[key]/delivery-tokens', method: 'POST', action: 'delivery.manage', url: '/api/studio/projects/alpha/delivery-tokens', params: { key: 'alpha' }, body: { label: 'Builder', channelName: 'staging' }, status: [401, 404, 403, 403, 201, 404] },
  // Archived alpha: create is allowed for the owner (design section 3).
  { dir: 'studio/projects/[key]/delivery-tokens', method: 'POST', action: 'delivery.manage', url: '/api/studio/projects/alpha/delivery-tokens', params: { key: 'alpha' }, archived: true, body: { label: 'Builder' }, status: [401, 404, 403, 403, 201, 404] },
  // A channel the project does not have is 422 for the owner; the strict body refuses an unknown field for every signed-in actor.
  { dir: 'studio/projects/[key]/delivery-tokens', method: 'POST', action: 'delivery.manage', url: '/api/studio/projects/alpha/delivery-tokens', params: { key: 'alpha' }, body: { label: 'Builder', channelName: 'nowhere' }, status: [401, 404, 403, 403, 422, 404], ownerReason: 'channel_not_found' },
  { dir: 'studio/projects/[key]/delivery-tokens', method: 'POST', action: 'delivery.manage', url: '/api/studio/projects/alpha/delivery-tokens', params: { key: 'alpha' }, body: { label: 'Builder', scope: 'all' }, status: [401, 422, 422, 422, 422, 422] },
  // Revoke: a token of alpha is revoked by the owner (200). A token id of beta, named under alpha, is 404 for the owner: the id matches nothing in alpha.
  { dir: 'studio/projects/[key]/delivery-tokens/[id]/revoke', method: 'POST', action: 'delivery.manage', url: '/api/studio/projects/alpha/delivery-tokens/dt-alpha-1/revoke', params: { key: 'alpha', id: 'dt-alpha-1' }, body: {}, status: [401, 404, 403, 403, 200, 404] },
  { dir: 'studio/projects/[key]/delivery-tokens/[id]/revoke', method: 'POST', action: 'delivery.manage', url: '/api/studio/projects/alpha/delivery-tokens/dt-beta-1/revoke', params: { key: 'alpha', id: 'dt-beta-1' }, body: {}, status: [401, 404, 403, 403, 404, 404] },
  // S6 P9 Outbox list and resync (design section 6), owner only (delivery.manage). The list is empty in this world. The
  // owner's resync of `production` answers 422 no_release (the matrix channel has no release), before any row is queued.
  { dir: 'studio/projects/[key]/outbox', method: 'GET', action: 'delivery.manage', url: '/api/studio/projects/alpha/outbox', params: { key: 'alpha' }, status: [401, 404, 403, 403, 200, 404] },
  { dir: 'studio/projects/[key]/outbox/resync', method: 'POST', action: 'delivery.manage', url: '/api/studio/projects/alpha/outbox/resync', params: { key: 'alpha' }, body: { channelName: 'production' }, status: [401, 404, 403, 403, 422, 404], ownerReason: 'no_release' },
  { dir: 'studio/projects/[key]/outbox/resync', method: 'POST', action: 'delivery.manage', url: '/api/studio/projects/alpha/outbox/resync', params: { key: 'alpha' }, body: { channelName: 'production', scope: 'all' }, status: [401, 422, 422, 422, 422, 422] },
  // S4 P8 token read. The shared view needs any assignment, so an unassigned member gets 404 and every assigned member 200.
  { dir: 'studio/tokens', method: 'GET', action: 'project.read', url: '/api/studio/tokens?scope=shared', params: {}, status: [401, 404, 200, 200, 200, 200] },
  // Project view: an assignment to alpha is needed. "other" is assigned only to beta, and gamma is no project, so both are 404 like unassigned.
  { dir: 'studio/tokens', method: 'GET', action: 'project.read', url: '/api/studio/tokens?scope=alpha', params: {}, status: [401, 404, 200, 200, 200, 404] },
  { dir: 'studio/tokens', method: 'GET', action: 'project.read', url: '/api/studio/tokens?scope=gamma', params: {}, status: [401, 404, 404, 404, 404, 404] },
  // A key that fails projectKeySchema is 422 for every signed-in actor (validation runs before authorization).
  { dir: 'studio/tokens', method: 'GET', action: 'project.read', url: '/api/studio/tokens?scope=ALPHA', params: {}, status: [401, 422, 422, 422, 422, 422] },
  // S4 P9a shared token save. Owner only (draft.edit.shared; P2-R63 pins 403 for a member with no assignment, and every assigned member 403).
  // The body is valid in every cell, so the answer comes from authorization.
  { dir: 'studio/drafts/tokens/shared/default', method: 'PUT', action: 'draft.edit.shared', url: '/api/studio/drafts/tokens/shared/default', params: {}, body: { expectedRevision: 0, tokens: [{ name: 'builder-text', light: '#101010' }] }, status: [401, 403, 403, 403, 200, 403] },
  // S4 P9b project token save. draft.edit is an editor of that project only: a viewer is 403, an unknown key and an unassigned member are 404 (X4).
  { dir: 'studio/drafts/tokens/[scope]/default', method: 'PUT', action: 'draft.edit', url: '/api/studio/drafts/tokens/alpha/default', params: { scope: 'alpha' }, body: { expectedRevision: 0, tokens: [{ name: 'builder-text', light: '#101010' }] }, status: [401, 404, 403, 200, 200, 404] },
  // Archived alpha: the permission check runs first, then the project lock refuses the save with 409 project_archived for the editor and the owner.
  { dir: 'studio/drafts/tokens/[scope]/default', method: 'PUT', action: 'draft.edit', url: '/api/studio/drafts/tokens/alpha/default', params: { scope: 'alpha' }, archived: true, body: { expectedRevision: 0, tokens: [{ name: 'builder-text', light: '#101010' }] }, status: [401, 404, 403, 409, 409, 404], ownerReason: 'project_archived' },
  { dir: 'studio/drafts/tokens/[scope]/default', method: 'PUT', action: 'draft.edit', url: '/api/studio/drafts/tokens/gamma/default', params: { scope: 'gamma' }, body: { expectedRevision: 0, tokens: [{ name: 'builder-text', light: '#101010' }] }, status: [401, 404, 404, 404, 404, 404] },
  // A key that fails projectKeySchema is 422 for every signed-in actor (ALPHA is not a project key).
  { dir: 'studio/drafts/tokens/[scope]/default', method: 'PUT', action: 'draft.edit', url: '/api/studio/drafts/tokens/ALPHA/default', params: { scope: 'ALPHA' }, body: { expectedRevision: 0, tokens: [{ name: 'builder-text', light: '#101010' }] }, status: [401, 422, 422, 422, 422, 422] },
  // S5 P11 revert, shared layer (owner only, draft.edit.shared; the same answers as the shared save). The fake store has no release,
  // so the owner's answer is 422 no_release: the head is read after authorization and before any draft is read.
  { dir: 'studio/drafts/tokens/shared/default/revert', method: 'POST', action: 'draft.edit.shared', url: '/api/studio/drafts/tokens/shared/default/revert', params: {}, body: { expectedRevision: 0 }, status: [401, 403, 403, 403, 422, 403], ownerReason: 'no_release' },
  // S5 P11 revert, project layer (draft.edit, as the project save). The viewer is 403, an unknown key and an unassigned member are 404.
  // With no release the editor and the owner are both 422 no_release; a release-backed answer (200) is covered by the revert unit tests.
  { dir: 'studio/drafts/tokens/[scope]/default/revert', method: 'POST', action: 'draft.edit', url: '/api/studio/drafts/tokens/alpha/default/revert', params: { scope: 'alpha' }, body: { expectedRevision: 0 }, status: [401, 404, 403, 422, 422, 404], ownerReason: 'no_release' },
  { dir: 'studio/drafts/tokens/[scope]/default/revert', method: 'POST', action: 'draft.edit', url: '/api/studio/drafts/tokens/gamma/default/revert', params: { scope: 'gamma' }, body: { expectedRevision: 0 }, status: [401, 404, 404, 404, 404, 404] },
  // S5 P12 restore to drafts (owner only: release.rollback, with draft.edit.shared in the service). Every other actor is 403 before any read,
  // anonymous is 401. The owner's answer is 404 here: the fake store has no release, so the id is unknown after the locks.
  { dir: 'studio/releases/[id]/restore-to-draft', method: 'POST', action: 'release.rollback', url: '/api/studio/releases/rel-1/restore-to-draft', params: { id: 'rel-1' }, body: { expectedDraftSetChecksum: MATRIX_EMPTY_SET }, status: [401, 403, 403, 403, 404, 403] },
  // S4 P12a shared token import. Preview and apply both need draft.edit.shared (owner only), so the answers match the shared save. The body is a valid preview in every cell.
  { dir: 'studio/tokens/shared/import', method: 'POST', action: 'draft.edit.shared', url: '/api/studio/tokens/shared/import', params: {}, body: { css: '.cms-core { --builder-text: #101010 }' }, status: [401, 403, 403, 403, 200, 403] },
  // S4 P12b project token import. Preview and apply both need draft.edit on the path's project: an editor of it gets through, a viewer is 403, an unknown key and an unassigned key are both 404 (the matrix's `other` is assigned to p-beta only).
  { dir: 'studio/tokens/[scope]/import', method: 'POST', action: 'draft.edit', url: '/api/studio/tokens/alpha/import', params: { scope: 'alpha' }, body: { css: '.cms-core { --builder-text: #101010 }' }, status: [401, 404, 403, 200, 200, 404] },
  { dir: 'studio/tokens/[scope]/import', method: 'POST', action: 'draft.edit', url: '/api/studio/tokens/alpha/import', params: { scope: 'alpha' }, archived: true, body: { css: '.cms-core { --builder-text: #101010 }' }, status: [401, 404, 403, 409, 409, 404], ownerReason: 'project_archived' },
  { dir: 'studio/tokens/[scope]/import', method: 'POST', action: 'draft.edit', url: '/api/studio/tokens/gamma/import', params: { scope: 'gamma' }, body: { css: '.cms-core { --builder-text: #101010 }' }, status: [401, 404, 404, 404, 404, 404] },
  // A key that fails projectKeySchema is 422 for every signed-in actor (ALPHA is not a project key).
  { dir: 'studio/tokens/[scope]/import', method: 'POST', action: 'draft.edit', url: '/api/studio/tokens/ALPHA/import', params: { scope: 'ALPHA' }, body: { css: '.cms-core { --builder-text: #101010 }' }, status: [401, 422, 422, 422, 422, 422] },
  // S5 P9a release review (design section 4): owner only, so every other signed-in actor is 403 with no data read.
  // The owner's answer is 200 with the review body (the fake storage has no drafts, so no change and no publish).
  { dir: 'studio/review', method: 'GET', action: 'release.publish', url: '/api/studio/review', params: {}, status: [401, 403, 403, 403, 200, 403] },
  // S5 P9b publish (design section 4): owner only, so every other signed-in actor is 403 with no read. The body and the
  // Idempotency-Key are valid in every cell. The fake has no drafts, so the owner's checksum (no changes, the one latest
  // channel alpha/production) answers 422 no_changes; the 201 with a real change is in release-publish-route.test.ts.
  { dir: 'studio/releases', method: 'POST', action: 'release.publish', url: '/api/studio/releases', params: {}, body: { draftSetChecksum: MATRIX_EMPTY_SET }, headers: { 'idempotency-key': MATRIX_PUBLISH_KEY }, status: [401, 403, 403, 403, 422, 403], ownerReason: 'no_changes' },
  // S5 P10 release history (design 2.6): project.read on the shared layer. An unassigned member is 404; every assigned
  // actor (viewer, editor, owner and the member of another project) reads the empty list. Strict query: an unknown key
  // or a malformed cursor is 422 for every signed-in actor, before authorization.
  { dir: 'studio/releases', method: 'GET', action: 'project.read', url: '/api/studio/releases', params: {}, status: [401, 404, 200, 200, 200, 200] },
  { dir: 'studio/releases', method: 'GET', action: 'project.read', url: '/api/studio/releases?bogus=1', params: {}, status: [401, 422, 422, 422, 422, 422] },
  { dir: 'studio/releases', method: 'GET', action: 'project.read', url: '/api/studio/releases?cursor=0', params: {}, status: [401, 422, 422, 422, 422, 422] },
  // One release that does not exist: 404 for an unassigned member by the shared-layer check, 404 for every other actor
  // by the lookup. A malformed id is 422 before any read.
  { dir: 'studio/releases/[id]', method: 'GET', action: 'project.read', url: '/api/studio/releases/rel-missing', params: { id: 'rel-missing' }, status: [401, 404, 404, 404, 404, 404] },
  { dir: 'studio/releases/[id]', method: 'GET', action: 'project.read', url: '/api/studio/releases/rel.bad', params: { id: 'rel.bad' }, status: [401, 422, 422, 422, 422, 422] },
  { dir: 'studio/releases/[id]/diff/[other]', method: 'GET', action: 'project.read', url: '/api/studio/releases/rel-missing/diff/rel-other', params: { id: 'rel-missing', other: 'rel-other' }, status: [401, 404, 404, 404, 404, 404] },
];

const API_DIR = fileURLToPath(new URL('../app/api/', import.meta.url));
const ROUTE_FILE_RE = /^route\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/;

/** Every route file under app/api, keyed by its directory (relative to app/api). */
function findRouteFiles(dir: string = API_DIR, prefix = ''): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      for (const [key, files] of findRouteFiles(join(dir, entry.name), rel)) found.set(key, files);
    } else if (ROUTE_FILE_RE.test(entry.name)) {
      found.set(prefix, [...(found.get(prefix) ?? []), join(dir, entry.name)]);
    }
  }
  return found;
}

/** Imports each non-excluded route file; a file that fails to import is a problem, not a skip. */
async function loadRouteModules(): Promise<{ modules: Map<string, Record<string, unknown>>; problems: string[] }> {
  const modules = new Map<string, Record<string, unknown>>();
  const problems: string[] = [];
  for (const [dir, files] of findRouteFiles()) {
    if (Object.hasOwn(EXCLUDED, dir)) continue;
    if (files.length !== 1) {
      problems.push(`${dir}: ${files.length} route files, expected 1`);
      continue;
    }
    try {
      modules.set(dir, (await import(pathToFileURL(files[0]!).href)) as Record<string, unknown>);
    } catch (error) {
      problems.push(`${dir}: import failed: ${(error as Error).message.split('\n')[0]}`);
    }
  }
  return { modules, problems };
}

function expectedMethods(): Map<string, string[]> {
  const expected = new Map<string, string[]>();
  for (const row of ROWS) {
    expected.set(row.dir, [...new Set([...(expected.get(row.dir) ?? []), row.method])].sort());
  }
  return expected;
}

test('P18 discovery: every route file under app/api is a table directory or excluded, and exports exactly the table methods', async () => {
  const onDisk = [...findRouteFiles().keys()].sort();
  for (const name of Object.keys(EXCLUDED)) {
    assert.ok(onDisk.includes(name), `excluded route ${name} must still exist on disk`);
  }
  const expected = expectedMethods();
  assert.deepEqual(
    onDisk.filter((dir) => !Object.hasOwn(EXCLUDED, dir)),
    [...expected.keys()].sort(),
    'route directories on disk and in the table differ',
  );
  const { modules, problems } = await loadRouteModules();
  for (const [dir, mod] of modules) {
    const exported = Object.keys(mod).filter((name) => HTTP_METHODS.includes(name)).sort();
    if (exported.join(',') !== (expected.get(dir) ?? []).join(',')) {
      problems.push(`${dir}: exports [${exported.join(', ')}], table has [${(expected.get(dir) ?? []).join(', ')}]`);
    }
  }
  assert.deepEqual(problems, []);
});

// ---- in-memory storage ------------------------------------------------------

type World = { projects: Json[]; channels: Json[]; moves: Json[]; drafts: Json[]; tokens: Json[] };
let world: World = freshWorld();
let seq = 0;

function freshWorld(archived = false): World {
  return {
    projects: [
      { id: 'p-alpha', key: 'alpha', name: 'Alpha', note: null, packageVersion: null, imageHosts: [], status: archived ? 'archived' : 'active', archivedAt: archived ? '2026-03-03T00:00:00.000Z' : null },
      { id: 'p-beta', key: 'beta', name: 'Beta', note: null, packageVersion: null, imageHosts: [], status: 'active', archivedAt: null },
    ],
    channels: [
      { id: 'c-alpha-prod', projectId: 'p-alpha', name: 'production', policy: 'latest', releaseId: null, revision: 1 },
      { id: 'c-alpha-stg', projectId: 'p-alpha', name: 'staging', policy: 'pinned', releaseId: null, revision: 1 },
    ],
    moves: [],
    drafts: [],
    // S6 P5: one active token per project. The stored prefix and hash are fixed fakes, never a real token.
    tokens: [
      { id: 'dt-alpha-1', projectId: 'p-alpha', prefix: 'cmsd_alpha01', hash: 'a'.repeat(64), label: 'Alpha builder', channelName: null, createdById: 'm-owner', createdAt: '2026-12-01T00:00:00.000Z', lastUsedAt: null, lastPackage: null, revokedAt: null },
      { id: 'dt-beta-1', projectId: 'p-beta', prefix: 'cmsd_beta001', hash: 'b'.repeat(64), label: 'Beta builder', channelName: null, createdById: 'm-owner', createdAt: '2026-12-01T00:00:00.000Z', lastUsedAt: null, lastPackage: null, revokedAt: null },
    ],
  };
}

function pick(row: Json, select?: Record<string, boolean>): Json {
  if (select === undefined) return { ...row };
  return Object.fromEntries(Object.entries(select).filter(([, on]) => on).map(([field]) => [field, row[field]]));
}

function storage(auth: ReturnType<typeof createAuthTestDb>): StudioDb {
  type Where = { id?: string; key?: string | { gt: string }; status?: string; projectId?: string; revision?: number; projectKey?: string };
  const project = {
    async findUnique({ where, select }: { where: Where; select?: Record<string, boolean> }) {
      const row = world.projects.find((p) => (where.key !== undefined ? p.key === where.key : p.id === where.id));
      return row ? pick(row, select) : null;
    },
    async findMany({ where = {}, take, select }: { where?: Where & { id?: { in: string[] } }; take?: number; select?: Record<string, boolean> }) {
      const rows = world.projects
        .filter((p) => where.key === undefined || (typeof where.key === 'object' && String(p.key) > where.key.gt))
        .filter((p) => where.status === undefined || p.status === where.status)
        .filter((p) => where.id === undefined || where.id.in.includes(String(p.id)))
        .sort((a, b) => String(a.key).localeCompare(String(b.key)));
      return (take === undefined ? rows : rows.slice(0, take)).map((p) => pick(p, select));
    },
    async create({ data, select }: { data: Json; select?: Record<string, boolean> }) {
      seq += 1;
      const row = { id: `p-new-${seq}`, imageHosts: [], note: null, packageVersion: null, status: 'active', archivedAt: null, ...data };
      world.projects.push(row);
      return pick(row, select);
    },
    async update({ where, data, select }: { where: { id: string }; data: Json; select?: Record<string, boolean> }) {
      const row = world.projects.find((p) => p.id === where.id)!;
      Object.assign(row, data);
      return pick(row, select);
    },
  };
  const channel = {
    async findMany({ where, select }: { where: { projectId: string }; select?: Record<string, boolean> }) {
      return world.channels.filter((c) => c.projectId === where.projectId).map((c) => pick(c, select));
    },
    async create({ data }: { data: Json }) {
      seq += 1;
      world.channels.push({ id: `c-new-${seq}`, releaseId: null, ...data });
      return { id: `c-new-${seq}` };
    },
    async updateMany({ where, data }: { where: Where & { id: string }; data: Json }) {
      const hit = world.channels.filter(
        (c) => c.id === where.id && (where.projectId === undefined || c.projectId === where.projectId) && (where.revision === undefined || c.revision === where.revision),
      );
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
    async deleteMany({ where }: { where: { id: string; projectId: string } }) {
      const before = world.channels.length;
      world.channels = world.channels.filter((c) => !(c.id === where.id && c.projectId === where.projectId));
      return { count: before - world.channels.length };
    },
  };
  const draft = {
    // A read with no filter (the S5 P9a review's snapshot) returns every draft, as Prisma does.
    async findMany({
      where = {},
      select,
    }: {
      where?: { kind?: string; key?: string; scope?: { in: string[] } };
      select?: Record<string, boolean>;
    }) {
      const match = (d: Json) =>
        where.kind === undefined ||
        (d.kind === where.kind && d.key === where.key && (where.scope?.in ?? []).includes(String(d.scope)));
      return world.drafts.filter(match).map((d) => pick(d, select));
    },
    // S4 P9a: the shared save reads one row by its unique key, then creates it or compares and swaps by {id, revision}.
    async findUnique({ where, select }: { where: { kind_scope_key: { kind: string; scope: string; key: string } }; select?: Record<string, boolean> }) {
      const key = where.kind_scope_key;
      const row = world.drafts.find((d) => d.kind === key.kind && d.scope === key.scope && d.key === key.key);
      return row ? pick(row, select) : null;
    },
    async create({ data }: { data: Json }) {
      seq += 1;
      world.drafts.push({ id: `d-new-${seq}`, ...data });
      return { id: `d-new-${seq}` };
    },
    async updateMany({ where, data }: { where: { id: string; revision: number }; data: Json }) {
      const hit = world.drafts.filter((d) => d.id === where.id && d.revision === where.revision);
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
  };
  const channelMove = {
    async findMany({ where, select }: { where: { projectKey: string }; select?: Record<string, boolean> }) {
      return world.moves.filter((m) => m.projectKey === where.projectKey).map((m) => pick(m, select));
    },
    async create({ data }: { data: Json }) {
      world.moves.push({ ...data });
      return { id: `m-${world.moves.length}` };
    },
  };
  // S6 P5: the token list (plain read), the revoke lookup and the pinned revoke, and the active count of the cap.
  const deliveryToken = {
    async findMany({ where = {}, select }: { where?: { projectId?: string }; select?: Record<string, boolean> }) {
      return world.tokens.filter((t) => where.projectId === undefined || t.projectId === where.projectId).map((t) => pick(t, select));
    },
    async create({ data, select }: { data: Json; select?: Record<string, boolean> }) {
      seq += 1;
      const row = { id: `dt-new-${seq}`, channelName: null, lastUsedAt: null, lastPackage: null, revokedAt: null, createdAt: '2026-12-25T00:00:00.000Z', ...data };
      world.tokens.push(row);
      return pick(row, select);
    },
    async updateMany({ where, data }: { where: { id: string; projectId: string; revokedAt: null }; data: Json }) {
      const hit = world.tokens.filter((t) => t.id === where.id && t.projectId === where.projectId && t.revokedAt === null);
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
  };
  const countActiveDeliveryTokensForUpdate = async (projectId: string) =>
    world.tokens.filter((t) => t.projectId === projectId && t.revokedAt === null).length;
  const lockDeliveryToken = async (projectId: string, tokenId: string) => {
    const row = world.tokens.find((t) => t.id === tokenId && t.projectId === projectId);
    return row ? { id: String(row.id), revokedAt: (row.revokedAt as string | null) ?? null } : null;
  };
  const lockProject = async (key: string) => {
    const row = world.projects.find((p) => p.key === key);
    if (row === undefined) return null;
    return { project: { ...row }, channels: world.channels.filter((c) => c.projectId === row.id).map((c) => ({ ...c })) };
  };
  // The release store is empty (S5 P6): an empty head (no newest release) and no release row for any id.
  const lockReleaseHead = async () => ({ releaseId: null, seq: 0 });
  const lockReleaseById = async () => null;
  // S6 P7: the revision seed counts the stored history of the name; the matrix checks statuses, not Outbox rows.
  const countChannelHistoryForUpdate = async (projectKey: string, channelName: string) =>
    world.moves.filter((m) => m.projectKey === projectKey && m.channelName === channelName).length;
  const enqueueOutbox = async () => 0;
  // S6 P8: no webhook row exists in this world. The owner's GET reads none, and the matrix's webhook writes never reach
  // a row (a PUT without a url is refused before the write, and the test send stops at the missing row).
  const lockProjectWebhook = async () => null;
  const projectWebhook = { findUnique: async () => null, create: async () => null, updateMany: async () => ({ count: 0 }) };
  // S5 P9a: the owner's review reads with plain snapshot reads (no lock). The fake has no releases, so the head
  // is empty and the review reads the in-memory projects, channels and drafts.
  const reviewReads = {
    readReleaseHead: async () => ({ releaseId: null, seq: 0 }),
    readReleaseById: async () => null,
    readReleaseItems: async () => [],
    // S5 P10: the history reads see an empty release store (no page, no row).
    readReleasePage: async () => [],
    readReleaseRecord: async () => null,
  };
  // S5 P9b: the publish's locking reads over the same world. With the empty release store, only the projects, the latest
  // channels of active projects and the drafts are read; there is no idempotency key, so the replay lookup finds nothing.
  const publishReads = {
    lockReleaseByIdempotencyKey: async () => null,
    lockAllProjects: async () => world.projects.map((p) => ({ key: p.key, name: p.name, status: p.status, packageVersion: p.packageVersion })),
    lockLatestChannels: async () =>
      world.channels
        .filter((c) => c.policy === 'latest')
        .flatMap((c) => {
          const owner = world.projects.find((p) => p.id === c.projectId);
          return owner?.status === 'active' ? [{ projectKey: String(owner.key), channelName: String(c.name), releaseId: c.releaseId as string | null }] : [];
        }),
    lockAllDrafts: async () => world.drafts.map((d) => ({ ...d })),
  };
  const authTransaction = auth.$transaction.bind(auth);
  return Object.assign(auth, {
    project,
    channel,
    channelMove,
    draft,
    projectWebhook: { findUnique: projectWebhook.findUnique },
    // S6 P9: the owner's Outbox list reads no row in this world.
    outbox: { findMany: async () => [] },
    deliveryToken,
    $transaction: (fn: (tx: object) => Promise<unknown>, options?: { maxWait?: number; timeout?: number }) =>
      authTransaction((tx) =>
        fn(Object.assign(tx, { project, channel, channelMove, draft, deliveryToken, countActiveDeliveryTokensForUpdate, lockDeliveryToken, lockProject, lockReleaseHead, lockReleaseById, countChannelHistoryForUpdate, enqueueOutbox, lockProjectWebhook, projectWebhook, countRecentWebhookTestsForUpdate: async () => 0,...reviewReads, ...publishReads, lockDraft: (key: { kind: string; scope: string; key: string }) => draft.findUnique({ where: { kind_scope_key: key } }) })),
        options),
  }) as unknown as StudioDb;
}

// ---- matrix -----------------------------------------------------------------

function snapshot(auth: ReturnType<typeof createAuthTestDb>): string {
  return JSON.stringify({ world, audits: auth.__audits.length });
}

function requestFor(session: SeededSession | null, row: Row): Request {
  const headers =
    session === null
      ? new Headers({ host: 'localhost:3000', 'x-forwarded-proto': 'http', origin: HTTP_TEST_ORIGIN, 'content-type': 'application/json' })
      : actionHeaders(session.plain, session.csrf);
  for (const [name, value] of Object.entries(row.headers ?? {})) headers.set(name, value);
  const init = { method: row.method, headers, body: row.body === undefined ? undefined : JSON.stringify(row.body) };
  return asStudioRequest(`${HTTP_TEST_ORIGIN}${row.url}`, init) as never;
}

async function withMatrix(
  run: (ctx: { auth: ReturnType<typeof createAuthTestDb>; sessions: Record<Actor, SeededSession | null>; modules: Map<string, Record<string, unknown>> }) => Promise<void>,
) {
  // The routes read the real clock, so sessions are seeded live.
  const auth = createAuthTestDb(() => new Date());
  const sessions: Record<Actor, SeededSession | null> = {
    anonymous: null,
    unassigned: await seedSession(auth, new Date(), 'member'),
    viewer: await seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': 'viewer' } }),
    editor: await seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': 'editor' } }),
    owner: await seedSession(auth, new Date(), 'owner'),
    other: await seedSession(auth, new Date(), 'member', { projects: { 'p-beta': 'editor' } }),
  };
  const { modules, problems } = await loadRouteModules();
  assert.deepEqual(problems, [], 'every route file imports and matches the table');
  setSharedStudioDbForTests(storage(auth), DB_URL);
  try {
    await run({ auth, sessions, modules });
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

test('P18 control: an owner PATCH on the real route changes stored state, so an unchanged snapshot means a denial wrote nothing', async () => {
  await withMatrix(async ({ auth, sessions, modules }) => {
    world = freshWorld();
    const before = snapshot(auth);
    const row = ROWS.find((r) => r.method === 'PATCH' && r.dir === 'studio/projects/[key]')!;
    const handler = modules.get(row.dir)![row.method] as Handler;
    const response = await handler(requestFor(sessions.owner, row) as never, { params: Promise.resolve(row.params) });
    assert.equal(response.status, 200);
    assert.notEqual(snapshot(auth), before, 'the snapshot sees a real write');
    assert.equal(world.projects[0]!.name, 'Alpha two');
  });
});

test('P18 matrix: each (route, method) x actor has the literal status; a non-2xx answer writes nothing', async () => {
  await withMatrix(async ({ auth, sessions, modules }) => {
    const mismatches: string[] = [];
    for (const row of ROWS) {
      const handler = modules.get(row.dir)![row.method] as Handler;
      for (const [index, actor] of ACTORS.entries()) {
        world = freshWorld(row.archived === true);
        const before = snapshot(auth);
        const response = await handler(requestFor(sessions[actor], row) as never, { params: Promise.resolve(row.params) });
        const label = `${row.action} ${row.method} ${row.url} as ${actor}`;
        const body = (await response.json()) as { error?: { reason?: string } };
        if (response.status !== row.status[index]) {
          mismatches.push(`${label}: got ${response.status}, expected ${row.status[index]}`);
        }
        if (actor === 'owner' && row.ownerReason !== undefined && body.error?.reason !== row.ownerReason) {
          mismatches.push(`${label}: reason ${String(body.error?.reason)}, expected ${row.ownerReason}`);
        }
        if (!response.ok && snapshot(auth) !== before) {
          mismatches.push(`${label}: answered ${response.status} but wrote state`);
        }
      }
    }
    world = freshWorld();
    assert.deepEqual(mismatches, []);
  });
});

// S5 P9a: the owner's review is an authenticated JSON body, so it is no-store, and the review writes nothing.
test('S5 P9a review: the owner GET is no-store JSON with an empty release and nothing written', async () => {
  await withMatrix(async ({ auth, sessions, modules }) => {
    world = freshWorld();
    const before = snapshot(auth);
    const row = ROWS.find((r) => r.dir === 'studio/review')!;
    const handler = modules.get(row.dir)![row.method] as Handler;
    const response = await handler(requestFor(sessions.owner, row) as never, { params: Promise.resolve(row.params) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = (await response.json()) as { head: Json; changes: unknown[]; canPublish: boolean };
    assert.deepEqual(body.head, { seq: 0, releaseId: null });
    assert.deepEqual(body.changes, []);
    assert.equal(body.canPublish, false, 'no change means nothing to publish');
    assert.equal(snapshot(auth), before, 'the review writes no state');
    world = freshWorld();
  });
});

// S6 P5: the whole token is in the create answer, once. The list, the revoke answers and every audit row carry the
// prefix at most, never the token or its hash. A second revoke answers 200 and writes no audit row.
test('S6 P5 tokens: create is no-store with the token once; list, revoke and audit never carry the token or its hash', async () => {
  await withMatrix(async ({ auth, sessions, modules }) => {
    world = freshWorld();
    const createRow = ROWS.find((r) => r.dir === 'studio/projects/[key]/delivery-tokens' && r.method === 'POST' && r.status[4] === 201 && r.archived !== true)!;
    const create = modules.get(createRow.dir)!.POST as Handler;
    const created = await create(requestFor(sessions.owner, createRow) as never, { params: Promise.resolve(createRow.params) });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get('cache-control'), 'no-store');
    const made = (await created.json()) as { id: string; token: string; prefix: string; hash?: unknown; channelName: string };
    assert.match(made.token, /^cmsd_[0-9A-Za-z]{43}$/);
    assert.equal(made.prefix, made.token.slice(0, 12));
    assert.equal(made.hash, undefined, 'the create answer has no hash');
    assert.equal(made.channelName, 'staging');
    const storedHash = String(world.tokens.find((t) => t.id === made.id)?.hash);
    assert.match(storedHash, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(world.tokens).includes(made.token), 'the stored row holds no token');

    const listRow = ROWS.find((r) => r.dir === 'studio/projects/[key]/delivery-tokens' && r.method === 'GET')!;
    const list = modules.get(listRow.dir)!.GET as Handler;
    const listed = await list(requestFor(sessions.owner, listRow) as never, { params: Promise.resolve(listRow.params) });
    const listText = await listed.text();
    assert.equal(listed.headers.get('cache-control'), 'no-store');
    assert.ok(listText.includes(made.id), 'the list shows the new token by its id');
    assert.ok(!listText.includes(made.token) && !listText.includes(storedHash), 'the list never carries the token or its hash');

    const revokeRow = ROWS.find((r) => r.dir === 'studio/projects/[key]/delivery-tokens/[id]/revoke' && r.params.id === 'dt-alpha-1')!;
    const revoke = modules.get(revokeRow.dir)!.POST as Handler;
    const target = { ...revokeRow, url: `/api/studio/projects/alpha/delivery-tokens/${made.id}/revoke`, params: { key: 'alpha', id: made.id } };
    const first = await revoke(requestFor(sessions.owner, target) as never, { params: Promise.resolve(target.params) });
    const firstText = await first.text();
    assert.equal(first.status, 200);
    assert.ok(!firstText.includes(made.token) && !firstText.includes(storedHash), 'the revoke answer carries no token or hash');
    assert.notEqual(world.tokens.find((t) => t.id === made.id)?.revokedAt, null, 'the first revoke sets revokedAt');
    const auditsAfterFirst = auth.__audits.length;
    const second = await revoke(requestFor(sessions.owner, target) as never, { params: Promise.resolve(target.params) });
    assert.equal(second.status, 200, 'a second revoke of the same token answers 200');
    assert.equal(auth.__audits.length, auditsAfterFirst, 'a second revoke writes no audit row');

    const tokenAudits = auth.__audits.filter((row) => String(row.action).startsWith('delivery.token.'));
    assert.deepEqual(tokenAudits.map((row) => row.action), ['delivery.token.create', 'delivery.token.revoke']);
    assert.deepEqual(tokenAudits[0]!.meta, { operation: 'create', projectId: 'p-alpha' });
    const auditText = JSON.stringify(tokenAudits);
    assert.ok(!auditText.includes(made.token) && !auditText.includes(storedHash), 'audit rows carry no token or hash');
    world = freshWorld();
  });
});
