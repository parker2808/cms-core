import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { readPreviewView } from '../src/server/releases/preview-data.ts';
import {
  ALPHA_VIEWER,
  fakeDb,
  OWNER,
  SECRET_NOTE,
  standardWorld,
  UNASSIGNED,
  type World,
} from './release-read-fixtures.ts';

// S5 V2 (P8-R24, WF-8.3): the preview data for one project, read through the same visibility as the history and the
// tokens page. The leak test builds the draft rows that the release fixture does not carry (shared, alpha and beta
// drafts, each with a marker value), and checks which markers each viewer's data contains, in draft and release
// modes and in the shared-only view.

const SHARED_DRAFT_MARKER = '#303030';
const ALPHA_DRAFT_MARKER = '#0a0a0a';
const BETA_DRAFT_MARKER = '#7c7c7c';
const ALPHA_RELEASE_MARKER = '#bb0000';
const BETA_RELEASE_MARKER = '#202020';
// The standard release's shared item (DOC_S1) has the same value as the shared draft marker, by fixture design.
const SHARED_RELEASE_MARKER = SHARED_DRAFT_MARKER;

type DraftFixture = { scope: string; kind: string; key: string; doc: unknown; revision: number };

function draftsFixture(): DraftFixture[] {
  return [
    {
      scope: 'shared',
      kind: 'tokens',
      key: 'default',
      doc: { schemaVersion: 1, values: { 'builder-accent': { light: SHARED_DRAFT_MARKER } } },
      revision: 3,
    },
    {
      scope: 'alpha',
      kind: 'tokens',
      key: 'default',
      doc: { schemaVersion: 1, values: { 'builder-accent': { light: ALPHA_DRAFT_MARKER } } },
      revision: 2,
    },
    {
      scope: 'beta-kit',
      kind: 'tokens',
      key: 'default',
      doc: { schemaVersion: 1, values: { 'builder-muted': { light: BETA_DRAFT_MARKER } } },
      revision: 5,
    },
  ];
}

/** The fixture database plus the project and draft delegates the token reads use. Counts the draft and release reads. */
function previewDb(world: World, drafts: DraftFixture[], reads: { drafts: number }) {
  const db = fakeDb(world);
  return Object.assign(db, {
    project: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        const project = world.projects.find((row) => row.key === where.key);
        return project === undefined ? null : { id: project.id, key: project.key, name: project.key === 'beta-kit' ? 'Beta kit' : 'Alpha' };
      },
      findMany: async ({ where }: { where?: { id?: { in: string[] } } }) =>
        world.projects
          .filter((row) => where?.id === undefined || where.id.in.includes(row.id))
          .map((row) => ({ key: row.key })),
    },
    draft: {
      findMany: async ({ where }: { where: { kind: string; key: string; scope: { in: string[] } } }) => {
        reads.drafts += 1;
        return drafts
          .filter((row) => row.kind === where.kind && row.key === where.key && where.scope.in.includes(row.scope))
          .map((row) => ({ scope: row.scope, doc: row.doc, revision: row.revision }));
      },
    },
  });
}

function ctxFor(db: unknown, actor: AuthenticatedActor): ServiceCtx {
  return { db, actor, requestId: 'req-preview', clientIp: null, releases: null as never } as unknown as ServiceCtx;
}

function notFoundOf(error: unknown): boolean {
  return error instanceof StudioHandlerError && error.code === 'NOT_FOUND';
}

test('V2-D1: the owner sees each project’s draft and release, with the release of that project’s items', async () => {
  const reads = { drafts: 0 };
  const db = previewDb(standardWorld(), draftsFixture(), reads);
  const view = await readPreviewView(ctxFor(db, OWNER), { key: 'beta-kit', sharedOnly: false });
  assert.equal(view.projectKey, 'beta-kit');
  assert.equal(view.sharedOnly, false);
  assert.equal(view.draftRevision, 5);
  assert.equal(view.release?.seq, 2);
  assert.ok(view.draftCss?.includes(BETA_DRAFT_MARKER), 'draft mode carries the beta override');
  assert.ok(view.release?.css?.includes(BETA_RELEASE_MARKER), 'release mode carries the beta item');
  assert.equal(JSON.stringify(view).includes(SECRET_NOTE), false, 'no release notes in the preview data');
});

test('V2-D2: a viewer of alpha gets no beta draft or release value on the alpha project (draft and release)', async () => {
  const reads = { drafts: 0 };
  const db = previewDb(standardWorld(), draftsFixture(), reads);
  const view = await readPreviewView(ctxFor(db, ALPHA_VIEWER), { key: 'alpha', sharedOnly: false });
  assert.ok(view.draftCss?.includes(ALPHA_DRAFT_MARKER));
  assert.ok(view.release?.css?.includes(ALPHA_RELEASE_MARKER));
  for (const css of [view.draftCss, view.release?.css]) {
    assert.equal(css?.includes(BETA_DRAFT_MARKER), false, 'no beta draft value');
    assert.equal(css?.includes(BETA_RELEASE_MARKER), false, 'no beta release value');
  }
  assert.equal(JSON.stringify(view).includes(SECRET_NOTE), false);
});

test('V2-D3: a viewer of alpha asking for beta (draft or release) gets not found before any draft or release read', async () => {
  const reads = { drafts: 0 };
  const world = standardWorld();
  const db = previewDb(world, draftsFixture(), reads);
  await assert.rejects(readPreviewView(ctxFor(db, ALPHA_VIEWER), { key: 'beta-kit', sharedOnly: false }), notFoundOf);
  assert.equal(reads.drafts, 0, 'no draft row read');
  assert.deepEqual(world.pageCursors, [], 'no release page read');
});

test('V2-D4: the shared-only view of beta carries shared values only, for a viewer of alpha', async () => {
  const reads = { drafts: 0 };
  const db = previewDb(standardWorld(), draftsFixture(), reads);
  const view = await readPreviewView(ctxFor(db, ALPHA_VIEWER), { key: 'beta-kit', sharedOnly: true });
  assert.equal(view.sharedOnly, true);
  assert.ok(view.draftCss?.includes(SHARED_DRAFT_MARKER));
  assert.equal(view.draftCss?.includes(BETA_DRAFT_MARKER), false, 'no beta override in the shared-only draft');
  assert.equal(view.release?.css?.includes(BETA_RELEASE_MARKER), false, 'no beta item in the shared-only release');
  assert.ok(view.release?.css?.includes(SHARED_RELEASE_MARKER), 'the release carries its own shared item');
});

test('V2-D5: an unassigned member gets not found for a project and for the shared-only view', async () => {
  const reads = { drafts: 0 };
  const world = standardWorld();
  const db = previewDb(world, draftsFixture(), reads);
  await assert.rejects(readPreviewView(ctxFor(db, UNASSIGNED), { key: 'alpha', sharedOnly: false }), notFoundOf);
  await assert.rejects(readPreviewView(ctxFor(db, UNASSIGNED), { key: 'beta-kit', sharedOnly: true }), notFoundOf);
  assert.equal(reads.drafts, 0);
  assert.deepEqual(world.pageCursors, []);
});

test('V2-D6: an unknown project is not found for every actor, in both views', async () => {
  const db = previewDb(standardWorld(), draftsFixture(), { drafts: 0 });
  for (const actor of [OWNER, ALPHA_VIEWER, UNASSIGNED]) {
    for (const sharedOnly of [false, true]) {
      await assert.rejects(readPreviewView(ctxFor(db, actor), { key: 'no-such-project', sharedOnly }), notFoundOf);
    }
  }
});
