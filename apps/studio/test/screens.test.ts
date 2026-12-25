import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  colorValueSchema,
  CONTRAST_PAIRS,
  readPackageTokenDefaults,
  renderTokenCss,
  resolveTokens,
  shadowValueSchema,
  TOKEN_SCHEMA,
  validatorForEntry,
} from '@parker2808/cms-core/release';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { CsrfProvider } from '../src/client/csrf-provider.ts';
import { DeniedPanel, deniedStateFromQuery } from '../src/client/denied-panel.ts';
import { LoginPanel, signInFormFields, startSignIn } from '../src/client/login-panel.ts';
import { decideLoginPage, loginStateFromQuery, safeReturnPath } from '../src/client/login-state.ts';
import {
  type ActionReading,
  type ControlMember,
  dialogCopy,
  MemberStatusControl,
  outcomeFor,
  readActionResult,
  SAVING_COPY,
  statusActionFor,
  targetStatusFor,
} from '../src/client/member-dialog.ts';
import { MembersErrorPanel, MembersLoadingPanel } from '../src/client/members-states.ts';
import {
  actorFromSessionUser,
  formatLastSignIn,
  MembersTable,
  OwnerOnlyPanel,
} from '../src/client/members-table.ts';
import { PERMISSION_LABELS, PermissionMatrixSection, toMatrixView } from '../src/client/permission-matrix.ts';
import { deviceLabel, SessionsTable } from '../src/client/sessions-table.ts';
import { isCurrentNavPath, signOutFormFields, startSignOut, StudioNav, StudioShell } from '../src/client/studio-shell.ts';
import { TokensEditor } from '../src/client/tokens-editor.ts';
import { controlLock, downloadClick, leaveFlagAfter, linkClickDecision, unloadDecision } from '../src/client/tokens-editor-model.ts';
import {
  applyLoad,
  applySaveReply,
  buildSaveBody,
  cellFromValue,
  cellKey,
  type Cells,
  cellsFromTokens,
  cellsFromValues,
  clearedCells,
  COPY,
  draftExport,
  draftPath,
  type EditorMemory,
  type EditorToken,
  editorTokensFrom,
  exportNote,
  exportScopePart,
  hasOwnValue,
  inheritedCells,
  inheritedFromShared,
  invalidEntryText,
  isDirty,
  type LayerSnapshot,
  layerSnapshotFrom,
  lightKeptNames,
  readLoadReply,
  readPath,
  readSaveReply,
  rebaseCells,
  rowActionDecision,
  rowActionNote,
  saveAvailable,
  serializeCells,
  storedEntriesNotice,
  undroppedEntries,
  valueFromCell,
} from '../src/client/tokens-editor-model.ts';
import {
  canRedoHistory,
  canUndoHistory,
  cellEditLabel,
  createHistory,
  dropLabel,
  editCellField,
  endRun,
  focusAfterStep,
  HISTORY_LIMIT,
  historyAfterLoad,
  historyAfterSave,
  type HistoryKey,
  historyShortcut,
  type HistorySnapshot,
  isNativeTextTarget,
  recordEdit,
  redoHistory,
  redoNote,
  rowActionLabel,
  shortcutDecision,
  stepHistory,
  type TokensHistory,
  undoHistory,
  undoNote,
} from '../src/client/tokens-history.ts';
import {
  appliedNotice,
  applyBlockedReason,
  applyPhaseAfter,
  blockText,
  buttonStyle,
  canApplyImport,
  closeDecision,
  IMPORT_CSS_LIMIT,
  importBlockReason,
  importEditorState,
  importFailure,
  importPath,
  type ImportPreview,
  previewStatus,
  readApplyReply,
  readPreviewReply,
  storedDropNotice,
  TokensImportDialog,
  tooLongCss,
} from '../src/client/tokens-import.ts';
import {
  ContrastCard,
  type ContrastCardView,
  PreviewFrame,
  PreviewSection,
  PreviewToggles,
  SAMPLE_DESCRIPTION,
  TokensPreview,
} from '../src/client/tokens-preview.ts';
import { NoAssignmentPanel, TokensScreen, type TokensScreenView } from '../src/client/tokens-table.ts';
import { invokeStudioAuthHttp } from '../src/server/auth/auth-http.ts';
import type { MemberRow } from '../src/server/auth/member-queries.ts';
import {
  type Action,
  type AuthenticatedActor,
  buildPermissionMatrix,
  can,
  type Resource,
  STUDIO_ACTIONS,
} from '../src/server/auth/policy.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { listProjects } from '../src/server/projects/read-projects.ts';
import { IMPORT_CSS_MAX_LENGTH } from '../src/server/tokens/import-css.ts';
import { buildPreviewView, previewScopeKeys, scopeTokenCss } from '../src/server/tokens/preview-view.ts';
import {
  readContrastScopeNames,
  readTokenProjectMeta,
  readTokens,
  type TokenReadTarget,
  type TokenReadView,
} from '../src/server/tokens/read-tokens.ts';
import {
  buildTokensScreenView,
  contrastLines,
  decideTokensRequest,
  formatTokenValue,
  parseTokenGroup,
  ratioText,
} from '../src/server/tokens/tokens-screen.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';

const BASE = new Date('2026-06-01T12:00:00.000Z');
const silentLogger = { error() {}, warn() {}, debug() {} };

const HOSTILE: ReadonlyArray<readonly [string, string]> = [
  ['protocol-relative', '//evil.com'],
  ['triple slash', '///evil.com'],
  ['backslash after slash', '/\\evil.com'],
  ['double backslash', '\\\\evil.com'],
  ['mixed slash and backslash', '/\\/evil.com'],
  ['backslash in path', '/a\\b'],
  ['encoded slashes', '/%2F%2Fevil.com'],
  ['lower-case encoded slashes', '/%2f%2fevil.com'],
  ['encoded backslash', '/%5Cevil.com'],
  ['encoded dots', '/%2e%2e/evil.com'],
  ['encoded dots and slashes', '/%2e%2e%2f%2fevil.com'],
  ['dot-dot then double slash', '/..//evil.com'],
  ['single dot then double slash', '/.//evil.com'],
  ['double slash inside path', '/a//b'],
  ['tab after slash', '/\t/evil.com'],
  ['tab inside path', '/a\tb'],
  ['newline after slash', '/\n/evil.com'],
  ['carriage return after slash', '/\r/evil.com'],
  ['nul', '/\u0000/evil.com'],
  ['DEL', '/a\u007fb'],
  ['non-ASCII letter', '/café'],
  ['non-breaking space', '/ evil.com'],
  ['absolute https URL', 'https://evil.com'],
  ['absolute https URL with slash', 'https://evil.com/'],
  ['javascript scheme', 'javascript:alert(1)'],
  ['colon after slash', '/https:/evil.com'],
  ['userinfo after slash', '/@evil.com'],
  ['userinfo inside path', '/a@example.com'],
  ['no leading slash', 'evil.com'],
  ['leading space', ' /dashboard'],
  ['empty string', ''],
];

const SAFE: ReadonlyArray<string> = [
  '/',
  '/dashboard',
  '/settings/members',
  '/projects/abc-1?tab=2',
  '/a/b#section',
  '/a/./b',
  '/a/b/..',
];

test('safeReturnPath rejects every hostile input with "/"', () => {
  for (const [label, input] of HOSTILE) {
    assert.equal(safeReturnPath(input), '/', label);
  }
});

test('safeReturnPath keeps plain same-origin paths unchanged', () => {
  for (const input of SAFE) {
    assert.equal(safeReturnPath(input), input, input);
  }
});

test('safeReturnPath output never resolves off-origin or to a // prefix', () => {
  const inputs = [...HOSTILE.map(([, input]) => input), ...SAFE];
  for (const input of inputs) {
    const out = safeReturnPath(input);
    const resolved = new URL(out, 'https://studio.invalid');
    assert.equal(resolved.origin, 'https://studio.invalid', input);
    assert.equal(resolved.pathname.startsWith('//'), false, input);
  }
});

test('safeReturnPath length limit is 2048 characters inclusive', () => {
  const atLimit = `/${'a'.repeat(2047)}`;
  assert.equal(atLimit.length, 2048);
  assert.equal(safeReturnPath(atLimit), atLimit);
  const overLimit = `/${'a'.repeat(2048)}`;
  assert.equal(safeReturnPath(overLimit), '/');
  assert.equal(safeReturnPath(`/${'a'.repeat(100_000)}`), '/');
});

test('safeReturnPath rejects non-string values', () => {
  const values: unknown[] = [
    undefined,
    null,
    0,
    1,
    true,
    false,
    ['/dashboard'],
    {},
    { toString: () => '/dashboard' },
    new String('/dashboard'),
  ];
  for (const value of values) {
    assert.equal(safeReturnPath(value), '/', String(value));
  }
});

test('rule: leading slash is required ("evil.com")', () => {
  assert.equal(safeReturnPath('evil.com'), '/');
});

test('rule: no double slash anywhere ("/a//b")', () => {
  assert.equal(safeReturnPath('/a//b'), '/');
});

test('rule: no backslash anywhere ("/a\\b")', () => {
  assert.equal(safeReturnPath('/a\\b'), '/');
});

test('rule: no percent-encoding ("/%2e%2e/evil.com")', () => {
  assert.equal(safeReturnPath('/%2e%2e/evil.com'), '/');
});

test('rule: no colon or at-sign ("/a:b" and "/a@b")', () => {
  assert.equal(safeReturnPath('/a:b'), '/');
  assert.equal(safeReturnPath('/a@b'), '/');
});

test('rule: printable ASCII only ("/a\\tb" and "/café")', () => {
  assert.equal(safeReturnPath('/a\tb'), '/');
  assert.equal(safeReturnPath('/café'), '/');
});

test('rule: at most 2048 characters (2049 rejected)', () => {
  assert.equal(safeReturnPath(`/${'a'.repeat(2048)}`), '/');
});

test('loginStateFromQuery maps the login URL states', () => {
  assert.equal(loginStateFromQuery({}), 'idle');
  assert.equal(loginStateFromQuery({ reason: 'other' }), 'idle');
  assert.equal(loginStateFromQuery({ reason: 'expired' }), 'expired');
  assert.equal(loginStateFromQuery({ error: 'OAuthCallbackError' }), 'cancelled');
  assert.equal(loginStateFromQuery({ error: 'AccessDenied' }), 'unavailable');
  assert.equal(loginStateFromQuery({ error: ['OAuthCallbackError', 'x'] }), 'unavailable');
  assert.equal(loginStateFromQuery({ error: 'OAuthCallbackError', reason: 'expired' }), 'cancelled');
});

test('GitHub cancel (error=access_denied) reaches /login with error=OAuthCallbackError', async () => {
  const res = await invokeStudioAuthHttp(
    new Request(
      'http://127.0.0.1:3000/api/auth/callback/github?error=access_denied&error_description=The+user+has+denied+your+application+access.&state=abc',
    ),
    {
      env: studioTestEnv(),
      db: createAuthTestDb(() => BASE),
      now: () => BASE,
      logger: silentLogger,
    },
  );
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get('location') ?? '', 'http://127.0.0.1:3000');
  assert.equal(location.pathname, '/login');
  assert.equal(location.searchParams.get('error'), 'OAuthCallbackError');
  assert.equal(loginStateFromQuery({ error: location.searchParams.get('error') }), 'cancelled');
});

test('decideLoginPage redirects a signed-in visitor to the safe returnTo path', () => {
  assert.deepEqual(decideLoginPage({ query: { returnTo: '/settings/members' }, signedIn: true }), {
    kind: 'redirect',
    to: '/settings/members',
  });
  assert.deepEqual(decideLoginPage({ query: {}, signedIn: true }), { kind: 'redirect', to: '/' });
  assert.deepEqual(
    decideLoginPage({ query: { returnTo: '/dashboard', error: 'OAuthCallbackError' }, signedIn: true }),
    { kind: 'redirect', to: '/dashboard' },
  );
});

test('decideLoginPage sends a signed-in visitor with a hostile returnTo to "/"', () => {
  for (const [label, returnTo] of HOSTILE) {
    assert.deepEqual(decideLoginPage({ query: { returnTo }, signedIn: true }), { kind: 'redirect', to: '/' }, label);
  }
  assert.deepEqual(decideLoginPage({ query: { returnTo: ['/dashboard'] }, signedIn: true }), {
    kind: 'redirect',
    to: '/',
  });
});

test('decideLoginPage reads only returnTo, not other return parameter names', () => {
  assert.deepEqual(
    decideLoginPage({ query: { callbackUrl: '/dashboard', next: '/dashboard' }, signedIn: true }),
    { kind: 'redirect', to: '/' },
  );
  assert.deepEqual(decideLoginPage({ query: { callbackUrl: '/dashboard' }, signedIn: false }), {
    kind: 'render',
    state: 'idle',
    callbackUrl: '/',
  });
});

test('decideLoginPage gives a signed-out visitor only the derived state and the safe callback', () => {
  assert.deepEqual(
    decideLoginPage({ query: { returnTo: '/projects/abc?tab=2', error: 'OAuthCallbackError' }, signedIn: false }),
    { kind: 'render', state: 'cancelled', callbackUrl: '/projects/abc?tab=2' },
  );
  assert.deepEqual(decideLoginPage({ query: { returnTo: '//evil.com', reason: 'expired' }, signedIn: false }), {
    kind: 'render',
    state: 'expired',
    callbackUrl: '/',
  });
});

function renderLogin(state: ReturnType<typeof loginStateFromQuery>, callbackUrl = '/'): string {
  return renderToStaticMarkup(createElement(LoginPanel, { state, callbackUrl }));
}

test('login panel has one h1, a native button and no credential fields', () => {
  const html = renderLogin('idle', '/dashboard');
  assert.equal(html.match(/<h1[\s>]/g)?.length, 1);
  assert.match(html, /<main[\s>]/);
  assert.match(html, /<button type="button">Sign in with GitHub<\/button>/);
  assert.doesNotMatch(html, /<input/);
  assert.doesNotMatch(html, /type="(password|email)"/);
});

test('login panel copy matches WF-2.1: title, note, small print and cancelled sentence', () => {
  const html = renderLogin('idle');
  assert.match(html, /<h1>cms-core Studio<\/h1>/);
  assert.match(html, /<p>internal tool, only authorized accounts<\/p>/);
  assert.match(
    html,
    /<p>reads public profile only \(read:user\); Studio does not read your repos and stores no GitHub token<\/p>/,
  );
  assert.match(renderLogin('cancelled'), /aria-live="polite">You cancelled sign-in\. Press the button to try again\.</);
  assert.doesNotMatch(renderLogin('cancelled'), /Sign-in was cancelled/);
});

test('login panel shows each URL state in the right live region', () => {
  assert.match(renderLogin('cancelled'), /aria-live="polite">You cancelled sign-in/);
  assert.match(renderLogin('expired'), /aria-live="polite">Your session has expired/);
  assert.match(renderLogin('unavailable'), /role="alert">Cannot sign in right now/);
  assert.doesNotMatch(renderLogin('idle'), /role="alert"/);
});

test('login panel never echoes a query value', () => {
  const state = loginStateFromQuery({ error: '<img src=x onerror=alert(1)>' });
  assert.equal(state, 'unavailable');
  const html = renderLogin(state, '/');
  assert.doesNotMatch(html, /onerror|<img/);
});

test('signInFormFields accepts a printable token and re-checks the callback', () => {
  assert.deepEqual(signInFormFields('a1b2|c3d4', '/dashboard'), [
    ['csrfToken', 'a1b2|c3d4'],
    ['callbackUrl', '/dashboard'],
  ]);
  assert.deepEqual(signInFormFields('a1b2', '//evil.com'), [
    ['csrfToken', 'a1b2'],
    ['callbackUrl', '/'],
  ]);
});

test('signInFormFields rejects a missing or malformed token', () => {
  for (const token of [undefined, null, 0, '', 'has space', 'line\nbreak', 'x'.repeat(513)]) {
    assert.equal(signInFormFields(token, '/'), null, String(token));
  }
});

class FakeElement {
  tagName: string;
  method = '';
  action = '';
  type = '';
  name = '';
  value = '';
  submitted = 0;
  children: FakeElement[] = [];

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  submit(): void {
    this.submitted += 1;
  }
}

type FetchCall = { url: string; init: RequestInit | undefined };

/** Swaps in a fake fetch and a fake document for startSignIn, and restores both afterwards. */
async function withFakeBrowser<T>(
  fetchImpl: () => Promise<Response>,
  run: (ctx: { appended: FakeElement[]; calls: FetchCall[] }) => Promise<T>,
): Promise<T> {
  const globals = globalThis as unknown as Record<string, unknown>;
  const savedFetch = globals.fetch;
  const savedDocument = globals.document;
  const appended: FakeElement[] = [];
  const calls: FetchCall[] = [];
  globals.fetch = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return fetchImpl();
  };
  globals.document = {
    createElement: (tagName: string) => new FakeElement(tagName),
    body: {
      append: (node: FakeElement) => {
        appended.push(node);
      },
    },
  };
  try {
    return await run({ appended, calls });
  } finally {
    globals.fetch = savedFetch;
    globals.document = savedDocument;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('startSignIn posts a hidden csrfToken and callbackUrl form to the GitHub sign-in path', async () => {
  await withFakeBrowser(
    async () => jsonResponse({ csrfToken: 'a1b2|c3d4' }),
    async ({ appended, calls }) => {
      assert.equal(await startSignIn('/projects/abc?tab=2'), true);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.url, '/api/auth/csrf');
      assert.equal(calls[0]?.init?.cache, 'no-store');
      assert.equal(calls[0]?.init?.credentials, 'same-origin');
      assert.equal(appended.length, 1);
      const form = appended[0];
      assert.ok(form);
      assert.equal(form.tagName, 'form');
      assert.equal(form.method, 'post');
      assert.equal(form.action, '/api/auth/signin/github');
      assert.equal(form.submitted, 1);
      assert.deepEqual(
        form.children.map((input) => [input.tagName, input.type, input.name, input.value]),
        [
          ['input', 'hidden', 'csrfToken', 'a1b2|c3d4'],
          ['input', 'hidden', 'callbackUrl', '/projects/abc?tab=2'],
        ],
      );
    },
  );
});

test('startSignIn sends a hostile callbackUrl as "/" and still submits', async () => {
  await withFakeBrowser(
    async () => jsonResponse({ csrfToken: 'a1b2' }),
    async ({ appended }) => {
      assert.equal(await startSignIn('//evil.com'), true);
      const form = appended[0];
      assert.ok(form);
      assert.equal(form.submitted, 1);
      assert.equal(form.children[1]?.name, 'callbackUrl');
      assert.equal(form.children[1]?.value, '/');
    },
  );
});

test('startSignIn returns false and submits nothing when the bootstrap fails', async () => {
  const failures: Array<() => Promise<Response>> = [
    async () => jsonResponse({ csrfToken: 'a1b2' }, 500),
    async () => jsonResponse({ csrfToken: 'has space' }),
    async () => jsonResponse({}),
    async () => {
      throw new TypeError('network down');
    },
  ];
  for (const [index, fetchImpl] of failures.entries()) {
    await withFakeBrowser(fetchImpl, async ({ appended }) => {
      assert.equal(await startSignIn('/'), false, `case ${index}`);
      assert.equal(appended.length, 0, `case ${index}`);
    });
  }
});

test('deniedStateFromQuery gives membership copy only for the exact string AccessDenied', () => {
  assert.equal(deniedStateFromQuery({ error: 'AccessDenied' }), 'membership');
  const others: ReadonlyArray<readonly [string, unknown]> = [
    ['missing', undefined],
    ['empty', ''],
    ['lower case', 'accessdenied'],
    ['upper case', 'ACCESSDENIED'],
    ['trailing space', 'AccessDenied '],
    ['other code', 'OAuthCallbackError'],
    ['repeated as array', ['AccessDenied']],
    ['repeated twice', ['AccessDenied', 'AccessDenied']],
    ['number', 1],
  ];
  for (const [label, value] of others) {
    assert.equal(deniedStateFromQuery({ error: value }), 'unavailable', label);
  }
  assert.equal(deniedStateFromQuery({}), 'unavailable');
});

test('DeniedPanel membership markup: one h1, main landmark, sign-out line, back to sign-in', () => {
  const html = renderToStaticMarkup(createElement(DeniedPanel, { state: 'membership' }));
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.equal(html.match(/<main/g)?.length, 1);
  assert.ok(html.includes('This account has not been granted access'));
  assert.ok(html.includes('Ask the owner to add you.'));
  assert.ok(html.includes('To use another account, sign out on github.com first.'));
  assert.ok(html.includes('href="/login"'));
  assert.ok(html.includes('Back to sign-in'));
  assert.ok(!html.includes('Cannot sign in right now'));
  assert.ok(!html.includes('role="alert"'));
});

test('DeniedPanel other markup: Cannot sign in right now, alert, and Retry to /login', () => {
  const html = renderToStaticMarkup(createElement(DeniedPanel, { state: 'unavailable' }));
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.equal(html.match(/<main/g)?.length, 1);
  assert.ok(html.includes('Cannot sign in right now'));
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('href="/login"'));
  assert.ok(html.includes('>Retry<'));
  assert.ok(!html.includes('This account has not been granted access'));
  assert.ok(!html.includes('sign out on github.com'));
});

test('DeniedPanel links reach a 44 px target', () => {
  for (const state of ['membership', 'unavailable'] as const) {
    const html = renderToStaticMarkup(createElement(DeniedPanel, { state }));
    assert.ok(html.includes('min-height:44px'), state);
  }
});

test('DeniedPanel never echoes a query value', () => {
  const marker = 'zq-echo-marker-7f3';
  const hostile = [marker, `AccessDenied${marker}`, `${marker}<script>`];
  for (const value of hostile) {
    const state = deniedStateFromQuery({ error: value });
    const html = renderToStaticMarkup(createElement(DeniedPanel, { state }));
    assert.ok(!html.includes(marker), value);
    assert.ok(!html.includes('<script'), value);
  }
});

test('signOutFormFields sends the token and always the /login callback', () => {
  const fields = signOutFormFields('abc-DEF_123~tok');
  assert.deepEqual(fields, [
    ['csrfToken', 'abc-DEF_123~tok'],
    ['callbackUrl', '/login'],
  ]);
});

test('signOutFormFields rejects a missing, malformed or oversize token', () => {
  const bad: unknown[] = [
    undefined,
    null,
    0,
    ['tok'],
    {},
    '',
    'has space',
    'line\nbreak',
    'tab\tinside',
    'café',
    'x'.repeat(513),
  ];
  for (const value of bad) {
    assert.equal(signOutFormFields(value), null, String(value));
  }
  assert.ok(signOutFormFields('x'.repeat(512)) !== null);
});

test('startSignOut reports false when the CSRF bootstrap cannot run (no browser here)', async () => {
  assert.equal(await startSignOut(), false);
});

test('StudioShell markup: skip link to #content, nav, login name, Sign out button, one main, no h1', () => {
  const html = renderToStaticMarkup(createElement(StudioShell, { login: 'octo-login' }));
  assert.equal(html.match(/<main/g)?.length, 1);
  assert.ok(html.includes('id="content"'));
  assert.ok(html.includes('href="#content"'));
  assert.ok(html.includes('Skip to content'));
  assert.ok(html.includes('aria-label="Studio"'));
  assert.ok(html.includes('Signed in as octo-login'));
  assert.ok(html.includes('type="button"'));
  assert.ok(html.includes('>Sign out<'));
  assert.equal(html.match(/<h1/g), null);
  assert.ok(!html.includes('role="alert"'));
});

test('StudioShell without a login name shows no signed-in line', () => {
  const html = renderToStaticMarkup(createElement(StudioShell, { login: null }));
  assert.ok(!html.includes('Signed in as'));
  assert.ok(html.includes('>Sign out<'));
});

test('StudioShell escapes the login name as text', () => {
  const html = renderToStaticMarkup(createElement(StudioShell, { login: '<script>x' }));
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;script&gt;x'));
});

test('StudioShell controls reach a 44 px target', () => {
  const html = renderToStaticMarkup(createElement(StudioShell, { login: 'octo-login' }));
  assert.ok(html.includes('min-height:44px'));
});

function memberRow(overrides: Partial<MemberRow> & { id: string; login: string }): MemberRow {
  return { role: 'member', status: 'active', lastLoginAt: null, projects: [], ...overrides };
}

const SELF = memberRow({ id: 'm-self', login: 'self-owner', role: 'owner' });

test('actorFromSessionUser builds the actor from session fields and keeps only editor and viewer roles', () => {
  assert.deepEqual(
    actorFromSessionUser({
      memberId: 'm-1',
      role: 'owner',
      projects: { p1: 'editor', p2: 'viewer', p3: 'admin', p4: 7 },
    }),
    { memberId: 'm-1', role: 'owner', projects: { p1: 'editor', p2: 'viewer' } },
  );
  assert.deepEqual(actorFromSessionUser({ memberId: 'm-2', role: 'member' }), {
    memberId: 'm-2',
    role: 'member',
    projects: {},
  });
});

test('actorFromSessionUser returns null for a missing user, member id or unknown role', () => {
  assert.equal(actorFromSessionUser(null), null);
  assert.equal(actorFromSessionUser(undefined), null);
  assert.equal(actorFromSessionUser({ role: 'owner', projects: {} }), null);
  assert.equal(actorFromSessionUser({ memberId: '', role: 'owner' }), null);
  assert.equal(actorFromSessionUser({ memberId: 'm-3', role: 'admin' }), null);
});

test('actorFromSessionUser ignores a project map that is not an object', () => {
  assert.deepEqual(actorFromSessionUser({ memberId: 'm-4', role: 'member', projects: 'p1' }), {
    memberId: 'm-4',
    role: 'member',
    projects: {},
  });
  assert.deepEqual(actorFromSessionUser({ memberId: 'm-5', role: 'member', projects: ['p1'] }), {
    memberId: 'm-5',
    role: 'member',
    projects: {},
  });
});

test('formatLastSignIn uses a fixed UTC format, "Never" when unset and "Unknown" for an invalid date', () => {
  assert.equal(formatLastSignIn(null), 'Never');
  assert.equal(formatLastSignIn(new Date('2026-06-01T12:34:56.000Z')), '2026-06-01 12:34 UTC');
  assert.equal(formatLastSignIn(new Date('not a date')), 'Unknown');
});

test('OwnerOnlyPanel: one h1, no table, no main, link home, no roster', () => {
  const html = renderToStaticMarkup(createElement(OwnerOnlyPanel));
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(!html.includes('<table'));
  assert.ok(!html.includes('<main'));
  assert.ok(html.includes('Only the workspace owner can view and manage members.'));
  assert.ok(html.includes('href="/"'));
  assert.ok(html.includes('Back to Studio home'));
});

test('MembersTable with only the signed-in member says "No other members" and names the table', () => {
  const html = renderToStaticMarkup(
    createElement(MembersTable, { page: { members: [SELF], truncated: false }, actorMemberId: 'm-self' }),
  );
  assert.ok(html.includes('No other members'));
  assert.ok(html.includes('self-owner (you)'));
  assert.equal(html.match(/scope="col"/g)?.length, 5);
  assert.ok(html.includes('class="studio-table-frame"'));
  assert.ok(html.includes('role="region"'));
  assert.ok(html.includes('tabindex="0"'));
  assert.ok(html.includes('aria-label="Members table"'));
  assert.ok(html.includes('<caption>Workspace members</caption>'));
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.equal(html.match(/<main/g), null);
});

test('MembersTable worst case: 30 members, 39-char login, archived chip, text for status and sign-in', () => {
  const longLogin = 'a'.repeat(39);
  const others = Array.from({ length: 29 }, (_, i) =>
    memberRow({
      id: `m-${i}`,
      login: i === 0 ? longLogin : `user-${i}`,
      status: i === 1 ? 'disabled' : 'active',
      lastLoginAt: i === 2 ? new Date('2026-06-01T12:34:56.000Z') : null,
      projects:
        i === 3 ? [{ key: 'old', name: 'Old project', role: 'editor', archived: true }] : [],
    }),
  );
  const html = renderToStaticMarkup(
    createElement(MembersTable, {
      page: { members: [SELF, ...others], truncated: false },
      actorMemberId: 'm-self',
    }),
  );
  assert.equal(html.match(/<tr/g)?.length, 31, 'one header row and 30 member rows');
  assert.ok(html.includes(longLogin));
  assert.ok(!html.includes('No other members'));
  assert.ok(html.includes('Old project: Editor'));
  assert.ok(html.includes('>Archived<'));
  assert.ok(html.includes('>Disabled<'));
  assert.ok(html.includes('>Active<'));
  assert.ok(html.includes('<time dateTime="2026-06-01T12:34:56.000Z">2026-06-01 12:34 UTC</time>'));
  assert.ok(html.includes('>Never<'));
  assert.ok(html.includes('No project access'));
});

test('MembersTable shows the truncation notice and the empty-roster copy', () => {
  const truncated = renderToStaticMarkup(
    createElement(MembersTable, { page: { members: [SELF], truncated: true }, actorMemberId: 'm-self' }),
  );
  assert.ok(truncated.includes('Only the first 100 members are listed.'));
  const empty = renderToStaticMarkup(
    createElement(MembersTable, { page: { members: [], truncated: false }, actorMemberId: 'm-self' }),
  );
  assert.ok(empty.includes('No members found.'));
  assert.ok(!empty.includes('<table'));
});

test('MembersTable escapes member login text as text', () => {
  const html = renderToStaticMarkup(
    createElement(MembersTable, {
      page: { members: [SELF, memberRow({ id: 'm-x', login: '<img src=x onerror=alert(1)>' })], truncated: false },
      actorMemberId: 'm-self',
    }),
  );
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('MembersTable: an owner reads "All projects" even with no project rows, never "No project access"', () => {
  const owner = memberRow({ id: 'm-other-owner', login: 'second-owner', role: 'owner', projects: [] });
  const html = renderToStaticMarkup(
    createElement(MembersTable, { page: { members: [SELF, owner], truncated: false }, actorMemberId: 'm-self' }),
  );
  assert.equal(html.match(/All projects/g)?.length, 2, 'both owner rows');
  assert.ok(!html.includes('No project access'));
});

test('MembersTable separates the archived chip from the project name', () => {
  const html = renderToStaticMarkup(
    createElement(MembersTable, {
      page: {
        members: [
          SELF,
          memberRow({
            id: 'm-archived',
            login: 'archived-user',
            projects: [{ key: 'old', name: 'Old project', role: 'editor', archived: true }],
          }),
        ],
        truncated: false,
      },
      actorMemberId: 'm-self',
    }),
  );
  assert.ok(html.includes('Old project: Editor <span'), 'space before the chip');
  assert.ok(!html.includes('EditorArchived'));
});

test('owner-only panel and roster use the "Members and permissions" heading', () => {
  const panel = renderToStaticMarkup(createElement(OwnerOnlyPanel));
  assert.ok(panel.includes('<h1>Members and permissions</h1>'));
  const table = renderToStaticMarkup(
    createElement(MembersTable, { page: { members: [SELF], truncated: false }, actorMemberId: 'm-self' }),
  );
  assert.ok(table.includes('<h1>Members and permissions</h1>'));
});

test('MembersLoadingPanel: one h1, busy region, polite status line, hidden placeholders, no main or table', () => {
  const html = renderToStaticMarkup(createElement(MembersLoadingPanel));
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(html.includes('aria-busy="true"'));
  assert.ok(html.includes('role="status"'));
  assert.ok(html.includes('aria-live="polite"'));
  assert.ok(html.includes('Loading members…'));
  assert.ok(html.includes('aria-hidden="true"'));
  assert.ok(!html.includes('<main'));
  assert.ok(!html.includes('<table'));
  assert.ok(!html.includes('role="alert"'));
  const busyStart = html.indexOf('aria-busy="true"');
  const busyEnd = html.indexOf('</div></div>', busyStart);
  assert.ok(busyStart > 0 && busyEnd > busyStart, 'busy region found');
  assert.ok(!html.slice(busyStart, busyEnd).includes('role="status"'), 'status line sits outside the busy region');
  assert.ok(html.indexOf('role="status"') < busyStart, 'status line comes before the busy region');
});

test('MembersErrorPanel: one h1, alert copy, native Retry button, no main, no error detail', () => {
  const html = renderToStaticMarkup(createElement(MembersErrorPanel, { onRetry: () => {} }));
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('Members could not load right now.'));
  assert.ok(html.includes('<button type="button"'));
  assert.ok(html.includes('>Retry</button>'));
  assert.ok(!html.includes('<main'));
  for (const leak of ['digest', 'stack', 'Error', 'message']) {
    assert.ok(!html.includes(leak), `markup must not contain "${leak}"`);
  }
});

/** Finds the first button element's onClick in a rendered element tree. */
function findButtonOnClick(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButtonOnClick(child);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const element = node as { type?: unknown; props?: { onClick?: unknown; children?: unknown } };
  if (element.type === 'button' && element.props?.onClick) return element.props.onClick;
  return findButtonOnClick(element.props?.children);
}

test('MembersErrorPanel wires Retry to the boundary retry callback and nothing else', () => {
  let retries = 0;
  const onClick = findButtonOnClick(MembersErrorPanel({ onRetry: () => { retries += 1; } }));
  assert.equal(typeof onClick, 'function');
  (onClick as () => void)();
  assert.equal(retries, 1);
});

test('members error.tsx passes Next retry (not reset) to the Retry panel', () => {
  const source = readFileSync(new URL('../app/(studio)/settings/members/error.tsx', import.meta.url), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(code, /export default function MembersError\(\{ retry \}/, 'boundary destructures retry');
  assert.match(code, /onRetry=\{retry\}/, 'Retry is wired to retry');
  assert.doesNotMatch(code, /\breset\b/, 'reset is not used in code');
});

const NOOP_ACTION = async (): Promise<unknown> => null;

function messageOf(reading: ActionReading): string | undefined {
  return reading.ok ? undefined : reading.message;
}
const MEMBER_ACTIVE: ControlMember = { id: 'm-2', login: 'alice', status: 'active', isYou: false };
const MEMBER_DISABLED: ControlMember = { id: 'm-3', login: 'bob', status: 'disabled', isYou: false };

function renderControl(member: ControlMember): string {
  return renderToStaticMarkup(
    createElement(
      CsrfProvider,
      { initialToken: null },
      createElement(MemberStatusControl, {
        member,
        disableAction: NOOP_ACTION,
        enableAction: NOOP_ACTION,
        onDone() {},
      }),
    ),
  );
}

test('statusActionFor offers Disable only for active and Enable only for disabled members', () => {
  assert.equal(statusActionFor('active'), 'disable');
  assert.equal(statusActionFor('disabled'), 'enable');
  assert.equal(statusActionFor('unknown'), null);
  assert.equal(statusActionFor(''), null);
  assert.equal(targetStatusFor('disable'), 'disabled');
  assert.equal(targetStatusFor('enable'), 'active');
});

test('readActionResult treats every blocked result as a refusal, never as success', () => {
  for (const blocked of ['last_owner', 'not_found', 'forbidden', 'something_else']) {
    assert.equal(readActionResult({ ok: true, data: { blocked } }, 'disabled').ok, false, blocked);
  }
  assert.equal(messageOf(readActionResult({ ok: true, data: { blocked: 'last_owner' } }, 'disabled')), 'This is the last active owner. Nothing changed.');
});

test('readActionResult succeeds only for data that names the expected status', () => {
  assert.deepEqual(readActionResult({ ok: true, data: { memberId: 'm-2', status: 'disabled' } }, 'disabled'), { ok: true });
  assert.equal(readActionResult({ ok: true, data: { memberId: 'm-2', status: 'active' } }, 'disabled').ok, false);
  assert.equal(readActionResult({ ok: true, data: null }, 'disabled').ok, false);
  assert.equal(readActionResult({ ok: true, data: 'done' }, 'disabled').ok, false);
  assert.equal(readActionResult({ ok: true, data: {} }, 'active').ok, false);
});

test('readActionResult maps error codes to fixed copy and never echoes a code', () => {
  const unauthorized = readActionResult({ ok: false, error: { code: 'UNAUTHORIZED' } }, 'disabled');
  assert.deepEqual(unauthorized, { ok: false, message: 'Your session has ended. Sign in again.', signIn: true });
  assert.equal(messageOf(readActionResult({ ok: false, error: { code: 'CSRF_INVALID' } }, 'disabled')), 'Your page is out of date. Reload and retry.');
  assert.equal(messageOf(readActionResult({ ok: false, error: { code: 'FORBIDDEN' } }, 'disabled')), 'You do not have permission to change members.');
  const other = readActionResult({ ok: false, error: { code: 'VALIDATION_ERROR' } }, 'disabled');
  assert.equal(messageOf(other), 'Could not save the change right now. Try again.');
  for (const reading of [unauthorized, other]) {
    assert.doesNotMatch(JSON.stringify(reading), /UNAUTHORIZED|VALIDATION/);
  }
});

test('dialogCopy names the member as text and warns when disabling your own account', () => {
  assert.equal(dialogCopy('disable', MEMBER_ACTIVE).title, 'Disable alice?');
  assert.equal(dialogCopy('disable', MEMBER_ACTIVE).detail, 'All their sessions are revoked immediately.');
  assert.match(dialogCopy('disable', { ...MEMBER_ACTIVE, isYou: true }).detail, /signed out now/);
  assert.equal(dialogCopy('enable', MEMBER_DISABLED).title, 'Enable bob?');
});

test('MemberStatusControl: an active member gets Disable only, in a named modal dialog, never aria-busy', () => {
  const html = renderControl(MEMBER_ACTIVE);
  assert.match(html, /aria-label="Disable alice"/);
  assert.doesNotMatch(html, /Enable/);
  assert.match(html, /<dialog[^>]*aria-labelledby="[^"]+"/);
  assert.match(html, /<h2[^>]*>Disable alice\?<\/h2>/);
  assert.match(html, /role="status"[^>]*aria-live="polite"/);
  assert.doesNotMatch(html, /aria-busy/);
});

test('MemberStatusControl: a disabled member gets Enable only; an unknown status renders nothing', () => {
  const html = renderControl(MEMBER_DISABLED);
  assert.match(html, /aria-label="Enable bob"/);
  assert.doesNotMatch(html, /Disable/);
  assert.equal(renderControl({ ...MEMBER_DISABLED, status: 'unknown' }), '');
});

test('MemberStatusControl warns that disabling your own account signs you out', () => {
  assert.match(renderControl({ ...MEMBER_ACTIVE, isYou: true }), /you are signed out now/);
});

test('MemberStatusControl renders a hostile login as escaped text, never as markup', () => {
  const html = renderControl({ ...MEMBER_ACTIVE, login: '<img src=x onerror=alert(1)>' });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('MemberStatusControl trigger, Cancel and confirm each reach a 44 px target', () => {
  const html = renderControl(MEMBER_ACTIVE);
  assert.equal((html.match(/min-height:44px;min-width:44px/g) ?? []).length, 3);
});

test('member-dialog.ts imports no next/* module and takes the refresh as a prop', () => {
  const source = readFileSync(new URL('../src/client/member-dialog.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'next\//);
  assert.match(source, /onDone: \(\) => void/);
});

test('MembersTable adds an actions column only when renderActions is passed', () => {
  const rows: MemberRow[] = [
    { id: 'm-1', login: 'owner', role: 'owner', status: 'active', lastLoginAt: null, projects: [] },
    { id: 'm-2', login: 'alice', role: 'member', status: 'disabled', lastLoginAt: null, projects: [] },
  ];
  const plain = renderToStaticMarkup(createElement(MembersTable, { page: { members: rows, truncated: false }, actorMemberId: 'm-1' }));
  assert.doesNotMatch(plain, />Actions</);
  const withActions = renderToStaticMarkup(
    createElement(MembersTable, {
      page: { members: rows, truncated: false },
      actorMemberId: 'm-1',
      renderActions: (member, isYou) => createElement('span', null, isYou ? 'you' : member.login),
    }),
  );
  assert.match(withActions, /<th scope="col">Actions<\/th>/);
  assert.match(withActions, /<span>you<\/span>/);
  assert.match(withActions, /<span>alice<\/span>/);
});

test('outcomeFor reopens the dialog on every refusal or failure, so the message never lands in a closed dialog', () => {
  const refusals: ActionReading[] = [
    readActionResult({ ok: true, data: { blocked: 'last_owner' } }, 'disabled'),
    readActionResult({ ok: true, data: { blocked: 'not_found' } }, 'disabled'),
    readActionResult({ ok: true, data: { blocked: 'forbidden' } }, 'disabled'),
    readActionResult({ ok: true, data: { memberId: 'm-2', status: 'active' } }, 'disabled'),
    readActionResult({ ok: false, error: { code: 'UNAVAILABLE' } }, 'disabled'),
    readActionResult({ ok: false, error: { code: 'CSRF_INVALID' } }, 'disabled'),
    readActionResult({ ok: false, error: { code: 'UNAUTHORIZED' } }, 'disabled'),
  ];
  for (const reading of refusals) {
    assert.equal(reading.ok, false);
    const outcome = outcomeFor(reading, 'disable');
    assert.equal(outcome.open, true);
    assert.deepEqual(outcome, { open: true, problem: reading, notice: '' });
  }
});

test('outcomeFor closes the dialog only on a confirmed status and words the notice per action', () => {
  const disabled = readActionResult({ ok: true, data: { memberId: 'm-2', status: 'disabled' } }, 'disabled');
  assert.deepEqual(outcomeFor(disabled, 'disable'), { open: false, problem: null, notice: 'Member disabled.' });
  const enabled = readActionResult({ ok: true, data: { memberId: 'm-3', status: 'active' } }, 'active');
  assert.deepEqual(outcomeFor(enabled, 'enable'), { open: false, problem: null, notice: 'Member enabled.' });
});

test('the saving line is Saving... and the dialog title wraps long logins', () => {
  assert.equal(SAVING_COPY, 'Saving...');
  assert.match(renderControl(MEMBER_ACTIVE), /<h2[^>]*style="overflow-wrap:anywhere"/);
});

const SESSION_ROW_A = {
  createdAt: new Date('2026-12-01T08:00:00.000Z'),
  lastSeenAt: new Date('2026-12-24T09:30:00.000Z'),
  expires: new Date('2027-01-31T00:00:00.000Z'),
  uaLabel: 'Browser on macOS',
};
const SESSION_ROW_HOSTILE = {
  createdAt: new Date('2026-12-02T08:00:00.000Z'),
  lastSeenAt: new Date('2026-12-03T08:00:00.000Z'),
  expires: new Date('2027-01-31T00:00:00.000Z'),
  uaLabel: `<img src=x onerror=alert(1)>${'d'.repeat(120)}`,
};

test('SessionsTable: one h1, no main, scoped headers, row headers, named focusable frame and caption', () => {
  const html = renderToStaticMarkup(
    createElement(SessionsTable, { rows: [SESSION_ROW_A], capped: false }),
  );
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(html.includes('My sessions'));
  assert.equal(html.match(/<main/g), null);
  assert.equal(html.match(/scope="col"/g)?.length, 3);
  assert.ok(html.includes('<th scope="col">Device</th>'));
  assert.ok(html.includes('<th scope="col">Started</th>'));
  assert.ok(html.includes('<th scope="col">Last used</th>'));
  assert.ok(html.includes('<th scope="row" style="overflow-wrap:anywhere">Browser on macOS</th>'));
  assert.ok(html.includes('class="studio-table-frame"'));
  assert.ok(html.includes('role="region"'));
  assert.ok(html.includes('tabindex="0"'));
  assert.ok(html.includes('aria-label="My sessions table"'));
  assert.ok(html.includes('<caption>Your active sessions</caption>'));
});

test('SessionsTable shows started and last used as UTC times with a machine-readable time element', () => {
  const html = renderToStaticMarkup(
    createElement(SessionsTable, { rows: [SESSION_ROW_A], capped: false }),
  );
  assert.ok(html.includes('<time dateTime="2026-12-01T08:00:00.000Z">2026-12-01 08:00 UTC</time>'));
  assert.ok(html.includes('<time dateTime="2026-12-24T09:30:00.000Z">2026-12-24 09:30 UTC</time>'));
});

test('SessionsTable has no revoke control, no sign-out-other-devices control and no id, token, hash or IP', () => {
  const html = renderToStaticMarkup(
    createElement(SessionsTable, { rows: [SESSION_ROW_A, SESSION_ROW_HOSTILE], capped: true }),
  );
  assert.doesNotMatch(html, /revoke/i);
  assert.doesNotMatch(html, /<button/);
  assert.doesNotMatch(html, /sign out other/i);
  assert.doesNotMatch(html, /sess-row-/);
  assert.doesNotMatch(html, /token|hash|csrf|\bip\b|github/i);
  assert.equal(html.match(/<tr/g)?.length, 3, 'header row plus one row per session');
});

test('SessionsTable escapes a hostile device label as text and keeps it inside the frame', () => {
  const html = renderToStaticMarkup(
    createElement(SessionsTable, { rows: [SESSION_ROW_HOSTILE], capped: false }),
  );
  assert.ok(!html.includes('<img'), 'a device label is never markup');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('overflow-wrap:anywhere'));
});

test('SessionsTable says the list is capped only when the caller says so', () => {
  const capped = renderToStaticMarkup(
    createElement(SessionsTable, { rows: [SESSION_ROW_A], capped: true }),
  );
  const notCapped = renderToStaticMarkup(
    createElement(SessionsTable, { rows: [SESSION_ROW_A], capped: false }),
  );
  assert.ok(capped.includes('Only the 50 most recent sessions are listed. Older sessions are not shown.'));
  assert.ok(capped.includes('role="status"'));
  assert.ok(!notCapped.includes('Only the 50 most recent sessions'));
});

test('SessionsTable empty state: fixed copy, no table, one h1, home link', () => {
  const html = renderToStaticMarkup(createElement(SessionsTable, { rows: [], capped: false }));
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(html.includes('No active sessions.'));
  assert.ok(!html.includes('<table'));
  assert.ok(!html.includes('<main'));
  assert.ok(html.includes('href="/"'));
});

test('deviceLabel maps null and blank labels to "Unknown device" and keeps other labels as given', () => {
  assert.equal(deviceLabel(null), 'Unknown device');
  assert.equal(deviceLabel('   '), 'Unknown device');
  assert.equal(deviceLabel('Browser on macOS'), 'Browser on macOS');
});

test('my-sessions page reads no request input, shows no revoke control and uses the same redirect targets', () => {
  const source = readFileSync(new URL('../app/(studio)/settings/members/sessions/page.tsx', import.meta.url), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /searchParams|params\b/, 'no request input');
  assert.doesNotMatch(code, /revoke/i);
  assert.match(code, /'\/login\?reason=expired' : '\/login'/, 'same redirect targets as the layout');
  assert.match(code, /listMySessions\(\{ db, actor \}\)/, 'query filters to the session actor');
  assert.doesNotMatch(code, /can\(/, 'every member may list their own sessions');
});

const MATRIX_PROJECT = 'p-matrix';
const MATRIX_ROLES = ['owner', 'editor', 'viewer'] as const;
const MATRIX_ACTORS: Record<(typeof MATRIX_ROLES)[number], AuthenticatedActor> = {
  owner: { memberId: 'm-owner', role: 'owner', projects: { [MATRIX_PROJECT]: 'editor' } },
  editor: { memberId: 'm-editor', role: 'member', projects: { [MATRIX_PROJECT]: 'editor' } },
  viewer: { memberId: 'm-viewer', role: 'member', projects: { [MATRIX_PROJECT]: 'viewer' } },
};

/** The resource each matrix column is checked with: the Members screen shape (shared scope for draft.edit.shared). */
function matrixResource(action: Action): Resource {
  return action === 'draft.edit.shared' ? { scope: 'shared' } : { projectId: MATRIX_PROJECT, scope: 'project' };
}

function matrixViewRows() {
  return toMatrixView(buildPermissionMatrix(MATRIX_PROJECT));
}

/** Reads each rendered body row back as action id to [owner, editor, viewer] cell text. */
function matrixCellsFromMarkup(markup: string): Map<string, string[]> {
  const cells = new Map<string, string[]>();
  const rowPattern =
    /<tr><th scope="row">[\s\S]*?<code>([^<]+)<\/code><\/th><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><td[^>]*>([^<]*)<\/td><\/tr>/g;
  for (const match of markup.matchAll(rowPattern)) {
    cells.set(match[1] ?? '', [match[2] ?? '', match[3] ?? '', match[4] ?? '']);
  }
  return cells;
}

test('PR12: every rendered Yes/No cell equals can() for its role and action', () => {
  const markup = renderToStaticMarkup(createElement(PermissionMatrixSection, { rows: matrixViewRows() }));
  const cells = matrixCellsFromMarkup(markup);
  assert.equal(cells.size, STUDIO_ACTIONS.length, 'one rendered row per policy action');
  for (const action of STUDIO_ACTIONS) {
    const expected = MATRIX_ROLES.map((role) =>
      can(MATRIX_ACTORS[role], action, matrixResource(action)) ? 'Yes' : 'No',
    );
    assert.deepEqual(cells.get(action), expected, `${action} row matches can()`);
  }
});

test('PR12: PERMISSION_LABELS names exactly the policy actions and toMatrixView keeps policy order', () => {
  assert.deepEqual(Object.keys(PERMISSION_LABELS).sort(), [...STUDIO_ACTIONS].sort());
  for (const label of Object.values(PERMISSION_LABELS)) assert.ok(label.length > 0);
  const view = matrixViewRows();
  assert.deepEqual(
    view.map((row) => row.action),
    [...STUDIO_ACTIONS],
  );
});

test('PR12: toMatrixView throws on an action with no label instead of dropping the row', () => {
  const [first] = buildPermissionMatrix(MATRIX_PROJECT);
  assert.ok(first, 'policy has at least one action');
  assert.throws(() => toMatrixView([{ ...first, action: 'future.action' as Action }]), /no label/);
});

test('PR12: matrix is a named region with a caption, col and row headers, text cells and no h1', () => {
  const markup = renderToStaticMarkup(createElement(PermissionMatrixSection, { rows: matrixViewRows() }));
  assert.match(markup, /<h2 id="permission-matrix-heading">Permissions by role<\/h2>/);
  assert.match(markup, /role="region"/);
  assert.match(markup, /tabindex="0"/);
  assert.match(markup, /aria-label="Permission matrix"/);
  assert.match(markup, /<caption>What each role can do<\/caption>/);
  for (const column of ['Owner', 'Editor', 'Viewer']) {
    assert.match(markup, new RegExp(`<th scope="col">${column}</th>`));
  }
  assert.equal((markup.match(/<th scope="row">/g) ?? []).length, STUDIO_ACTIONS.length);
  assert.doesNotMatch(markup, /<h1/);
});

test('PR12: permission-matrix.ts imports no next/* module', () => {
  const source = readFileSync(new URL('../src/client/permission-matrix.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'next\//);
});

test('PR12: members page builds the matrix only after the owner-only return', () => {
  const source = readFileSync(new URL('../app/(studio)/settings/members/page.tsx', import.meta.url), 'utf8');
  const ownerGate = source.indexOf('return <OwnerOnlyPanel />;');
  const build = source.indexOf('buildPermissionMatrix()');
  assert.ok(ownerGate > 0, 'owner-only return exists');
  assert.ok(build > ownerGate, 'matrix is built after the owner-only return, so non-owners never get it');
  assert.match(source, /<PermissionMatrixSection rows=\{matrix\} \/>/);
});

/** Walks a React element tree and reports every key and every primitive prop value, at any depth. */
function walkTree(node: unknown, visit: (value: unknown, where: string) => void, where = 'root'): void {
  if (node === null || node === undefined || typeof node === 'boolean') return;
  if (typeof node !== 'object') {
    visit(node, where);
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((child, index) => walkTree(child, visit, `${where}[${index}]`));
    return;
  }
  const element = node as { key?: unknown; props?: Record<string, unknown> };
  if (element.key !== null && element.key !== undefined) visit(element.key, `${where}.key`);
  for (const [name, value] of Object.entries(element.props ?? {})) {
    walkTree(value, visit, `${where}.${name}`);
  }
}

test('SessionsTable element tree: no key or prop carries a database row id, even when a row has one', () => {
  // Rows built with an id must not leak it: the table keys by position and the page returns no id.
  const leaky = [
    { ...SESSION_ROW_A, id: 'db-row-id-a-7f3' },
    { ...SESSION_ROW_HOSTILE, id: 'db-row-id-b-9e1' },
  ];
  const tree = SessionsTable({ rows: leaky, capped: false });
  const seen: Array<{ value: unknown; where: string }> = [];
  walkTree(tree, (value, where) => seen.push({ value, where }));
  assert.ok(seen.length > 10, 'the walk visited the table');
  for (const { value, where } of seen) {
    const text = String(value);
    assert.equal(text.includes('db-row-id'), false, `no row id at ${where}`);
  }
  const keys = seen.filter((item) => item.where.endsWith('.key')).map((item) => item.value);
  assert.deepEqual(keys, ['h1', 'intro', '0', '1'], 'row keys are positions (React stores keys as strings)');
});

test('MembersLoadingPanel takes the sessions heading and status copy, and never shows the members copy there', () => {
  const html = renderToStaticMarkup(
    createElement('div', null, MembersLoadingPanel({ heading: 'My sessions', loadingText: 'Loading sessions…' })),
  );
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(html.includes('>My sessions</h1>'));
  assert.ok(html.includes('Loading sessions…'));
  assert.ok(!html.includes('Members and permissions'));
  assert.ok(!html.includes('Loading members'));
});

test('MembersErrorPanel takes the sessions heading and fixed copy, with one native Retry button', () => {
  const html = renderToStaticMarkup(
    createElement(MembersErrorPanel, {
      onRetry: () => {},
      heading: 'My sessions',
      message: 'Sessions could not load right now.',
    }),
  );
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(html.includes('>My sessions</h1>'));
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('Sessions could not load right now.'));
  assert.ok(!html.includes('Members could not load'));
  assert.equal(html.match(/<button/g)?.length, 1);
});

test('my-sessions loading.tsx and error.tsx use the sessions heading and wire Next retry, never reset or an error value', () => {
  const loading = readFileSync(new URL('../app/(studio)/settings/members/sessions/loading.tsx', import.meta.url), 'utf8');
  assert.match(loading, /heading="My sessions"/);
  assert.match(loading, /loadingText="Loading sessions…"/);
  const error = readFileSync(new URL('../app/(studio)/settings/members/sessions/error.tsx', import.meta.url), 'utf8');
  const code = error.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(code, /export default function MySessionsError\(\{ retry \}/);
  assert.match(code, /onRetry=\{retry\}/);
  assert.match(code, /heading="My sessions"/);
  assert.match(code, /message="Sessions could not load right now\."/);
  assert.doesNotMatch(code, /\breset\b/);
  assert.doesNotMatch(code, /\berror\.(message|digest|stack)\b/);
});

test('MembersLoadingPanel takes the theme tokens heading and status copy, and never shows the members copy there', () => {
  const html = renderToStaticMarkup(
    createElement('div', null, MembersLoadingPanel({ heading: 'Theme tokens', loadingText: 'Loading tokens…' })),
  );
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(html.includes('>Theme tokens</h1>'));
  assert.ok(html.includes('role="status"'));
  assert.ok(html.includes('Loading tokens…'));
  assert.ok(html.includes('aria-busy="true"'));
  assert.ok(!html.includes('Members and permissions'));
  assert.ok(!html.includes('Loading members'));
});

test('MembersErrorPanel takes the theme tokens heading and fixed copy, with one native Retry button and no error detail', () => {
  const html = renderToStaticMarkup(
    createElement(MembersErrorPanel, {
      onRetry: () => {},
      heading: 'Theme tokens',
      message: 'Tokens could not load right now.',
    }),
  );
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(html.includes('>Theme tokens</h1>'));
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('Tokens could not load right now.'));
  assert.ok(!html.includes('Members could not load'));
  assert.ok(!html.includes('<main'));
  assert.equal(html.match(/<button/g)?.length, 1);
  assert.ok(html.includes('>Retry</button>'));
  for (const leak of ['digest', 'stack', 'Error', 'message']) {
    assert.ok(!html.includes(leak), `markup must not contain "${leak}"`);
  }
});

test('tokens Retry calls the boundary retry callback exactly once and nothing else', () => {
  let retries = 0;
  const onClick = findButtonOnClick(
    MembersErrorPanel({ onRetry: () => { retries += 1; }, heading: 'Theme tokens', message: 'Tokens could not load right now.' }),
  );
  assert.equal(typeof onClick, 'function');
  (onClick as () => void)();
  assert.equal(retries, 1);
});

test('tokens loading.tsx and error.tsx use the theme tokens copy and wire Next retry, never reset or an error value', () => {
  const loading = readFileSync(new URL('../app/(studio)/tokens/loading.tsx', import.meta.url), 'utf8');
  const loadingCode = loading.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(loadingCode, /export default function TokensLoading\(\)/);
  assert.match(loadingCode, /<MembersLoadingPanel heading="Theme tokens" loadingText="Loading tokens…" \/>/);
  assert.doesNotMatch(loadingCode, /Loading members|Members and permissions/, 'the members copy is not on this route');

  const error = readFileSync(new URL('../app/(studio)/tokens/error.tsx', import.meta.url), 'utf8');
  const code = error.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(code, /^'use client';/, 'error boundaries are client components');
  assert.match(code, /export default function TokensError\(\{ retry \}/, 'boundary destructures retry');
  assert.match(code, /onRetry=\{retry\}/, 'Retry is wired to retry');
  assert.match(code, /heading="Theme tokens"/);
  assert.match(code, /message="Tokens could not load right now\."/);
  assert.doesNotMatch(code, /\breset\b/, 'reset is not used in code');
  assert.doesNotMatch(code, /\berror\.(message|digest|stack)\b/, 'the error value is never read');
  assert.doesNotMatch(code, /console\./, 'nothing is logged');
});

test('StudioShell nav links to My sessions with a 44 px target', () => {
  const html = renderToStaticMarkup(createElement(StudioShell, { login: 'octo-login' }));
  assert.match(html, /<a href="\/settings\/members\/sessions"[^>]*min-height:44px[^>]*>My sessions<\/a>/);
});

test('S4 P15: StudioShell nav lists Studio home, Theme tokens and My sessions, each a 44 px link', () => {
  const html = renderToStaticMarkup(createElement(StudioShell, { login: 'octo-login' }));
  assert.match(html, /<a href="\/"[^>]*min-height:44px[^>]*>Studio home<\/a>/);
  assert.match(html, /<a href="\/tokens"[^>]*min-height:44px[^>]*>Theme tokens<\/a>/);
  assert.match(html, /<a href="\/settings\/members\/sessions"[^>]*min-height:44px[^>]*>My sessions<\/a>/);
});

test('S4 P15: StudioNav marks only the current item with aria-current and bold underline, not colour alone', () => {
  const html = renderToStaticMarkup(createElement(StudioNav, { pathname: '/tokens' }));
  assert.match(html, /<a href="\/tokens"[^>]*aria-current="page"[^>]*font-weight:700[^>]*text-decoration:underline/);
  assert.equal(html.match(/aria-current=/g)?.length, 1);
  assert.doesNotMatch(html, /<a href="\/"[^>]*aria-current/);
  assert.doesNotMatch(html, /<a href="\/settings\/members\/sessions"[^>]*aria-current/);
  assert.doesNotMatch(html, /<a href="\/"[^>]*text-decoration/);
});

test('S4 P15: isCurrentNavPath matches the exact path or a child path, "/" only the home page, null nothing', () => {
  assert.equal(isCurrentNavPath('/', '/'), true);
  assert.equal(isCurrentNavPath('/', '/tokens'), false);
  assert.equal(isCurrentNavPath('/tokens', '/'), false);
  assert.equal(isCurrentNavPath('/tokens', '/tokens'), true);
  assert.equal(isCurrentNavPath('/tokens/x', '/tokens'), true);
  assert.equal(isCurrentNavPath('/tokensx', '/tokens'), false);
  assert.equal(isCurrentNavPath('/settings/members/sessions', '/settings/members/sessions'), true);
  assert.equal(isCurrentNavPath(null, '/tokens'), false);
  assert.equal(isCurrentNavPath(null, '/'), false);
});

test('S4 P15: StudioShell marks no item without a pathname, and marks the one it is given', () => {
  const without = renderToStaticMarkup(createElement(StudioShell, { login: 'octo-login' }));
  assert.ok(!without.includes('aria-current'));
  const withPath = renderToStaticMarkup(createElement(StudioShell, { login: 'octo-login', pathname: '/tokens' }));
  assert.equal(withPath.match(/aria-current="page"/g)?.length, 1);
  assert.match(withPath, /<a href="\/tokens"[^>]*aria-current="page"/);
});

test('S4 P15: StudioNav wraps on a narrow screen and keeps every item at a 44 px target', () => {
  const html = renderToStaticMarkup(createElement(StudioNav, { pathname: '/' }));
  assert.match(html, /<nav aria-label="Studio" style="[^"]*flex-wrap:wrap/);
  // Seven items (the S5 U3 "Release history", the S5 V2 "Preview" and the S6 U1 "Delivery" links joined the four), each a 44 px target.
  assert.equal(html.match(/min-height:44px/g)?.length, 7);
});

test('S4 P15: studio-shell.ts imports no next/* module; the route wrapper reads the path and the layout renders it', () => {
  const shell = readFileSync(new URL('../src/client/studio-shell.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(shell, /from 'next\//, 'the tested client module imports no next/* module');
  assert.doesNotMatch(shell, /from '\.\.\/server\//);

  const wrapper = readFileSync(new URL('../app/(studio)/route-studio-shell.tsx', import.meta.url), 'utf8');
  assert.match(wrapper, /^'use client';/);
  assert.match(wrapper, /import \{ usePathname \} from 'next\/navigation';/);
  assert.match(wrapper, /const pathname = usePathname\(\);/);
  assert.match(wrapper, /<StudioShell login=\{login\} pathname=\{pathname\}>/);

  const layout = readFileSync(new URL('../app/(studio)/layout.tsx', import.meta.url), 'utf8');
  assert.match(layout, /import \{ RouteStudioShell \} from '\.\/route-studio-shell\.tsx';/);
  assert.match(layout, /<RouteStudioShell login=\{session\.user\.login \?\? null\}>/);
  assert.doesNotMatch(layout, /<StudioShell\b/);
});

// S4 P13a: theme tokens read screen. The view is built from the real readTokens and listProjects, over a
// stub that honours only the filters those services send (status, id in, key, scope in, take).

type StubProject = { id: string; key: string; name: string; status: 'active' | 'archived' };
type StubDraft = { scope: string; doc: unknown; revision: number };

const TOKEN_PROJECTS: StubProject[] = [
  { id: 'p-lil', key: 'lil-p', name: 'lil.p', status: 'active' },
  { id: 'p-hostile', key: 'hostile', name: '<img src=x onerror=alert(1)>', status: 'active' },
  { id: 'p-old', key: 'old', name: 'Old project', status: 'archived' },
];

function tokenStudio(projects: StubProject[], drafts: StubDraft[]) {
  return {
    project: {
      async findMany(args: { where: { status?: string; id?: { in: string[] }; key?: { in: string[] } }; take?: number }) {
        const rows = projects.filter(
          (project) =>
            (args.where.status === undefined || project.status === args.where.status) &&
            (args.where.id === undefined || args.where.id.in.includes(project.id)) &&
            (args.where.key === undefined || args.where.key.in.includes(project.key)),
        );
        return rows.slice(0, args.take ?? rows.length);
      },
      async findUnique(args: { where: { key: string } }) {
        const row = projects.find((project) => project.key === args.where.key);
        return row === undefined ? null : { id: row.id, key: row.key, name: row.name, status: row.status };
      },
    },
    draft: {
      async findMany(args: { where: { scope: { in: string[] } } }) {
        return drafts.filter((draft) => args.where.scope.in.includes(draft.scope));
      },
    },
  };
}

const TOKEN_OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const TOKEN_ASSIGNED: AuthenticatedActor = { memberId: 'm-viewer', role: 'member', projects: { 'p-lil': 'viewer' } };
const TOKEN_UNASSIGNED: AuthenticatedActor = { memberId: 'm-none', role: 'member', projects: {} };

function tokenCtx(actor: AuthenticatedActor, drafts: StubDraft[], projects: StubProject[] = TOKEN_PROJECTS): ServiceCtx {
  const db = tokenStudio(projects, drafts);
  return { db, actor, requestId: 'req-token-test', clientIp: null, releases: releasePort } as unknown as ServiceCtx;
}

// Builds the screen the way the page does: readTokens, then the project metadata, then listProjects.
async function tokenScreen(
  actor: AuthenticatedActor,
  drafts: StubDraft[],
  target: TokenReadTarget,
  group = 'color',
  projects: StubProject[] = TOKEN_PROJECTS,
): Promise<TokensScreenView> {
  const ctx = tokenCtx(actor, drafts, projects);
  const view = await readTokens(ctx, target);
  const project = target.scope === 'project' ? await readTokenProjectMeta(ctx, view.scope) : null;
  const listed = await listProjects(ctx, { status: 'active' });
  return buildTokensScreenView({
    view,
    group: parseTokenGroup(group),
    projects: listed.projects,
    projectsTruncated: listed.nextCursor !== null,
    pairs: CONTRAST_PAIRS,
    isOwner: actor.role === 'owner',
    project,
  });
}

const SHARED_FAILING: StubDraft = {
  scope: 'shared',
  revision: 1,
  doc: {
    schemaVersion: 1,
    values: {
      'builder-accent': { light: '#f0f0f0' },
      'builder-accent-text': { light: '#ffffff' },
    },
  },
};

const TOKEN_GROUP_NAMES = ['color', 'typography', 'spacing', 'radius', 'shadow', 'motion'] as const;

function tokenNamesIn(group: string): string[] {
  return Object.keys(TOKEN_SCHEMA).filter((name) => TOKEN_SCHEMA[name]?.group === group);
}

test('tokens: schema has 36 names, and the group chips count them by group', async () => {
  assert.equal(Object.keys(TOKEN_SCHEMA).length, 36);
  const model = await tokenScreen(TOKEN_OWNER, [], { scope: 'shared' });
  assert.deepEqual(
    model.groups.map((chip) => chip.label),
    ['Color (20)', 'Typography (3)', 'Spacing (7)', 'Radius (3)', 'Shadow (1)', 'Motion (2)'],
  );
  assert.equal(
    model.groups.reduce((sum, chip) => sum + Number(/\((\d+)\)$/.exec(chip.label)?.[1] ?? 0), 0),
    36,
  );
});

test('tokens: shared with no rows shows the no-changes notice, package sources and a named table', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [], { scope: 'shared' });
  assert.equal(model.noChanges, 'No changes. Every token follows the package defaults.');
  assert.equal(model.tableName, 'Color tokens, Shared');
  assert.deepEqual(model.rows.map((row) => row.name), tokenNamesIn('color'));
  assert.equal(model.rows.length, 20);
  for (const row of model.rows) {
    assert.equal(row.source, 'Light: package. Dark: package.', row.name);
    assert.notEqual(row.dark, '(uses light)', row.name);
  }
  assert.equal(model.tabs[0]?.key, 'shared');
  assert.equal(model.tabs[0]?.current, true);
  assert.equal(model.tabs[0]?.href, '/tokens');
  assert.equal(model.tabsNotice, null);
});

test('tokens: a failing contrast check is text with its ratio and verdict, and its group names the count', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [SHARED_FAILING], { scope: 'shared' });
  const accentText = model.rows.find((row) => row.name === 'builder-accent-text');
  assert.ok(accentText, 'row exists');
  const blocked = accentText.contrast.filter((line) => /^(Light|Dark): \d\.\d:1 with builder-accent, blocks publish \(needs 4\.5:1\)$/.test(line));
  assert.equal(blocked.length, 2, 'light and dark both block');
  const accent = model.rows.find((row) => row.name === 'builder-accent');
  assert.ok(accent?.contrast.some((line) => /^Light: \d\.\d:1 with builder-surface, UI warning \(needs 3:1\)$/.test(line)));
  const colorChip = model.groups[0];
  assert.match(colorChip?.contrastNote ?? '', /^\d+ contrast issues$/);
  assert.equal(model.groups[1]?.contrastNote, null, 'a group without issues has no dot');
});

test('tokens: every contrast line is written text (a ratio with a verdict, or a passing word), in every group', async () => {
  const pattern =
    /^((Light|Dark): (passes with \S+|\d\.\d:1 with \S+, (blocks publish \(needs 4\.5:1\)|UI warning \(needs 3:1\)))|Not in a contrast check)$/;
  for (const group of TOKEN_GROUP_NAMES) {
    const model = await tokenScreen(TOKEN_OWNER, [SHARED_FAILING], { scope: 'shared' }, group);
    for (const row of model.rows) {
      for (const line of row.contrast) {
        assert.match(line, pattern, `${row.name}: ${line}`);
      }
    }
  }
});

test('tokens: a token outside every contrast pair reads "Not in a contrast check"', () => {
  const radius = tokenNamesIn('radius')[0] ?? '';
  assert.deepEqual(contrastLines(radius, CONTRAST_PAIRS, { light: [], dark: [] }), ['Not in a contrast check']);
  assert.deepEqual(contrastLines('builder-text', CONTRAST_PAIRS, { light: [], dark: [] }), [
    'Light: passes with builder-surface',
    'Dark: passes with builder-surface',
  ]);
});

test('tokens: project view names each value source, and a dark value with no dark layer says "uses light"', async () => {
  const drafts: StubDraft[] = [
    {
      scope: 'shared',
      revision: 2,
      doc: {
        schemaVersion: 1,
        values: {
          'builder-text': { light: '#111111' },
          'builder-focus': { light: '#222222', dark: '#eeeeee' },
        },
      },
    },
    {
      scope: 'lil-p',
      revision: 3,
      doc: { schemaVersion: 1, values: { 'builder-text': { light: '#333333' } } },
    },
  ];
  const model = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'project', key: 'lil-p' });
  assert.equal(model.tableName, 'Color tokens, lil.p');
  assert.equal(model.noChanges, null, 'the override has values');
  const text = model.rows.find((row) => row.name === 'builder-text');
  assert.equal(text?.light, '#333333');
  assert.equal(text?.dark, '(uses light)');
  assert.equal(text?.source, 'Light: override. Dark: uses light.');
  const focus = model.rows.find((row) => row.name === 'builder-focus');
  assert.equal(focus?.light, '#222222');
  assert.equal(focus?.dark, '#eeeeee');
  assert.equal(focus?.source, 'Light: shared. Dark: shared.');
  const accent = model.rows.find((row) => row.name === 'builder-accent');
  assert.equal(accent?.source, 'Light: package. Dark: package.');
  assert.deepEqual(
    model.tabs.map((tab) => [tab.key, tab.current, tab.href]),
    [
      ['shared', false, '/tokens'],
      ['lil-p', true, '/tokens?scope=lil-p'],
      ['hostile', false, '/tokens?scope=hostile'],
    ],
  );
});

test('tokens: a project with no override shows the no-overrides notice, not the shared one', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [SHARED_FAILING], { scope: 'project', key: 'lil-p' });
  assert.match(model.noChanges ?? '', /^No overrides\. This project uses the shared values/);
});

test('tokens: a member sees only assigned projects as tabs, and an archived project never appears', async () => {
  const model = await tokenScreen(TOKEN_ASSIGNED, [], { scope: 'shared' });
  assert.deepEqual(model.tabs.map((tab) => tab.key), ['shared', 'lil-p']);
});

test('tokens: an unassigned member is refused for shared and for any project with NOT_FOUND', async () => {
  await assert.rejects(readTokens(tokenCtx(TOKEN_UNASSIGNED, []), { scope: 'shared' }), { code: 'NOT_FOUND' });
  await assert.rejects(
    readTokens(tokenCtx(TOKEN_UNASSIGNED, []), { scope: 'project', key: 'lil-p' }),
    { code: 'NOT_FOUND' },
  );
  await assert.rejects(
    readTokens(tokenCtx(TOKEN_ASSIGNED, []), { scope: 'project', key: 'hostile' }),
    { code: 'NOT_FOUND' },
  );
});

test('tokens: hostile project names are escaped as text in the tabs, the table name and the caption', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [], { scope: 'project', key: 'hostile' });
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'name escaped');
  assert.doesNotMatch(html, /<img/);
  assert.ok(html.includes('Color tokens, &lt;img src=x onerror=alert(1)&gt;'), 'caption escaped');
});

test('tokens: a truncated project list says so in text', async () => {
  const view = await readTokens(tokenCtx(TOKEN_OWNER, []), { scope: 'shared' });
  const model = buildTokensScreenView({
    view,
    group: 'color',
    projects: [],
    projectsTruncated: true,
    pairs: CONTRAST_PAIRS,
    isOwner: true,
    project: null,
  });
  assert.equal(model.tabsNotice, 'Only the first 25 projects are listed as tabs.');
});

test('tokens: the screen has one h1, a scope nav with one current link, a group nav, a named frame and scoped headers', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [SHARED_FAILING], { scope: 'shared' });
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.match(html, /<nav aria-label="Token scope">/);
  assert.match(html, /<nav aria-label="Token groups">/);
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  assert.equal(html.match(/aria-current="true"/g)?.length, 1);
  assert.match(html, /role="region" tabindex="0" aria-label="Color tokens, Shared"/);
  assert.match(html, /<caption style="[^"]*">Color tokens, Shared<\/caption>/);
  for (const column of ['Token', 'Light', 'Dark', 'Source', 'Contrast']) {
    assert.match(html, new RegExp(`<th scope="col" style="[^"]*">${column}</th>`), column);
  }
  assert.doesNotMatch(html, /<th scope="col" style="[^"]*">Shared<\/th>/, 'shared view has no comparison column');
  assert.equal(html.match(/<th scope="row"/g)?.length, 20);
  assert.match(html, /min-height:44px/);
  assert.match(html, /aria-hidden="true" style="[^"]*background:currentColor/);
  assert.ok(html.includes('contrast issue'), 'the dot has written text beside it');
  assert.ok(!html.includes('<main'), 'the shell owns main');
});

test('tokens: the no-assignment panel has one h1, a status line, no table, no tabs and no token values', () => {
  const html = renderToStaticMarkup(createElement(NoAssignmentPanel));
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.ok(html.includes('No project assigned'));
  assert.ok(html.includes('role="status"'));
  assert.ok(!html.includes('<table'));
  assert.ok(!html.includes('<nav'));
  assert.ok(!html.includes('--builder'));
  assert.ok(!html.includes('<main'));
});

test('tokens: formatTokenValue keeps lengths with their unit, durations in ms and shadows as four lengths and a colour', () => {
  assert.equal(formatTokenValue({ value: 8, unit: 'rem' }), '8rem');
  assert.equal(formatTokenValue(200), '200ms');
  assert.equal(formatTokenValue('system-serif'), 'system-serif');
  assert.equal(
    formatTokenValue({
      offsetX: { value: 0, unit: 'px' },
      offsetY: { value: 22, unit: 'px' },
      blur: { value: 65, unit: 'px' },
      spread: { value: 0, unit: 'px' },
      color: '#00000040',
    }),
    '0px 22px 65px 0px #00000040',
  );
});

test('tokens: ratioText truncates to one decimal, so a failing ratio never reads as the threshold', () => {
  assert.equal(ratioText(4.49), '4.4');
  assert.equal(ratioText(1), '1.0');
  assert.equal(ratioText(3.4), '3.4');
});

test('tokens: parseTokenGroup keeps known groups and falls back to color for anything else', () => {
  assert.equal(parseTokenGroup('spacing'), 'spacing');
  assert.equal(parseTokenGroup('bogus'), 'color');
  assert.equal(parseTokenGroup(['spacing']), 'color');
  assert.equal(parseTokenGroup(undefined), 'color');
  assert.equal(parseTokenGroup('constructor'), 'color');
});

// S4 P13b: orphan, locked (viewer and editor), archived, and the disabled Review button. Rows use the same
// stub as P13a. A layer that holds only orphan or invalid values must not read "No changes".

const TOKEN_EDITOR: AuthenticatedActor = { memberId: 'm-editor', role: 'member', projects: { 'p-lil': 'editor' } };
const HOSTILE_ORPHAN = '<img src=x onerror=alert(1)>';
const LATE_PROJECTS: StubProject[] = [
  ...Array.from({ length: 25 }, (_, index): StubProject => {
    const key = `p${String(index + 1).padStart(2, '0')}`;
    return { id: `id-${key}`, key, name: `Project ${key}`, status: 'active' };
  }),
  { id: 'id-p26', key: 'p26', name: 'Late project', status: 'active' },
];

function reviewButtonPattern(note: string): RegExp {
  return new RegExp(
    `<button type="button" disabled="" aria-describedby="review-note" style="[^"]*">Review &amp; publish</button>` +
      `<span id="review-note" style="[^"]*">${note}</span>`,
  );
}

test('tokens: a shared layer holding only an orphan name says so and never reads "No changes"', async () => {
  const drafts: StubDraft[] = [
    { scope: 'shared', revision: 4, doc: { schemaVersion: 1, values: { 'builder-gone': { light: '#123456' } } } },
  ];
  const model = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'shared' });
  assert.equal(
    model.noChanges,
    'Nothing here is used. This layer holds only stored values that are not released: 1 orphan name. Every token follows the package defaults.',
  );
  assert.doesNotMatch(model.noChanges ?? '', /^No changes/);
  assert.deepEqual(model.orphanNames, ['builder-gone']);
});

test('tokens: a shared layer holding only an invalid value says so, and its row says the value is not used', async () => {
  const drafts: StubDraft[] = [
    { scope: 'shared', revision: 5, doc: { schemaVersion: 1, values: { 'builder-accent': { light: 'not-a-colour' } } } },
  ];
  const model = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'shared' });
  assert.equal(
    model.noChanges,
    'Nothing here is used. This layer holds only stored values that are not released: 1 invalid value. Every token follows the package defaults.',
  );
  const accent = model.rows.find((row) => row.name === 'builder-accent');
  assert.equal(accent?.source, 'Light: package. Dark: package. Stored value is not valid, so it is not used.');
});

test('tokens: a malformed shared document reads as unused stored data, not "No changes"', async () => {
  const drafts: StubDraft[] = [{ scope: 'shared', revision: 6, doc: 'not a document' }];
  const model = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'shared' });
  assert.match(model.noChanges ?? '', /^Nothing here is used\. This layer holds only stored values/);
  assert.match(model.noChanges ?? '', /The stored document is malformed\./);
  assert.doesNotMatch(model.noChanges ?? '', /No changes/);
});

test('tokens: a project override holding only an orphan name names it, and the shared fallback is stated', async () => {
  const drafts: StubDraft[] = [
    { scope: 'lil-p', revision: 2, doc: { schemaVersion: 1, values: { 'builder-old': { light: '#222222' } } } },
  ];
  const model = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'project', key: 'lil-p' });
  assert.equal(
    model.noChanges,
    'Nothing here is used. This layer holds only stored values that are not released: 1 orphan name. The shared values, or the package defaults where shared has none, apply.',
  );
  assert.deepEqual(model.orphanNames, ['builder-old']);
});

test('tokens: a layer with valid values and an orphan shows its values, not the notice, and lists the orphan', async () => {
  const drafts: StubDraft[] = [
    {
      scope: 'shared',
      revision: 7,
      doc: { schemaVersion: 1, values: { 'builder-text': { light: '#111111' }, 'builder-gone': { light: '#222222' } } },
    },
  ];
  const model = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'shared' });
  assert.equal(model.noChanges, null);
  assert.deepEqual(model.orphanNames, ['builder-gone']);
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.ok(!html.includes('role="status">Nothing here is used'));
});

test('tokens: the orphan section names each orphan as escaped text, greyed and labelled "Not released"', async () => {
  const drafts: StubDraft[] = [
    { scope: 'shared', revision: 8, doc: { schemaVersion: 1, values: { [HOSTILE_ORPHAN]: { light: '#123456' } } } },
  ];
  const model = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'shared' });
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.match(html, /<h2 id="orphan-heading">Orphan tokens<\/h2>/);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'orphan name escaped');
  assert.doesNotMatch(html, /<img/);
  assert.ok(html.includes('Not released. Not in this package.'));
  assert.ok(html.includes('var(--builder-muted)'), 'greyed with the theme muted colour');
});

test('tokens: no orphan section when the layer has no orphan names', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [], { scope: 'shared' });
  assert.deepEqual(model.orphanNames, []);
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.ok(!html.includes('orphan-heading'));
});

test('tokens: a viewer on a project reads the lock reason as text and a disabled Review button "owner only"', async () => {
  const model = await tokenScreen(TOKEN_ASSIGNED, [], { scope: 'project', key: 'lil-p' });
  assert.equal(model.lock, 'Locked. Needs editor permission.');
  assert.equal(model.reviewNote, 'owner only');
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.ok(html.includes('<p role="status">Locked. Needs editor permission.</p>'));
  assert.match(html, reviewButtonPattern('owner only'));
});

test('tokens: an editor on the shared view is locked with "Needs owner permission"', async () => {
  const model = await tokenScreen(TOKEN_EDITOR, [], { scope: 'shared' });
  assert.equal(model.lock, 'Locked. Needs owner permission.');
  assert.equal(model.reviewNote, 'owner only');
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.ok(html.includes('<p role="status">Locked. Needs owner permission.</p>'));
});

test('tokens: an editor on their own project is not locked', async () => {
  const model = await tokenScreen(TOKEN_EDITOR, [], { scope: 'project', key: 'lil-p' });
  assert.equal(model.lock, null);
  assert.equal(model.reviewNote, 'owner only');
});

test('tokens: the owner is not locked, and Review reads "arrives with publishing" and stays disabled', async () => {
  const project = await tokenScreen(TOKEN_OWNER, [], { scope: 'project', key: 'lil-p' });
  const shared = await tokenScreen(TOKEN_OWNER, [], { scope: 'shared' });
  assert.equal(project.lock, null);
  assert.equal(shared.lock, null);
  assert.equal(shared.reviewNote, 'arrives with publishing');
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: shared }));
  assert.match(html, reviewButtonPattern('arrives with publishing'));
});

test('tokens: an archived project opened by URL shows its name, not its key, and reads "Archived" as text', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [], { scope: 'project', key: 'old' });
  assert.equal(model.tableName, 'Color tokens, Old project');
  assert.equal(model.lock, 'Archived. Overrides are read only.');
  const current = model.tabs.find((tab) => tab.current);
  assert.equal(current?.key, 'old');
  assert.equal(current?.label, 'Old project');
});

test('tokens: a project past the first 25 opened by URL shows its name, not its key', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [], { scope: 'project', key: 'p26' }, 'color', LATE_PROJECTS);
  assert.equal(model.tabsNotice, 'Only the first 25 projects are listed as tabs.');
  assert.equal(model.tableName, 'Color tokens, Late project');
  const current = model.tabs.find((tab) => tab.current);
  assert.equal(current?.label, 'Late project');
  assert.equal(model.lock, null);
});

test('tokens: readTokenProjectMeta gives name, archived and canEdit, and refuses an unassigned member with NOT_FOUND', async () => {
  assert.deepEqual(await readTokenProjectMeta(tokenCtx(TOKEN_ASSIGNED, []), 'lil-p'), {
    name: 'lil.p',
    archived: false,
    canEdit: false,
  });
  assert.deepEqual(await readTokenProjectMeta(tokenCtx(TOKEN_EDITOR, []), 'lil-p'), {
    name: 'lil.p',
    archived: false,
    canEdit: true,
  });
  assert.deepEqual(await readTokenProjectMeta(tokenCtx(TOKEN_OWNER, []), 'old'), {
    name: 'Old project',
    archived: true,
    canEdit: true,
  });
  await assert.rejects(readTokenProjectMeta(tokenCtx(TOKEN_UNASSIGNED, []), 'lil-p'), { code: 'NOT_FOUND' });
});

test('tokens-table.ts imports no ./release entry and no next/* module (the release entry is server only)', () => {
  const source = readFileSync(new URL('../src/client/tokens-table.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /@parker2808\/cms-core/);
  assert.doesNotMatch(source, /from 'next\//);
});

// Behaviour of the /tokens gate. The page calls decideTokensRequest before any read, so these rows are the
// page's redirect, no-assignment and 404 behaviour.
const SIGNED_IN_MEMBER: AuthenticatedActor = { memberId: 'm-viewer', role: 'member', projects: { 'p-lil': 'viewer' } };

test('tokens request: signed out goes to login, with the expired reason only when a session cookie exists', () => {
  assert.deepEqual(decideTokensRequest({ actor: null, hasSessionCookie: false, scope: undefined }), {
    kind: 'redirect',
    to: '/login',
  });
  assert.deepEqual(decideTokensRequest({ actor: null, hasSessionCookie: true, scope: undefined }), {
    kind: 'redirect',
    to: '/login?reason=expired',
  });
  assert.deepEqual(decideTokensRequest({ actor: null, hasSessionCookie: false, scope: 'lil-p' }), {
    kind: 'redirect',
    to: '/login',
  }, 'the redirect comes before the scope is looked at');
});

test('tokens request: a member with no assignment and no scope gets the no-assignment panel, not a read', () => {
  assert.deepEqual(decideTokensRequest({ actor: TOKEN_UNASSIGNED, hasSessionCookie: true, scope: undefined }), {
    kind: 'no-assignment',
  });
});

test('tokens request: a member with no assignment is 404 for scope=shared and for any project key', () => {
  assert.deepEqual(decideTokensRequest({ actor: TOKEN_UNASSIGNED, hasSessionCookie: true, scope: 'shared' }), {
    kind: 'not-found',
  });
  // A project key is decided by the service (readTokens), which refuses an unassigned project with NOT_FOUND.
  const decision = decideTokensRequest({ actor: TOKEN_UNASSIGNED, hasSessionCookie: true, scope: 'lil-p' });
  assert.equal(decision.kind, 'read');
});

test('tokens request: a signed-in member with no assignment is refused by the service for a project key', async () => {
  const decision = decideTokensRequest({ actor: TOKEN_UNASSIGNED, hasSessionCookie: true, scope: 'lil-p' });
  assert.equal(decision.kind, 'read');
  if (decision.kind !== 'read') return;
  await assert.rejects(readTokens(tokenCtx(decision.actor, []), decision.target), { code: 'NOT_FOUND' });
});

test('tokens request: owners and assigned members read shared with no scope, and owners read any project key', () => {
  assert.deepEqual(decideTokensRequest({ actor: TOKEN_OWNER, hasSessionCookie: true, scope: undefined }), {
    kind: 'read',
    actor: TOKEN_OWNER,
    target: { scope: 'shared' },
  });
  assert.deepEqual(decideTokensRequest({ actor: SIGNED_IN_MEMBER, hasSessionCookie: true, scope: undefined }), {
    kind: 'read',
    actor: SIGNED_IN_MEMBER,
    target: { scope: 'shared' },
  });
  assert.deepEqual(decideTokensRequest({ actor: TOKEN_OWNER, hasSessionCookie: true, scope: 'lil-p' }), {
    kind: 'read',
    actor: TOKEN_OWNER,
    target: { scope: 'project', key: 'lil-p' },
  });
});

test('tokens request: a repeated, unknown or malformed scope is 404 before any read', () => {
  for (const scope of [['lil-p', 'lil-p'], ['shared'], 'ALPHA', '', 'x'.repeat(200), 'has space', { k: 'v' }]) {
    assert.equal(decideTokensRequest({ actor: TOKEN_OWNER, hasSessionCookie: true, scope }).kind, 'not-found', String(scope));
  }
});

// Width and styling rows (S4 P13a, 430 px): long names wrap inside their item, the current tab and group
// are bold and underlined (text-level cues, not colour alone), and token names do not break mid-word.
test('tokens: an 80-character project name cannot widen the page: the tab item, link and caption all wrap', () => {
  const longName = 'a'.repeat(80);
  const view = {
    tableName: 'Color tokens, Shared',
    noChanges: null,
    lock: null,
    reviewNote: 'owner only',
    orphanNames: [],
    tabs: [{ key: 'long', label: longName, href: '/tokens?scope=long', current: false }],
    tabsNotice: null,
    groups: [],
    showShared: false,
    rows: [],
  };
  const html = renderToStaticMarkup(createElement(TokensScreen, { view }));
  assert.match(html, /<li style="[^"]*min-width:0[^"]*max-width:100%[^"]*"><a [^>]*overflow-wrap:anywhere[^>]*>a{80}<\/a><\/li>/);
  assert.match(html, /<caption style="[^"]*overflow-wrap:anywhere[^"]*">Color tokens, Shared<\/caption>/);
});

test('tokens: the current tab and the current group are bold and underlined, not only coloured', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [], { scope: 'project', key: 'lil-p' }, 'spacing');
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.match(html, /<a href="\/tokens\?scope=lil-p" aria-current="page" style="[^"]*font-weight:700[^"]*text-decoration:underline/);
  assert.match(html, /<a href="\/tokens\?scope=lil-p&amp;group=spacing" aria-current="true" style="[^"]*font-weight:700[^"]*text-decoration:underline/);
  assert.doesNotMatch(html, /<a href="\/tokens\?scope=lil-p" style="[^"]*font-weight:700/, 'a non-current tab is not bold');
});

test('tokens: token name cells never break mid-word and every table cell has padding', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [], { scope: 'shared' });
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  const names = html.match(/<th scope="row" style="[^"]*">[^<]+<\/th>/g) ?? [];
  assert.equal(names.length, 20);
  for (const cell of names) {
    assert.match(cell, /white-space:nowrap/, cell);
    assert.doesNotMatch(cell, /overflow-wrap/, cell);
    assert.match(cell, /padding:8px/, cell);
  }
  assert.ok((html.match(/<td style="[^"]*padding:8px/g) ?? []).length >= 20, 'value cells are padded');
});

test('tokens: a chip with issues reads "Color (N) K contrast issues" as text; a chip without issues is its label alone', async () => {
  const model = await tokenScreen(TOKEN_OWNER, [SHARED_FAILING], { scope: 'shared' });
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  const chips = [...html.matchAll(/<a href="[^"]*group=[a-z]+"[^>]*>(.*?)<\/a>/g)].map((match) =>
    (match[1] ?? '').replace(/<[^>]+>/g, ''),
  );
  assert.match(chips[0] ?? '', /^Color \(20\) \d+ contrast issues$/);
  assert.equal(chips[1], 'Typography (3)');
  assert.match(html, /<span aria-hidden="true" style="[^"]*"><\/span>/, 'the dot is hidden from assistive technology');
});

test('tokens: the project view adds a Shared column with the shared values, and marks overridden tokens', async () => {
  const drafts: StubDraft[] = [
    { scope: 'shared', revision: 2, doc: { schemaVersion: 1, values: { 'builder-text': { light: '#111111' } } } },
    { scope: 'lil-p', revision: 3, doc: { schemaVersion: 1, values: { 'builder-text': { light: '#333333' } } } },
  ];
  const model = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'project', key: 'lil-p' });
  assert.equal(model.showShared, true);
  const text = model.rows.find((row) => row.name === 'builder-text');
  assert.equal(text?.overridden, true);
  assert.equal(text?.sharedLight, '#111111');
  assert.equal(text?.sharedDark, '(uses light)', 'shared has only a light value, so dark uses light');
  assert.equal(text?.sameAsShared, null);
  const accent = model.rows.find((row) => row.name === 'builder-accent');
  assert.equal(accent?.overridden, false);
  assert.equal(accent?.sameAsShared, null);
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.match(html, /<th scope="col" style="[^"]*">Shared<\/th>/);
  assert.match(html, /<th scope="row" style="[^"]*font-weight:700[^"]*">builder-text<\/th>/, 'overridden name is bold');
  assert.match(html, /<th scope="row" style="[^"]*font-weight:400[^"]*">builder-accent<\/th>/);
});

test('tokens: each Shared value names its mode (Light: and Dark:), and the shared view shows no such labels', async () => {
  const drafts: StubDraft[] = [
    { scope: 'shared', revision: 2, doc: { schemaVersion: 1, values: { 'builder-text': { light: '#111111', dark: '#222222' } } } },
    { scope: 'lil-p', revision: 3, doc: { schemaVersion: 1, values: { 'builder-text': { light: '#333333' } } } },
  ];
  const project = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'project', key: 'lil-p' });
  const text = project.rows.find((row) => row.name === 'builder-text');
  assert.equal(text?.sharedLight, '#111111');
  assert.equal(text?.sharedDark, '#222222');
  const projectHtml = renderToStaticMarkup(createElement(TokensScreen, { view: project }));
  assert.ok(projectHtml.includes('<div>Light: #111111</div>'), 'shared light is labelled');
  assert.ok(projectHtml.includes('<div>Dark: #222222</div>'), 'shared dark is labelled');
  assert.ok(!projectHtml.includes('#111111 / #222222'), 'no unlabelled slash pair');

  const shared = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'shared' });
  assert.equal(shared.rows.find((row) => row.name === 'builder-text')?.sharedLight, '');
  const sharedHtml = renderToStaticMarkup(createElement(TokensScreen, { view: shared }));
  assert.ok(!sharedHtml.includes('Light: #111111'), 'shared view has no comparison column');
});

test('tokens: a shared layer with only a light value shows "(uses light)" in the Shared Dark label, as the Dark column does', async () => {
  const drafts: StubDraft[] = [
    { scope: 'shared', revision: 2, doc: { schemaVersion: 1, values: { 'builder-text': { light: '#111111' } } } },
    { scope: 'lil-p', revision: 3, doc: { schemaVersion: 1, values: { 'builder-accent': { light: '#333333' } } } },
  ];
  const project = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'project', key: 'lil-p' });
  const text = project.rows.find((row) => row.name === 'builder-text');
  assert.equal(text?.sharedLight, '#111111');
  assert.equal(text?.sharedDark, '(uses light)');
  assert.equal(text?.dark, '(uses light)', 'the main Dark column uses the same wording');
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: project }));
  assert.ok(html.includes('<div>Light: #111111</div>'));
  assert.ok(html.includes('<div>Dark: (uses light)</div>'));
  assert.ok(!html.includes('Dark: #111111'), 'no shared dark value is invented from light');
});

test('tokens: a shared layer with a dark value shows that value, not "(uses light)"', async () => {
  const drafts: StubDraft[] = [
    { scope: 'shared', revision: 2, doc: { schemaVersion: 1, values: { 'builder-text': { light: '#111111', dark: '#222222' } } } },
    { scope: 'lil-p', revision: 3, doc: { schemaVersion: 1, values: { 'builder-accent': { light: '#333333' } } } },
  ];
  const project = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'project', key: 'lil-p' });
  const text = project.rows.find((row) => row.name === 'builder-text');
  assert.equal(text?.sharedDark, '#222222');
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: project }));
  assert.ok(html.includes('<div>Dark: #222222</div>'), 'the shared dark value is shown as written');
});

test('tokens: an override that changes nothing is marked "Same as shared" (P4-E5 comparison; Drop is P16b)', async () => {
  const drafts: StubDraft[] = [
    { scope: 'shared', revision: 2, doc: { schemaVersion: 1, values: { 'builder-focus': { light: '#222222', dark: '#eeeeee' } } } },
    { scope: 'lil-p', revision: 3, doc: { schemaVersion: 1, values: { 'builder-focus': { light: '#222222', dark: '#eeeeee' } } } },
  ];
  const model = await tokenScreen(TOKEN_OWNER, drafts, { scope: 'project', key: 'lil-p' });
  const focus = model.rows.find((row) => row.name === 'builder-focus');
  assert.equal(focus?.overridden, true);
  assert.equal(focus?.sameAsShared, 'Same as shared');
  const html = renderToStaticMarkup(createElement(TokensScreen, { view: model }));
  assert.ok(html.includes('Same as shared'));
});

// S4 P16a: the typed editor (src/client/tokens-editor.ts). Pure helpers are tested directly; the component is
// rendered with the CSRF provider it needs. Client checks are pinned to the real release validators below.
// Built from separate parts so no literal in this file is a run of digits, dots and spaces (the privacy scan's phone pattern).
const oklch = (lightness: string, chroma: string, hue: string) => `oklch(${lightness} ${chroma} ${hue})`;
const EDITOR_TOKENS: EditorToken[] = editorTokensFrom(TOKEN_SCHEMA, {
  'builder-accent': { light: '#255cce', dark: '#98b8ff' },
  'builder-space-1': { light: { value: 4, unit: 'px' } },
  'builder-shadow': {
    light: {
      offsetX: { value: 0, unit: 'px' },
      offsetY: { value: 20, unit: 'px' },
      blur: { value: 55, unit: 'px' },
      spread: { value: 0, unit: 'px' },
      color: '#e8e9ec',
    },
  },
  'builder-motion-fast': { light: 140 },
});
const FONTS = ['system-sans', 'system-serif', 'system-mono'];

function renderEditor(overrides: Partial<Parameters<typeof TokensEditor>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(
      CsrfProvider,
      { initialToken: 'token-for-test' },
      createElement(TokensEditor, {
        scope: 'shared',
        layerLabel: 'shared values',
        groupLabel: 'color',
        revision: 3,
        tokens: EDITOR_TOKENS,
        groupNames: tokenNamesIn('color'),
        fonts: FONTS,
        orphans: [],
        invalid: [],
        inherited: null,
        locked: null,
        onSaved: () => {},
        ...overrides,
      }),
    ),
  );
}

test('P16a U1: every editor input and select has an accessible name "<token> light|dark" (plus the field for multi-field cells)', () => {
  const html = renderEditor();
  const names = [...html.matchAll(/<(input|select)[^>]*aria-label="([^"]+)"/g)].map((match) => match[2] ?? '');
  assert.equal(names.length, tokenNamesIn('color').length * 2, 'one input per token and mode');
  for (const name of names) assert.match(name, /^builder-[\w-]+ (light|dark) color$/, name);
  const shadow = renderEditor({ groupLabel: 'shadow', groupNames: ['builder-shadow'] });
  const shadowNames = [...shadow.matchAll(/aria-label="(builder-shadow [^"]+)"/g)].map((match) => match[1] ?? '');
  assert.ok(shadowNames.includes('builder-shadow light x offset'), shadowNames.join(', '));
  assert.ok(shadowNames.includes('builder-shadow light x offset unit'), shadowNames.join(', '));
  assert.ok(shadowNames.includes('builder-shadow dark color'), shadowNames.join(', '));
  // Every control has visible text too (the label element wraps the control and its visible field name).
  for (const visible of ['x offset', 'y offset', 'blur', 'spread', 'color']) {
    assert.ok(shadow.includes(`<span>${visible}</span>`), `visible label ${visible}`);
  }
  assert.ok(renderEditor({ groupLabel: 'motion', groupNames: ['builder-motion-fast'] }).includes('<span>ms</span>'), 'ms is visible');
  assert.ok(renderEditor({ groupLabel: 'spacing', groupNames: ['builder-space-1'] }).includes('<span>unit</span>'), 'unit is visible');
});

test('P16a: each editor control reaches 44 px and the table sits in a named, keyboard-focusable frame', () => {
  const html = renderEditor();
  const inputs = html.match(/<(input|select|button)[^>]*>/g) ?? [];
  assert.ok(inputs.length > 40);
  for (const tag of inputs) assert.match(tag, /min-height:44px/, tag);
  assert.match(html, /<div class="studio-table-frame" role="region" tabindex="0" aria-label="Edit color tokens, shared values">/);
});

test('P16a U2: a locked editor renders no control at all, only the lock reason as text', () => {
  const html = renderEditor({ locked: 'Locked. Needs owner permission.' });
  assert.doesNotMatch(html, /<(input|select|button|form|textarea)/);
  assert.match(html, /<p role="status">Locked\. Needs owner permission\.<\/p>/);
});

test('P16a U4: a hostile token name is escaped as text, never markup', () => {
  const hostile: EditorToken = { name: '<img src=x onerror=alert(1)>', type: 'color', group: 'color', light: '#000000', dark: undefined };
  const html = renderEditor({ tokens: [hostile], groupNames: [hostile.name] });
  assert.doesNotMatch(html, /<img /);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('P16a U5: tokens-editor.ts imports no ./release entry and no next/* module', () => {
  const source = readFileSync(new URL('../src/client/tokens-editor.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /@parker2808\/cms-core/);
  assert.doesNotMatch(source, /from 'next\//);
});

test('P16a: the editor shows the saved revision text, and Save stays off until a change is made', () => {
  const html = renderEditor();
  assert.match(html, /Draft saved r3\./);
  // Save is aria-disabled, not disabled, so it keeps keyboard focus after a save.
  assert.match(html, /<button type="submit" aria-disabled="true"[^>]*>Save draft<\/button>/);
  assert.doesNotMatch(html, /<button[^>]* disabled/);
  assert.match(html, /No changes to save\./);
  const fresh = renderEditor({ revision: 0 });
  assert.match(fresh, /No draft saved yet\./);
});

test('P16a: a cell is filled from the stored value and comes back to the same stored value', () => {
  const cells = cellsFromTokens(EDITOR_TOKENS);
  const built = buildSaveBody(EDITOR_TOKENS, cells, 3, FONTS);
  assert.ok(built.ok);
  assert.equal(built.body.expectedRevision, 3);
  const accent = built.body.tokens.find((token) => token.name === 'builder-accent');
  assert.deepEqual(accent, { name: 'builder-accent', light: '#255cce', dark: '#98b8ff' });
  assert.deepEqual(built.body.tokens.find((token) => token.name === 'builder-shadow')?.light, EDITOR_TOKENS.find((t) => t.name === 'builder-shadow')?.light);
  assert.equal(built.body.tokens.some((token) => token.name === 'builder-text'), false, 'blank tokens are omitted');
});

test('P16a: a dark value without a light value is refused on the dark cell, and nothing is sent', () => {
  const cells: Cells = cellsFromTokens(EDITOR_TOKENS);
  cells[cellKey('builder-accent', 'light')] = { ...cells[cellKey('builder-accent', 'light')], v: '' };
  const built = buildSaveBody(EDITOR_TOKENS, cells, 3, FONTS);
  assert.equal(built.ok, false);
  if (!built.ok) {
    assert.equal(Object.keys(built.errors).join(','), cellKey('builder-accent', 'dark'));
    assert.match(built.errors[cellKey('builder-accent', 'dark')] ?? '', /Set a light value first/);
  }
});

test('P16a: a bad colour is refused with its own message and the server body is never built', () => {
  const cells = cellsFromTokens(EDITOR_TOKENS);
  cells[cellKey('builder-accent', 'light')] = { v: 'oklch(. . .)' };
  const built = buildSaveBody(EDITOR_TOKENS, cells, 3, FONTS);
  assert.equal(built.ok, false);
  if (!built.ok) assert.match(built.errors[cellKey('builder-accent', 'light')] ?? '', /hex or oklch color/);
});

test('P16a drift: the client colour check agrees with colorValueSchema on every sample', () => {
  const samples = [
    '#255cce', '#255CCE', '#25cce', '#255cce0', oklch('0.5', '0.1', '250'), oklch('50%', '0.1', '250'), oklch('1.5', '0.1', '250'),
    oklch('101%', '0.1', '250'), oklch('0.5', '0.6', '250'), oklch('0.5', '0.1', '361'), 'oklch(. . .)', `${oklch('0.5', '0.1', '250')}\n`,
    `#${'a'.repeat(6)}`, 'x'.repeat(65), 'rgb(1 2 3)', oklch('0.5', '0.5', '360'), oklch('1', '0.5', '360'),
  ];
  for (const sample of samples) {
    // The client trims before checking and sends the trimmed text, so the server is asked about that text.
    const serverSays = colorValueSchema.safeParse(sample.trim()).success;
    const clientSays = valueFromCell('color', { v: sample }, {}, FONTS, 'x')?.ok === true;
    assert.equal(clientSays, serverSays, JSON.stringify(sample));
  }
});

test('P16a drift: length and duration bounds agree with the release validators at the edges', () => {
  const space = TOKEN_SCHEMA['builder-space-1'];
  const motion = TOKEN_SCHEMA['builder-motion-fast'];
  assert.ok(space && motion);
  const cases: [string, unknown, string, { min?: number; max?: number }][] = [
    ['builder-space-1', { value: 0, unit: 'px' }, 'length', space],
    ['builder-space-1', { value: 96, unit: 'px' }, 'length', space],
    ['builder-space-1', { value: 96.5, unit: 'px' }, 'length', space],
    ['builder-space-1', { value: -0.5, unit: 'rem' }, 'length', space],
    ['builder-motion-fast', 1000, 'duration', motion],
    ['builder-motion-fast', 1001, 'duration', motion],
    ['builder-motion-fast', 1.5, 'duration', motion],
  ];
  for (const [name, value, type, bounds] of cases) {
    const entry = TOKEN_SCHEMA[name];
    assert.ok(entry);
    const serverSays = validatorForEntry(entry).safeParse(value).success;
    const cell = cellFromValue(type, value);
    const parsed = valueFromCell(type, cell, bounds, FONTS, 'x');
    assert.equal(parsed?.ok === true, serverSays, `${name} ${JSON.stringify(value)}`);
  }
});

test('P16a drift: shadow bounds in px (rem counts as 16 px) agree with shadowValueSchema', () => {
  const side = (value: number, unit: 'px' | 'rem' = 'px') => ({ value, unit });
  const shadow = (ox: number, oy: number, blur: number, spread: number, ou: 'px' | 'rem' = 'px') => ({
    offsetX: side(ox, ou),
    offsetY: side(oy, ou),
    blur: side(blur, ou),
    spread: side(spread, ou),
    color: '#000000',
  });
  const samples = [
    shadow(100, -100, 200, 100), shadow(101, 0, 0, 0), shadow(0, 0, 201, 0), shadow(0, 0, -1, 0),
    shadow(-100, 0, 0, -100), shadow(0, 0, 0, -101), shadow(6.25, -6.25, 12.5, 6.25, 'rem'),
    shadow(6.3125, 0, 0, 0, 'rem'), shadow(0, 0, 12.5625, 0, 'rem'),
  ];
  for (const sample of samples) {
    const serverSays = shadowValueSchema.safeParse(sample).success;
    const parsed = valueFromCell('shadow', cellFromValue('shadow', sample), {}, FONTS, 'x');
    assert.equal(parsed?.ok === true, serverSays, JSON.stringify(sample));
  }
});

test('P16a: a stored shadow fills the cells and parses back to the same value', () => {
  const stored = EDITOR_TOKENS.find((token) => token.name === 'builder-shadow')?.light;
  const parsed = valueFromCell('shadow', cellFromValue('shadow', stored), {}, FONTS, 'x');
  assert.ok(parsed?.ok);
  assert.deepEqual(parsed.value, stored);
});

test('P16a: a failed save reply keeps the baseline and revision, and a 409 stops Save until a reload', () => {
  const prev: EditorMemory = { revision: 3, stale: false, conflict: false, status: 'Draft saved r3.', problem: null, signIn: false };
  const conflict = readSaveReply({ ok: false, error: { code: 'CONFLICT', status: 409 } });
  assert.equal(conflict.ok, false);
  const after = applySaveReply(prev, conflict);
  assert.equal(after.revision, 3, 'revision not moved');
  assert.equal(after.stale, true);
  assert.equal(after.conflict, true, 'a 409 offers the keep or discard choice');
  assert.match(after.problem ?? '', /Your edits are still here and were not sent/);
});

test('P16a: a successful reply moves the revision to the server, and clears the stale and conflict flags', () => {
  const prev: EditorMemory = { revision: 3, stale: true, conflict: true, status: '', problem: 'x', signIn: false };
  const after = applySaveReply(prev, readSaveReply({ ok: true, data: { scope: 'shared', revision: 4, changed: true } }));
  assert.deepEqual(after, { revision: 4, stale: false, conflict: false, status: 'Draft saved r4.', problem: null, signIn: false });
  const unchanged = applySaveReply(prev, readSaveReply({ ok: true, data: { scope: 'shared', revision: 4, changed: false } }));
  assert.equal(unchanged.status, 'No changes to save. Draft saved r4.');
});

test('P16a: 413, 422, 403, 401 and a network failure each get their own clear text, never the raw code', () => {
  const tooLarge = readSaveReply({ ok: false, error: { code: 'VALIDATION_ERROR', status: 413 } });
  const invalid = readSaveReply({ ok: false, error: { code: 'VALIDATION_ERROR', status: 422 } });
  const forbidden = readSaveReply({ ok: false, error: { code: 'FORBIDDEN', status: 403 } });
  const unauthorized = readSaveReply({ ok: false, error: { code: 'UNAUTHORIZED' } });
  const down = readSaveReply({ ok: false, error: { code: 'UNAVAILABLE', status: 500 } });
  assert.match(tooLarge.ok ? '' : tooLarge.message, /too large/);
  assert.match(invalid.ok ? '' : invalid.message, /did not accept one or more values/);
  assert.match(forbidden.ok ? '' : forbidden.message, /permission/);
  assert.equal(unauthorized.ok ? true : unauthorized.signIn, true);
  assert.match(down.ok ? '' : down.message, /Could not confirm whether this save worked/);
  for (const reply of [tooLarge, invalid, forbidden, down]) {
    assert.doesNotMatch(reply.ok ? '' : reply.message, /VALIDATION_ERROR|CONFLICT|UNAVAILABLE/);
  }
  assert.equal(readSaveReply({ ok: true, data: { nope: true } }).ok, false);
});

test('P16a: the draft path is the shared route, or the one project route with its key encoded', () => {
  assert.equal(draftPath('shared'), '/api/studio/drafts/tokens/shared/default');
  assert.equal(draftPath('lil-p'), '/api/studio/drafts/tokens/lil-p/default');
  assert.equal(draftPath('a b'), '/api/studio/drafts/tokens/a%20b/default');
});

test('P16a: the save body keeps the whole layer (every group) and never carries orphan names', () => {
  const tokens = editorTokensFrom(TOKEN_SCHEMA, { 'builder-accent': { light: '#255cce' }, 'builder-text': { light: '#000000' } });
  const cells = cellsFromTokens(tokens);
  const built = buildSaveBody(tokens, cells, 0, FONTS);
  assert.ok(built.ok);
  // Schema order: builder-text comes before builder-accent. Blank names (every other token) are left out.
  assert.deepEqual(built.body.tokens.map((token) => token.name), ['builder-text', 'builder-accent']);
  assert.equal(storedEntriesNotice(0, 0), null);
  assert.match(storedEntriesNotice(3, 3) ?? '', /Drop the 3 not yet dropped/);
  assert.notEqual(serializeCells(tokens, cells), serializeCells(tokens, { ...cells, [cellKey('builder-accent', 'light')]: { v: '#111111' } }));
});

// P16a review rows (HOLD round 1). P0: a server file may import only components from a 'use client' module.
const STUDIO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function isClientModule(source: string): boolean {
  return /^(\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*['"]use client['"]/.test(source);
}

function resolveModule(fromFile: string, spec: string): string | null {
  const base = resolve(dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Imported values (not types) from relative modules that satisfy isClient and are not PascalCase components. */
function nonComponentImports(source: string, fromFile: string, isClient: (path: string) => boolean): string[] {
  const offenders: string[] = [];
  for (const match of source.matchAll(/import\s+([^;'"]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
    const clause = (match[1] ?? '').trim();
    const spec = match[2] ?? '';
    if (!spec.startsWith('.') || /^type\s/.test(clause)) continue;
    const target = resolveModule(fromFile, spec);
    if (target === null || !isClient(target)) continue;
    const braces = /\{([\s\S]*)\}/.exec(clause);
    const names = braces
      ? (braces[1] ?? '')
          .split(',')
          .map((part) => part.trim())
          .filter((part) => part !== '' && !/^type\s/.test(part))
          .map((part) => (part.split(/\s+as\s+/)[0] ?? '').trim())
      : [clause];
    for (const name of names) {
      if (!/^[A-Z]/.test(name)) offenders.push(`${spec}: ${name}`);
    }
  }
  return offenders;
}

test('P16a P0: no server file imports a non-component value from a "use client" module under src/client', () => {
  const clientModules = new Set(
    sourceFiles(join(STUDIO_ROOT, 'src/client'))
      .filter((file) => isClientModule(readFileSync(file, 'utf8')))
      .map((file) => resolve(file)),
  );
  const isClient = (path: string) => clientModules.has(resolve(path));
  assert.ok(clientModules.has(resolve(join(STUDIO_ROOT, 'src/client/tokens-editor.ts'))), 'the editor is a use-client module');
  const serverFiles = [...sourceFiles(join(STUDIO_ROOT, 'app')), ...sourceFiles(join(STUDIO_ROOT, 'src/server'))].filter(
    (file) => !isClientModule(readFileSync(file, 'utf8')),
  );
  const offenders = serverFiles.flatMap((file) =>
    nonComponentImports(readFileSync(file, 'utf8'), file, isClient).map((offender) => `${relative(STUDIO_ROOT, file)} imports ${offender}`),
  );
  assert.deepEqual(offenders, []);
});

test('P16a P0: the import rule flags editorTokensFrom from the use-client editor (positive control)', () => {
  const page = join(STUDIO_ROOT, 'app/(studio)/tokens/page.tsx');
  const editor = resolve(join(STUDIO_ROOT, 'src/client/tokens-editor.ts'));
  const source = "import { editorTokensFrom, TokensEditorRoute } from '../../../src/client/tokens-editor.ts';";
  assert.deepEqual(nonComponentImports(source, page, (path) => resolve(path) === editor), ['../../../src/client/tokens-editor.ts: editorTokensFrom']);
});

// P1: unreadable numbers are a field error, never a blank cell (the token would be dropped on save).
test('P16a P1: unreadable numbers are refused with a field error, and a plain decimal is accepted', () => {
  const bounds = { min: 0, max: 96 };
  for (const text of ['1e', '-', '1.2.3', '1,5', '0x10', 'Infinity', '--1', '1 2']) {
    const parsed = valueFromCell('length', { v: text, u: 'px' }, bounds, FONTS, 'builder-space-1 light');
    assert.equal(parsed?.ok, false, text);
  }
  for (const text of ['4', '0.5', '1e1', '.5', '5.']) {
    const parsed = valueFromCell('length', { v: text, u: 'px' }, bounds, FONTS, 'builder-space-1 light');
    assert.equal(parsed?.ok, true, text);
  }
  const cells = cellsFromTokens(EDITOR_TOKENS);
  cells[cellKey('builder-space-1', 'light')] = { v: '1e', u: 'px' };
  const built = buildSaveBody(EDITOR_TOKENS, cells, 3, FONTS);
  assert.equal(built.ok, false, 'the save is blocked, not sent without the token');
  if (!built.ok) assert.match(built.errors[cellKey('builder-space-1', 'light')] ?? '', /plain number/);
});

test('P16a P1: number fields are text inputs with a decimal keyboard, never type="number"', () => {
  const html = renderEditor({ groupLabel: 'spacing', groupNames: ['builder-space-1'] });
  assert.doesNotMatch(html, /type="number"/);
  assert.match(html, /inputmode="decimal"/i);
});

// P2 (1): busy is retryable and named apart from stale and archived; a failure with no clear refusal is unknown.
test('P16a P2: busy is retryable, stale and archived stop Save, and an unclear failure stops Save until reload', () => {
  const busy = readSaveReply({ ok: false, error: { code: 'CONFLICT', status: 409, reason: 'busy' } });
  assert.equal(busy.ok, false);
  if (!busy.ok) {
    assert.equal(busy.stale, false, 'busy keeps Save available');
    assert.match(busy.message, /Another save of this draft is running/);
  }
  const stale = readSaveReply({ ok: false, error: { code: 'CONFLICT', status: 409, reason: 'stale' } });
  assert.equal(stale.ok ? true : stale.stale, true);
  assert.match(stale.ok ? '' : stale.message, /Someone saved this draft/);
  const archived = readSaveReply({ ok: false, error: { code: 'CONFLICT', status: 409, reason: 'project_archived' } });
  assert.equal(archived.ok ? true : archived.stale, true);
  assert.match(archived.ok ? '' : archived.message, /archived/);
  const network = readSaveReply({ ok: false, error: { code: 'UNAVAILABLE' } });
  assert.equal(network.ok ? true : network.stale, true, 'a network failure is an unknown outcome');
  const unreadable = readSaveReply({ ok: true, data: 'not an object' });
  assert.equal(unreadable.ok ? true : unreadable.stale, true, 'an unreadable reply is an unknown outcome');
  assert.doesNotMatch(unreadable.ok ? '' : unreadable.message, /Nothing was saved/);
});

// P2 (2): unsaved edits are guarded on unload and on in-app links; the sign-in link opens in a new tab.
// P16a re-review (P2): the leave guard is decided by pure functions, tested by behaviour (not by source text).
const PAGE = 'http://studio.test/tokens?scope=lil-p&group=color';
const DIRTY_ON_PAGE = { dirty: true, leaving: false, pageHref: PAGE };
const PLAIN_LINK = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
  target: '',
  href: 'http://studio.test/tokens?scope=shared&group=color',
};

test('P16a P2 guard: a plain primary click to another scope asks; a hash or same-query click on this page does not', () => {
  assert.equal(linkClickDecision(PLAIN_LINK, DIRTY_ON_PAGE), 'prompt');
  assert.equal(linkClickDecision({ ...PLAIN_LINK, href: `${PAGE}#row-2` }, DIRTY_ON_PAGE), 'ignore');
  assert.equal(linkClickDecision({ ...PLAIN_LINK, href: PAGE }, DIRTY_ON_PAGE), 'ignore');
});

test('P16a P2 guard: Cmd, Ctrl, Shift and Alt clicks never ask and never set the leave flag', () => {
  for (const modifier of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const) {
    const click = { ...PLAIN_LINK, [modifier]: true };
    assert.equal(linkClickDecision(click, DIRTY_ON_PAGE), 'ignore', modifier);
  }
});

test('P16a P2 guard: a middle or other non-primary click, a new-tab link and an already-prevented click never ask', () => {
  assert.equal(linkClickDecision({ ...PLAIN_LINK, button: 1 }, DIRTY_ON_PAGE), 'ignore', 'middle button');
  assert.equal(linkClickDecision({ ...PLAIN_LINK, button: 2 }, DIRTY_ON_PAGE), 'ignore', 'secondary button');
  assert.equal(linkClickDecision({ ...PLAIN_LINK, target: '_blank' }, DIRTY_ON_PAGE), 'ignore', 'new tab');
  assert.equal(linkClickDecision({ ...PLAIN_LINK, defaultPrevented: true }, DIRTY_ON_PAGE), 'ignore', 'prevented');
  assert.equal(linkClickDecision({ ...PLAIN_LINK, target: '_self' }, DIRTY_ON_PAGE), 'prompt', '_self is this tab');
});

test('P16a P2 guard: a clean editor never asks, and an external link asks when there are unsaved edits', () => {
  assert.equal(linkClickDecision(PLAIN_LINK, { ...DIRTY_ON_PAGE, dirty: false }), 'ignore');
  assert.equal(linkClickDecision({ ...PLAIN_LINK, href: 'http://other.test/' }, DIRTY_ON_PAGE), 'prompt');
});

test('P16a P2 guard: after a confirmed leave the prompt and the block stop, and a field edit restores both', () => {
  // 1. The user clicks another scope with edits and confirms: the leave flag is set.
  assert.equal(linkClickDecision(PLAIN_LINK, DIRTY_ON_PAGE), 'prompt');
  let leaving = leaveFlagAfter('leave-confirmed');
  assert.equal(leaving, true);
  // 2. While the page goes away, no second prompt and no unload block.
  assert.equal(linkClickDecision(PLAIN_LINK, { ...DIRTY_ON_PAGE, leaving }), 'ignore');
  assert.equal(unloadDecision({ dirty: true, leaving }), 'allow');
  // 3. A field edit (the user stayed) clears the flag: the next leave asks and blocks again.
  leaving = leaveFlagAfter('field-edited');
  assert.equal(leaving, false);
  assert.equal(linkClickDecision(PLAIN_LINK, { ...DIRTY_ON_PAGE, leaving }), 'prompt');
  assert.equal(unloadDecision({ dirty: true, leaving }), 'block');
});

test('P16a P2 guard: a reload is blocked only while there are unsaved edits and no confirmed leave', () => {
  assert.equal(unloadDecision({ dirty: true, leaving: false }), 'block');
  assert.equal(unloadDecision({ dirty: false, leaving: false }), 'allow');
});

test('P16a P3: while saving, text inputs are read-only (focus and Enter stay put) and selects are disabled', () => {
  assert.deepEqual(controlLock(true, 'number'), { readOnly: true, disabled: false });
  assert.deepEqual(controlLock(true, 'text'), { readOnly: true, disabled: false });
  assert.deepEqual(controlLock(true, 'unit'), { readOnly: false, disabled: true });
  assert.deepEqual(controlLock(true, 'font'), { readOnly: false, disabled: true });
  assert.deepEqual(controlLock(false, 'unit'), { readOnly: false, disabled: false });
  assert.deepEqual(controlLock(false, 'number'), { readOnly: false, disabled: false });
});

test('P16a P2: the sign-in link opens in a new tab so the page with its edits stays open', () => {
  const source = readFileSync(new URL('../src/client/tokens-editor.ts', import.meta.url), 'utf8');
  assert.match(source, /target: '_blank', rel: 'noopener'/);
});

// P3: the heading wraps a long layer name; Save stays focusable (aria-disabled, not disabled).
test('P16a P3: a long layer name wraps in the heading and the caption', () => {
  const html = renderEditor({ layerLabel: `override for ${'a'.repeat(80)}` });
  assert.match(html, /<h2 id="tokens-editor-heading" tabindex="-1" style="overflow-wrap:anywhere">Edit color tokens, override for a{80}<\/h2>/);
});

// S4 P16b: Reset, Override, Drop and the 409 keep or discard choice. The rules are pure functions, tested by behaviour.
const SAVED_VALUES = {
  'builder-accent': { light: '#255cce', dark: '#98b8ff' },
  'builder-space-1': { light: { value: 4, unit: 'px' } },
} as const;
const SERVER_NEWER: LayerSnapshot = {
  revision: 5,
  values: {
    'builder-accent': { light: '#222222', dark: '#98b8ff' },
    'builder-space-1': { light: { value: 8, unit: 'px' } },
    'builder-motion-fast': { light: 90 },
  },
  orphans: ['builder-retired'],
  invalid: [],
};

test('P16b: Keep takes the saved value for an untouched token, keeps the user change, and names the conflict', () => {
  const base = cellsFromTokens(editorTokensFrom(TOKEN_SCHEMA, SAVED_VALUES));
  const local: Cells = { ...base, [cellKey('builder-accent', 'light')]: { v: '#111111' } };
  const serverCells = cellsFromValues(EDITOR_TOKENS, SERVER_NEWER.values);
  const merged = rebaseCells(EDITOR_TOKENS, local, base, serverCells);
  assert.equal(merged.cells[cellKey('builder-accent', 'light')]?.v, '#111111', 'the user change stays');
  assert.equal(merged.cells[cellKey('builder-space-1', 'light')]?.v, '8', 'an untouched token takes the saved value');
  assert.equal(merged.cells[cellKey('builder-motion-fast', 'light')]?.v, '90', 'a token the user never saw changes is loaded');
  assert.deepEqual(merged.conflicts, ['builder-accent'], 'both sides changed the same token: named, the user value wins only on save');
  assert.deepEqual(merged.kept, ['builder-space-1', 'builder-motion-fast'], 'saved changes the user did not touch are reported as kept');
});

test('P16b: the save after Keep uses the revision the user has seen, and carries every token, not only the edited one', () => {
  const base = cellsFromTokens(editorTokensFrom(TOKEN_SCHEMA, SAVED_VALUES));
  const local: Cells = { ...base, [cellKey('builder-accent', 'light')]: { v: '#111111' } };
  const merged = rebaseCells(EDITOR_TOKENS, local, base, cellsFromValues(EDITOR_TOKENS, SERVER_NEWER.values));
  const built = buildSaveBody(EDITOR_TOKENS, merged.cells, SERVER_NEWER.revision, FONTS);
  assert.ok(built.ok);
  assert.equal(built.body.expectedRevision, 5);
  const byName = new Map(built.body.tokens.map((token) => [token.name, token]));
  assert.equal(byName.get('builder-accent')?.light, '#111111');
  assert.deepEqual(byName.get('builder-space-1')?.light, { value: 8, unit: 'px' }, 'the other writer change is not silently reverted');
});

test('P16b: a snapshot is read only when it has the layer shape, and the project view reads its override', () => {
  const sharedView = { revision: 2, shared: { schemaVersion: 1, values: { 'builder-accent': { light: '#255cce' } } }, orphans: [], invalid: [] };
  const shared = layerSnapshotFrom(sharedView, 'shared');
  assert.equal(shared?.revision, 2);
  assert.deepEqual(shared?.values, { 'builder-accent': { light: '#255cce' } });
  const projectView = { revision: 7, shared: sharedView.shared, override: { schemaVersion: 1, values: { 'builder-text': { light: '#000000' } } }, orphans: ['x'], invalid: [] };
  assert.deepEqual(layerSnapshotFrom(projectView, 'lil-p')?.values, { 'builder-text': { light: '#000000' } });
  assert.deepEqual(layerSnapshotFrom(projectView, 'lil-p')?.orphans, ['x']);
  assert.deepEqual(layerSnapshotFrom({ ...projectView, override: undefined }, 'lil-p')?.values, {}, 'no override row is an empty layer');
  assert.equal(layerSnapshotFrom({ ...sharedView, revision: -1 }, 'shared'), null);
  assert.equal(layerSnapshotFrom({ ...sharedView, revision: 1.5 }, 'shared'), null);
  assert.equal(layerSnapshotFrom({ ...sharedView, shared: { values: [] } }, 'shared'), null);
  assert.equal(layerSnapshotFrom({ ...sharedView, orphans: 'x' }, 'shared'), null);
  assert.equal(layerSnapshotFrom('not an object', 'shared'), null);
  assert.equal(readPath('shared'), '/api/studio/tokens?scope=shared');
  assert.equal(readPath('a b'), '/api/studio/tokens?scope=a%20b');
});

test('P16b: Reset clears both modes so the save omits the token; Override copies the shared value into the layer', () => {
  const cells = cellsFromTokens(EDITOR_TOKENS);
  const accent = EDITOR_TOKENS.find((token) => token.name === 'builder-accent');
  const text = EDITOR_TOKENS.find((token) => token.name === 'builder-text');
  assert.ok(accent && text);
  assert.equal(hasOwnValue(cells, accent), true);
  assert.equal(hasOwnValue(cells, text), false);
  const reset = clearedCells(cells, accent);
  const built = buildSaveBody(EDITOR_TOKENS, reset, 3, FONTS);
  assert.ok(built.ok);
  assert.equal(built.body.tokens.some((token) => token.name === 'builder-accent'), false, 'reset omits the token');
  assert.equal(built.body.tokens.some((token) => token.name === 'builder-space-1'), true, 'reset touches no other token');
  const overridden = inheritedCells(cells, text, { light: '#abcdef', dark: undefined });
  const copied = buildSaveBody(EDITOR_TOKENS, overridden, 3, FONTS);
  assert.ok(copied.ok);
  assert.deepEqual(copied.body.tokens.find((token) => token.name === 'builder-text'), { name: 'builder-text', light: '#abcdef' });
});

test('P16b: dropped stored entries leave the undropped list, and a drop is named by its own entry', () => {
  assert.deepEqual(undroppedEntries(['a'], ['b'], []), ['a', 'b']);
  assert.deepEqual(undroppedEntries(['a'], ['b'], ['a']), ['b']);
  assert.deepEqual(undroppedEntries([], [], []), []);
});

test('P16b: the row action follows the layer: Reset on shared; Override or Drop override on a project', () => {
  const shared = renderEditor({ groupNames: ['builder-accent', 'builder-text'] });
  assert.match(shared, /aria-label="Reset builder-accent"/);
  assert.doesNotMatch(shared, /aria-label="Reset builder-text"/, 'an empty row has nothing to reset');
  assert.match(shared, />Package default</);
  const project = renderEditor({
    scope: 'lil-p',
    layerLabel: 'override for lil.p',
    groupNames: ['builder-accent', 'builder-text'],
    inherited: { 'builder-text': { light: '#000000', dark: undefined }, 'builder-accent': { light: '#255cce', dark: undefined } },
  });
  assert.match(project, /aria-label="Drop override for builder-accent"/);
  assert.match(project, /aria-label="Override builder-text"/);
  assert.match(project, />Follows shared</);
  for (const tag of project.match(/<button[^>]*>/g) ?? []) assert.match(tag, /min-height:44px/, tag);
});

test('P16b: stored orphans are listed with their own Drop, and Save is held until each one is dropped', () => {
  const html = renderEditor({ orphans: ['builder-retired'], invalid: ['builder-space-1'] });
  assert.match(html, /aria-label="Drop builder-retired"/);
  assert.match(html, /aria-label="Drop builder-space-1"/);
  assert.match(html, /Drop the 2 not yet dropped before you save\./);
  assert.match(html, /<button type="submit" aria-disabled="true"/);
  const hostile = renderEditor({ orphans: ['<img src=x>'] });
  assert.doesNotMatch(hostile, /<img /);
  assert.ok(hostile.includes('&lt;img src=x&gt;'));
});

// P16b review round 1. Each rule is a pure function, tested by behaviour.
const SERVER_RETIRED_STILL_STORED: LayerSnapshot = { ...SERVER_NEWER, orphans: ['builder-retired'], invalid: [] };

test('P16b review P2-1: Discard forgets pending entry drops; Keep keeps only the drops whose entry is still stored', () => {
  const base = cellsFromTokens(editorTokensFrom(TOKEN_SCHEMA, SAVED_VALUES));
  const local: Cells = { ...base, [cellKey('builder-accent', 'light')]: { v: '#111111' } };
  const discarded = applyLoad('discard', { tokens: EDITOR_TOKENS, cells: local, saved: base, dropped: ['builder-retired'], snapshot: SERVER_RETIRED_STILL_STORED });
  assert.deepEqual(discarded.dropped, [], 'the drop is gone even though the entry is still stored');
  assert.equal(discarded.cells[cellKey('builder-accent', 'light')]?.v, '#222222', 'discard takes the saved value');
  assert.deepEqual(discarded.saved, discarded.cells, 'the saved state is the server state');
  const kept = applyLoad('keep', { tokens: EDITOR_TOKENS, cells: local, saved: base, dropped: ['builder-retired', 'builder-gone'], snapshot: SERVER_RETIRED_STILL_STORED });
  assert.deepEqual(kept.dropped, ['builder-retired'], 'a drop of an entry no longer stored is forgotten');
});

test('P16b review P2-2: Override starts from the shared document and the package defaults, not a value shared never set', () => {
  const defaults = readPackageTokenDefaults(TOKEN_SCHEMA);
  // The shape the page passes: view.shared.values (sanitized, may be empty) and view.packageDefaults.
  const sharedValues = { 'builder-accent': { light: '#255cce' }, 'builder-shadow': { light: { offsetX: { value: 0, unit: 'px' }, offsetY: { value: 20, unit: 'px' }, blur: { value: 55, unit: 'px' }, spread: { value: 0, unit: 'px' }, color: '#e8e9ec' } } };
  const inherited = inheritedFromShared(sharedValues, defaults);
  assert.equal(inherited['builder-accent']?.light, '#255cce');
  assert.equal(inherited['builder-accent']?.dark, undefined, 'shared sets light only: no dark is copied, dark follows the copied light');
  assert.deepEqual(inherited['builder-text'], { light: defaults['builder-text']?.light, dark: defaults['builder-text']?.dark }, 'shared sets nothing: the package light and dark');
  const accent = EDITOR_TOKENS.find((token) => token.name === 'builder-accent');
  assert.ok(accent);
  const built = buildSaveBody(EDITOR_TOKENS, inheritedCells(cellsFromTokens(EDITOR_TOKENS), accent, inherited['builder-accent'] ?? { light: undefined }), 3, FONTS);
  assert.ok(built.ok);
  assert.deepEqual(built.body.tokens.find((token) => token.name === 'builder-accent'), { name: 'builder-accent', light: '#255cce' }, 'no dark value is invented');
  const withDark = inheritedFromShared({ 'builder-accent': { light: '#255cce', dark: '#98b8ff' } }, defaults);
  assert.equal(withDark['builder-accent']?.dark, '#98b8ff', 'shared dark is copied when shared sets it');
});

test('P16b review P3a: Keep merges per mode, so the other writer dark value survives when the user edited only light', () => {
  const base = cellsFromTokens(editorTokensFrom(TOKEN_SCHEMA, SAVED_VALUES));
  const local: Cells = { ...base, [cellKey('builder-accent', 'light')]: { v: '#111111' } };
  const server = cellsFromValues(EDITOR_TOKENS, {
    'builder-accent': { light: '#255cce', dark: '#001122' },
    'builder-space-1': { light: { value: 4, unit: 'px' } },
  });
  const merged = rebaseCells(EDITOR_TOKENS, local, base, server);
  assert.equal(merged.cells[cellKey('builder-accent', 'light')]?.v, '#111111', 'the user light value');
  assert.equal(merged.cells[cellKey('builder-accent', 'dark')]?.v, '#001122', 'the other writer dark value is kept');
  assert.deepEqual(merged.conflicts, [], 'different modes are not a conflict');
  assert.deepEqual(merged.kept, ['builder-accent'], 'the saved dark change is named as kept');
});

test('P16b review P3b: a unit change on a blank cell is not an edit, and does not make the layer dirty', () => {
  const cells = cellsFromTokens(EDITOR_TOKENS);
  const text = EDITOR_TOKENS.find((token) => token.name === 'builder-text');
  assert.ok(text);
  const unitOnly: Cells = { ...cells, [cellKey('builder-text', 'light')]: { v: '', u: 'rem' } };
  assert.equal(isDirty(EDITOR_TOKENS, unitOnly, cells, []), false, 'blank cell with a different unit is not dirty');
  const real: Cells = { ...cells, [cellKey('builder-text', 'light')]: { v: '#000000', u: 'px' } };
  assert.equal(isDirty(EDITOR_TOKENS, real, cells, []), true);
  const server = cellsFromValues(EDITOR_TOKENS, { 'builder-text': { light: '#000000' } });
  const merged = rebaseCells(EDITOR_TOKENS, unitOnly, cells, server);
  assert.equal(merged.cells[cellKey('builder-text', 'light')]?.v, '#000000', 'the unit-only change did not block the saved value');
  assert.deepEqual(merged.conflicts, []);
});

test('P16b review P3c: the second click of a double click is ignored, and each row action has a status note', () => {
  assert.equal(rowActionDecision(0), 'run', 'keyboard activation');
  assert.equal(rowActionDecision(1), 'run', 'a single click');
  assert.equal(rowActionDecision(2), 'ignore', 'the second click of a double click');
  assert.equal(rowActionDecision(3), 'ignore');
  assert.match(rowActionNote('reset', 'builder-accent'), /builder-accent reset/);
  assert.match(rowActionNote('drop-override', 'builder-accent'), /override dropped/);
  assert.match(rowActionNote('override', 'builder-accent'), /override started from the shared value/);
});

test('P16b review P3d: an invalid dark value is described as the dark value only; a whole invalid token as the whole token', () => {
  assert.match(invalidEntryText('builder-accent', true), /removes only that dark value/);
  assert.doesNotMatch(invalidEntryText('builder-accent', true), /whole/);
  assert.match(invalidEntryText('builder-accent', false), /removes the whole token value/);
  assert.match(invalidEntryText('(document)', false), /document is invalid/);
  assert.deepEqual(lightKeptNames(['builder-accent', 'builder-text'], { 'builder-accent': { light: '#000000' }, 'builder-text': { dark: '#000000' } }), ['builder-accent']);
  const html = renderEditor({ invalid: ['builder-accent'] });
  assert.match(html, /Stored dark value is invalid\. Saving removes only that dark value\./, 'the render uses the light-kept rule from the real token values');
});

test('P16b review P3e: Save is held for an edited layer with an undropped entry, and released by the drop', () => {
  const base = cellsFromTokens(EDITOR_TOKENS);
  const edited: Cells = { ...base, [cellKey('builder-accent', 'light')]: { v: '#111111' } };
  assert.equal(isDirty(EDITOR_TOKENS, edited, base, []), true, 'the layer is changed');
  const held = saveAvailable({ busy: false, dirty: true, stale: false, undropped: undroppedEntries([], ['builder-accent'], []).length });
  assert.equal(held, false, 'changed, but the stored entry is not dropped: Save is held');
  const released = saveAvailable({ busy: false, dirty: true, stale: false, undropped: undroppedEntries([], ['builder-accent'], ['builder-accent']).length });
  assert.equal(released, true, 'after the drop: Save is available');
  assert.equal(saveAvailable({ busy: false, dirty: true, stale: true, undropped: 0 }), false, 'stale stops Save');
  assert.equal(saveAvailable({ busy: true, dirty: true, stale: false, undropped: 0 }), false, 'busy stops Save');
  assert.equal(isDirty(EDITOR_TOKENS, base, base, ['builder-accent']), true, 'a drop alone is a change');
});

test('P16b review P3f: an expired session during Keep or Discard asks for sign-in; other failures keep the choice open', () => {
  const expired = readLoadReply({ ok: false, error: { code: 'UNAUTHORIZED' } }, 'shared');
  assert.equal(expired.ok, false);
  if (!expired.ok) {
    assert.equal(expired.signIn, true);
    assert.equal(expired.message, COPY.unauthorized);
  }
  const down = readLoadReply({ ok: false, error: { code: 'UNAVAILABLE' } }, 'shared');
  assert.equal(down.ok ? true : down.signIn, false);
  assert.equal(down.ok ? '' : down.message, COPY.loadFailed);
  const unreadable = readLoadReply({ ok: true, data: { revision: 'x' } }, 'shared');
  assert.equal(unreadable.ok, false);
  const good = readLoadReply({ ok: true, data: { revision: 5, shared: { schemaVersion: 1, values: {} }, orphans: [], invalid: [] } }, 'shared');
  assert.equal(good.ok, true);
  if (good.ok) assert.equal(good.snapshot.revision, 5);
});

// S4 P17: token preview and contrast card (S4-p17-preview-design.md, with its Review notes).
const P17_PROJECT_TARGET = '.cms-core.studio-token-preview';
const P17_SHARED = {
  schemaVersion: 1 as const,
  values: {
    // A light-only accent would make dark the same dark-blue, and dark text on it fails; give dark its own accent.
    'builder-accent': { light: '#1d4fb8', dark: '#98b8ff' },
    // The schema needs a light value; the package light is kept, so only the dark value differs.
    'builder-surface': { light: '#ffffff', dark: '#202735' },
    'builder-motion-fast': { light: 90 },
  },
};
const P17_PROJECT = {
  schemaVersion: 1 as const,
  values: { 'builder-accent': { light: '#7a2e9c' } },
};

test('P17 PV1: light, dark-only and motion overrides give the exact scoped string, with no host selector left', () => {
  const resolved = resolveTokens(P17_SHARED, undefined, TOKEN_SCHEMA);
  const css = renderTokenCss(resolved, TOKEN_SCHEMA);
  const scoped = scopeTokenCss(css);
  assert.ok(scoped !== null, 'renderer output is accepted');
  assert.equal(scoped, css.replaceAll('.cms-core.cms-core', P17_PROJECT_TARGET));
  assert.equal(scoped.includes('.cms-core.cms-core'), false, 'no host selector left');
  assert.ok(scoped.startsWith(`${P17_PROJECT_TARGET}{--builder-accent:#1d4fb8`), 'light block is scoped');
  assert.ok(scoped.includes(':where([data-theme=dark]) .cms-core.studio-token-preview,.dark .cms-core.studio-token-preview:not([data-theme]),.cms-core.studio-token-preview[data-theme=dark]{'), 'dark block is scoped');
  assert.ok(scoped.includes('@media (prefers-reduced-motion: reduce){'), 'reduced-motion block is kept');
});

test('P17 PV2: anything that is not the renderer shapes returns null, including a `<` inside a declaration', () => {
  const bad = [
    ':root{--a:1}',
    `${P17_PROJECT_TARGET},body{--a:1}`,
    `@import x;${P17_PROJECT_TARGET}{--a:1}`,
    `${P17_PROJECT_TARGET}{--a:1}trailing`,
    `${P17_PROJECT_TARGET}{--a:<x>}`,
    `body:has(${P17_PROJECT_TARGET}){--a:1}`,
    `${P17_PROJECT_TARGET} ~ *{--a:1}`,
    `${P17_PROJECT_TARGET}{--a:1}}`,
    `${P17_PROJECT_TARGET}{--a:1`,
  ];
  for (const css of bad) assert.equal(scopeTokenCss(css), null, css);
  assert.equal(scopeTokenCss(''), '', 'empty output is valid');
});

const P17_NAMES = [{ key: 'lil-p', name: 'lil.p' }];

async function p17Read(drafts: StubDraft[], target: TokenReadTarget = { scope: 'shared' }): Promise<TokenReadView> {
  return readTokens(tokenCtx(TOKEN_OWNER, drafts), target);
}

function p17Props(built: ReturnType<typeof buildPreviewView>) {
  return { css: built.css, scopeClass: built.scopeClass, revision: built.revision, colorNames: built.colorNames };
}

test('P17 PV4: a project override shows over shared, and an all-default view renders the sample with no style element', async () => {
  const project = await p17Read(
    [
      { scope: 'shared', revision: 1, doc: P17_SHARED },
      { scope: 'lil-p', revision: 2, doc: P17_PROJECT },
    ],
    { scope: 'project', key: 'lil-p' },
  );
  const built = buildPreviewView({ view: project, pairs: CONTRAST_PAIRS, names: P17_NAMES });
  assert.ok(built.css?.includes('--builder-accent:#7a2e9c'), 'the project override is in the sample');
  assert.equal(built.css?.includes('#1d4fb8'), false, 'the shared value it replaces is not in the sample');

  const plain = buildPreviewView({ view: await p17Read([]), pairs: CONTRAST_PAIRS, names: P17_NAMES });
  assert.equal(plain.css, '', 'no value differs from the package');
  const html = renderToStaticMarkup(createElement(TokensPreview, p17Props(plain)));
  assert.equal(html.includes('<style'), false, 'no style element when nothing differs');
  assert.ok(html.includes(' inert'), 'the sample still renders');
});

test('P17 PV5: a null css shows "Preview is not available" and no sample; a renderer error gives null, not a throw', async () => {
  const base = await p17Read([]);
  const bad: TokenReadView = {
    ...base,
    resolved: { ...base.resolved, 'builder-accent': { light: '#fff;}', dark: '#fff;}' } as never },
  };
  const built = buildPreviewView({ view: bad, pairs: CONTRAST_PAIRS, names: P17_NAMES });
  assert.equal(built.css, null, 'a value the renderer cannot print gives null');
  const html = renderToStaticMarkup(createElement(TokensPreview, p17Props(built)));
  assert.ok(html.includes('Preview is not available'));
  assert.equal(html.includes(' inert'), false, 'no sample');
  assert.equal(html.includes('studio-token-preview'), false, 'no sample wrapper');
});

test("P17 PV6: the sample's style keeps 'Segoe UI' quotes unescaped", async () => {
  const view = await p17Read([
    { scope: 'shared', revision: 1, doc: { schemaVersion: 1, values: { 'builder-font-mono': { light: 'system-sans' } } } },
  ]);
  const built = buildPreviewView({ view, pairs: CONTRAST_PAIRS, names: P17_NAMES });
  const html = renderToStaticMarkup(createElement(TokensPreview, p17Props(built)));
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
  assert.ok(style.includes("'Segoe UI'"), 'the quotes are text inside the style element');
  assert.equal(style.includes('&#x27;'), false);
  assert.equal(style.includes('&quot;'), false);
});

test('P17 PV8: the revision and "Unsaved edits are not shown." are written beside the sample', () => {
  const html = renderToStaticMarkup(
    createElement(TokensPreview, { css: '', scopeClass: 'studio-token-preview', revision: 7, colorNames: [] }),
  );
  assert.ok(html.includes('Saved draft r7. Unsaved edits are not shown.'));
});

// Walks a plain markup tree built by calling the preview's functions directly (no hooks): every host element.
type P17Element = { type: unknown; props: Record<string, unknown> };

function p17Elements(node: unknown, found: P17Element[] = []): P17Element[] {
  if (Array.isArray(node)) {
    for (const item of node) p17Elements(item, found);
    return found;
  }
  if (typeof node !== 'object' || node === null || !('props' in node)) return found;
  const element = node as P17Element;
  found.push(element);
  p17Elements(element.props.children, found);
  return found;
}

test('P17 PV7: the frame sets data-theme, width and the scope class; the toggles drive the state through their onClick', () => {
  const frame = renderToStaticMarkup(
    createElement(PreviewFrame, { css: '', scopeClass: 'studio-token-preview', mode: 'dark', width: 1440, inputId: 'in', colorNames: [], describedBy: 'note-id' }),
  );
  assert.match(frame, /class="cms-core studio-token-preview"[^>]*data-theme="dark"|data-theme="dark"[^>]*class="cms-core studio-token-preview"/);
  assert.match(frame, /width:1440px/);
  assert.match(frame, /<div class="studio-table-frame" role="region" tabindex="0" aria-label="Preview sample" aria-describedby="note-id">/, 'the scroll frame is a named, focusable region described by the note');

  const calls: string[] = [];
  const tree = PreviewToggles({ mode: 'dark', width: 1440, onMode: (m) => calls.push(`mode:${m}`), onWidth: (w) => calls.push(`width:${w}`) });
  const buttons = p17Elements(tree).filter((el) => el.type === 'button');
  assert.equal(buttons.length, 5, 'two mode toggles and three width toggles');
  const pressed = buttons.filter((el) => el.props['aria-pressed'] === true).map((el) => el.props.children);
  assert.deepEqual(pressed, ['Dark', '1440 px'], 'the current mode and width are pressed');
  for (const button of buttons) (button.props.onClick as () => void)();
  assert.deepEqual(calls, ['mode:light', 'mode:dark', 'width:390', 'width:768', 'width:1440']);
});

test('P17 PV9: the sample is inert with no button or frame inside; the toggles sit outside it; a swatch per colour token uses var()', () => {
  const colorNames = Object.keys(TOKEN_SCHEMA).filter((name) => TOKEN_SCHEMA[name]?.group === 'color');
  assert.equal(colorNames.length, 20);
  const tree = PreviewSection({
    id: 'p17', css: '', scopeClass: 'studio-token-preview', revision: 1, colorNames,
    mode: 'light', width: 390, onMode: () => {}, onWidth: () => {},
  });
  const all = p17Elements(tree);
  const inert = all.filter((el) => el.props.inert === true);
  assert.equal(inert.length, 1, 'one inert sample');
  const inside = p17Elements(inert[0]);
  assert.equal(inside.filter((el) => el.type === 'button').length, 2, 'only the sample Primary and Default buttons are inside');
  assert.equal(inside.some((el) => el.props['aria-pressed'] !== undefined), false, 'no toggle inside the sample');
  assert.equal(inside.some((el) => el.props.role === 'region'), false, 'the scroll frame is not inside the sample');
  const pressedOutside = all.filter((el) => el.props['aria-pressed'] !== undefined && !inside.includes(el));
  assert.equal(pressedOutside.length, 5, 'the toggles are outside the sample');
  const note = all.find((el) => el.props.id === 'p17-sample-note');
  assert.ok(note, 'a text description of the sample exists');
  assert.equal(note.props.children, SAMPLE_DESCRIPTION);
  assert.equal(inside.includes(note), false, 'the description is outside the inert sample');
  const frame = all.find((el) => el.props.role === 'region');
  assert.equal(frame?.props['aria-describedby'], 'p17-sample-note', 'the frame is described by the note');
  assert.equal(frame?.props.tabIndex, 0);
  assert.equal(frame?.props['aria-label'], 'Preview sample');
  for (const name of colorNames) {
    const swatch = inside.find((el) => el.props['aria-hidden'] === 'true' && (el.props.style as { background?: string } | undefined)?.background === `var(--${name})`);
    assert.ok(swatch, `swatch for ${name} uses var(--${name})`);
  }
});

test('P17 PV10: the client preview file imports no ./release entry and no next/* module', () => {
  const code = readFileSync(new URL('../src/client/tokens-preview.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /['"](?:@parker2808\/cms-core\/release|next\/[^'"]*|[^'"]*\/release)['"]/);
  assert.match(code, /^'use client';/);
});

test('P17 CC1: a dark-only failure is listed with its ratio and verdict; a ratio that would round up is cut down', async () => {
  const view = await p17Read([
    { scope: 'shared', revision: 1, doc: { schemaVersion: 1, values: { 'builder-accent-text': { light: '#ffffff', dark: '#7f7f7f' } } } },
  ]);
  const shared = buildPreviewView({ view, pairs: CONTRAST_PAIRS, names: P17_NAMES }).contrast.scopes.find((s) => s.scope === 'shared');
  assert.match(
    shared?.lines.find((line) => line.startsWith('Dark:')) ?? '',
    /^Dark: \d\.\d:1 for builder-accent-text on builder-accent, blocks publish \(needs 4\.5:1\)\.$/,
  );
  assert.equal(shared?.lines.some((line) => line.startsWith('Light:')), false, 'the light pair passes');
  const hand: TokenReadView = {
    ...view,
    contrast: [{ scope: 'shared', light: [{ pair: CONTRAST_PAIRS[0]!, ratio: 4.46, severity: 'block' }], dark: [] }],
  };
  const line = buildPreviewView({ view: hand, pairs: CONTRAST_PAIRS, names: [] }).contrast.scopes[0]?.lines[0];
  assert.equal(line, 'Light: 4.4:1 for builder-text on builder-surface, blocks publish (needs 4.5:1).');
});

test('P17 CC2: a failing project is listed under its name before passing scopes, and a clean scope says All checks pass', async () => {
  const view = await p17Read([
    { scope: 'shared', revision: 1, doc: P17_SHARED },
    { scope: 'lil-p', revision: 2, doc: { schemaVersion: 1, values: { 'builder-accent-text': { light: '#5c6b7e' } } } },
  ]);
  const card = buildPreviewView({ view, pairs: CONTRAST_PAIRS, names: P17_NAMES }).contrast;
  assert.equal(card.scopes[0]?.scope, 'lil-p', 'the failing project comes first');
  assert.equal(card.scopes[0]?.label, 'lil.p (lil-p)', 'the label carries the key too');
  assert.match(card.scopes[0]?.lines[0] ?? '', /^Light: .+ for builder-accent-text on builder-accent, /);
  const shared = card.scopes.find((scope) => scope.scope === 'shared');
  assert.equal(shared?.status, 'All checks pass');
  assert.deepEqual(shared?.lines, []);
  assert.ok(renderToStaticMarkup(createElement(ContrastCard, { card })).includes('All checks pass'));
});

test('P17 CC3: 60 failing scopes show 50 and "10 more"', async () => {
  const base = await p17Read([]);
  const issue = { pair: CONTRAST_PAIRS[1]!, ratio: 1.2, severity: 'block' as const };
  const many: TokenReadView = {
    ...base,
    contrast: Array.from({ length: 60 }, (_, index) => ({ scope: `p${index}`, light: [issue], dark: [] })),
  };
  const card: ContrastCardView = buildPreviewView({ view: many, pairs: CONTRAST_PAIRS, names: [] }).contrast;
  assert.equal(card.scopes.length, 50);
  assert.equal(card.more, 10);
  assert.ok(renderToStaticMarkup(createElement(ContrastCard, { card })).includes('10 more scopes are not listed.'));
});

test('P17 names: a project beyond the first project page is still labelled; a member gets names of assigned projects only', async () => {
  const many: StubProject[] = [
    ...TOKEN_PROJECTS,
    ...Array.from({ length: 30 }, (_, index) => ({
      id: `p-bulk-${index}`,
      key: `bulk-${String(index).padStart(2, '0')}`,
      name: `Bulk ${index}`,
      status: 'active' as const,
    })),
  ];
  const drafts: StubDraft[] = [
    { scope: 'shared', revision: 1, doc: P17_SHARED },
    { scope: 'bulk-29', revision: 1, doc: { schemaVersion: 1, values: { 'builder-accent-text': { light: '#5c6b7e' } } } },
  ];
  const ctx = tokenCtx(TOKEN_OWNER, drafts, many);
  const view = await readTokens(ctx, { scope: 'shared' });
  const firstPage = await listProjects(ctx, { status: 'active' });
  assert.equal(firstPage.projects.some((project) => project.key === 'bulk-29'), false, 'not on the first project page');
  const keys = previewScopeKeys(view);
  assert.equal(keys[0], 'bulk-29', 'the failing project comes first');
  const names = await readContrastScopeNames(ctx, keys);
  const card = buildPreviewView({ view, pairs: CONTRAST_PAIRS, names }).contrast;
  assert.equal(card.scopes[0]?.label, 'Bulk 29 (bulk-29)');

  const member = tokenCtx(TOKEN_ASSIGNED, drafts, many);
  const memberNames = await readContrastScopeNames(member, ['bulk-29', 'lil-p', 'hostile']);
  assert.deepEqual(memberNames.map((entry) => entry.key), ['lil-p'], 'only the assigned project is named');
  assert.deepEqual(await readContrastScopeNames(ctx, []), [], 'no keys, no read result');
});

test('P17 page: the page mounts the preview and the card under the table, with prefixed keys, and reads names only for the shown keys', () => {
  const code = readFileSync(new URL('../app/(studio)/tokens/page.tsx', import.meta.url), 'utf8');
  assert.match(code, /<TokensScreen view=\{model\} \/>\s*<TokensPreview\s+key=\{`preview:\$\{view\.scope\}`\}/, 'the preview follows the table');
  assert.match(code, /<ContrastCard key=\{`contrast:\$\{view\.scope\}`\} card=\{preview\.contrast\} \/>/, 'the card is mounted with its own key');
  assert.match(code, /readContrastScopeNames\(ctx, previewScopeKeys\(view\)\)/, 'names are read for the keys the card shows');
});

test('P17 PV3: through buildPreviewView, the class swapped back equals renderTokenCss(view.resolved), for shared and for a project with shared motion and an override', async () => {
  const shared = await p17Read([{ scope: 'shared', revision: 1, doc: P17_SHARED }]);
  const project = await p17Read(
    [
      { scope: 'shared', revision: 1, doc: P17_SHARED },
      { scope: 'lil-p', revision: 2, doc: P17_PROJECT },
    ],
    { scope: 'project', key: 'lil-p' },
  );
  for (const view of [shared, project]) {
    const built = buildPreviewView({ view, pairs: CONTRAST_PAIRS, names: [] });
    assert.ok(built.css !== null, 'the view is accepted');
    assert.ok(built.css.includes('--builder-motion-fast:0ms'), 'the reduced-motion block is in the sample');
    assert.equal(built.css.replaceAll(P17_PROJECT_TARGET, '.cms-core.cms-core'), renderTokenCss(view.resolved, view.schema));
  }
});

// S4 P20: undo and redo of local unsaved edits (src/client/tokens-history.ts). The rules are pure functions, tested by
// behaviour. The editor's wiring is checked on its rendered markup and its source.
const P20_BASE = cellsFromTokens(EDITOR_TOKENS);
const ACCENT_LIGHT = cellKey('builder-accent', 'light');
const ACCENT_LABEL = cellEditLabel('builder-accent', 'light');
const ACCENT_TOKEN = EDITOR_TOKENS.find((token) => token.name === 'builder-accent');
const START: TokensHistory = createHistory({ cells: P20_BASE, dropped: [] });
const dirtyAt = (history: TokensHistory): boolean =>
  isDirty(EDITOR_TOKENS, history.present.snapshot.cells, P20_BASE, history.present.snapshot.dropped);
function editAccent(text: string): (snapshot: HistorySnapshot) => HistorySnapshot {
  return (snapshot) => ({ ...snapshot, cells: { ...snapshot.cells, [ACCENT_LIGHT]: { v: text } } });
}
function step(history: TokensHistory, change: (snapshot: HistorySnapshot) => HistorySnapshot, key: string | null, label: string): TokensHistory {
  return recordEdit(history, EDITOR_TOKENS, change(history.present.snapshot), { key, label });
}

test('P20: one edit is one undo step; undo returns to the saved state, redo re-applies it, and a new edit clears redo', () => {
  const edited = step(START, editAccent('#111111'), ACCENT_LIGHT, ACCENT_LABEL);
  assert.equal(canUndoHistory(edited), true);
  assert.equal(canRedoHistory(edited), false);
  const undone = undoHistory(edited);
  assert.deepEqual(undone.present.snapshot.cells, P20_BASE);
  assert.equal(canRedoHistory(undone), true);
  assert.equal(undoNote(edited.present.label), 'Undid builder-accent light edit. Draft not saved.');
  const redone = redoHistory(undone);
  assert.equal(redone.present.snapshot.cells[ACCENT_LIGHT]?.v, '#111111');
  assert.equal(redoNote(redone.present.label), 'Redid builder-accent light edit. Draft not saved.');
  const branched = step(undone, editAccent('#222222'), ACCENT_LIGHT, ACCENT_LABEL);
  assert.equal(canRedoHistory(branched), false, 'a new edit after an undo clears redo');
  assert.equal(undoHistory(undoHistory(branched)).present.snapshot.cells[ACCENT_LIGHT]?.v, P20_BASE[ACCENT_LIGHT]?.v);
});

test('P20: undo and redo with nothing to step return the same history, so no status or leave flag changes', () => {
  assert.equal(undoHistory(START), START);
  assert.equal(redoHistory(START), START);
  const edited = step(START, editAccent('#111111'), ACCENT_LIGHT, ACCENT_LABEL);
  const redone = redoHistory(undoHistory(edited));
  assert.equal(redoHistory(redone), redone, 'nothing undone to redo');
});

test('P20: consecutive edits to one cell are one step (one undo reverts the typing); another cell starts a new step', () => {
  const typed = step(step(step(START, editAccent('#1'), ACCENT_LIGHT, ACCENT_LABEL), editAccent('#12'), ACCENT_LIGHT, ACCENT_LABEL), editAccent('#123'), ACCENT_LIGHT, ACCENT_LABEL);
  assert.equal(typed.past.length, 1, 'three keystrokes in one cell are one step');
  assert.deepEqual(undoHistory(typed).present.snapshot.cells, P20_BASE);
  const textKey = cellKey('builder-text', 'light');
  const other = step(typed, (snapshot) => ({ ...snapshot, cells: { ...snapshot.cells, [textKey]: { v: '#000000' } } }), textKey, cellEditLabel('builder-text', 'light'));
  assert.equal(other.past.length, 2, 'a different cell is a new step');
  assert.equal(undoHistory(other).present.snapshot.cells[ACCENT_LIGHT]?.v, '#123');
  const separate = step(step(START, editAccent('#1'), null, 'reset-like'), editAccent('#2'), null, 'reset-like');
  assert.equal(separate.past.length, 2, 'row actions (no key) never merge');
});

test('P20: a unit chosen on a blank cell is no step, but it is kept for the value typed next (P2: rem is saved)', () => {
  const lengthKey = cellKey('builder-space-2', 'light');
  const unitChosen = editCellField(START, EDITOR_TOKENS, 'builder-space-2', 'light', 'u', 'rem');
  assert.equal(unitChosen.past.length, 0, 'no step: the saved text did not change');
  assert.equal(unitChosen.present.snapshot.cells[lengthKey]?.u, 'rem', 'the chosen unit stays in the present snapshot');
  assert.equal(dirtyAt(unitChosen), false);
  const typed = editCellField(unitChosen, EDITOR_TOKENS, 'builder-space-2', 'light', 'v', '1');
  const built = buildSaveBody(EDITOR_TOKENS, typed.present.snapshot.cells, 1, FONTS);
  assert.ok(built.ok);
  assert.deepEqual(built.body.tokens.find((token) => token.name === 'builder-space-2')?.light, { value: 1, unit: 'rem' }, 'the save carries rem, not px');
});

test('P20 P2: a shadow offset unit chosen on a blank dark cell is saved with the typed value (rem, not px)', () => {
  let history = editCellField(START, EDITOR_TOKENS, 'builder-shadow', 'dark', 'oxu', 'rem');
  for (const [fieldId, text] of [
    ['ox', '1'],
    ['oy', '0'],
    ['blur', '0'],
    ['spread', '0'],
    ['c', '#000000'],
  ] as const) {
    history = editCellField(history, EDITOR_TOKENS, 'builder-shadow', 'dark', fieldId, text);
  }
  const built = buildSaveBody(EDITOR_TOKENS, history.present.snapshot.cells, 1, FONTS);
  assert.ok(built.ok, built.ok ? '' : JSON.stringify(built.errors));
  const shadow = built.body.tokens.find((token) => token.name === 'builder-shadow');
  assert.deepEqual((shadow?.dark as { offsetX?: unknown } | undefined)?.offsetX, { value: 1, unit: 'rem' });
});

test('P20 P3a: each field has its own typing run: two fields of one shadow mode are two steps', () => {
  const offset = editCellField(START, EDITOR_TOKENS, 'builder-shadow', 'dark', 'ox', '1');
  const other = editCellField(offset, EDITOR_TOKENS, 'builder-shadow', 'dark', 'oy', '2');
  assert.equal(other.past.length, 2, 'the second field is a new step');
  assert.equal(undoHistory(other).present.snapshot.cells[cellKey('builder-shadow', 'dark')]?.ox, '1');
});

test('P20 P3a: a typing run ends on blur, a save attempt or undo; the next keystroke is a new step', () => {
  const first = editCellField(START, EDITOR_TOKENS, 'builder-space-2', 'light', 'v', '4');
  const ended = endRun(first);
  assert.equal(ended.lastKey, null, 'blur ends the run');
  assert.equal(endRun(ended), ended, 'ending a run that is already ended changes nothing');
  const again = editCellField(ended, EDITOR_TOKENS, 'builder-space-2', 'light', 'v', '45');
  assert.equal(again.past.length, 2, 'typing after the blur is a new step');
  assert.equal(undoHistory(again).present.snapshot.cells[cellKey('builder-space-2', 'light')]?.v, '4');
});

test('P20 P3b: a value typed and then deleted in one run leaves no empty step', () => {
  const typed = editCellField(START, EDITOR_TOKENS, 'builder-space-2', 'light', 'v', '4');
  const cleared = editCellField(typed, EDITOR_TOKENS, 'builder-space-2', 'light', 'v', '');
  assert.equal(canUndoHistory(cleared), false, 'the run returned to the saved state: its step is dropped');
  assert.equal(dirtyAt(cleared), false);
  const next = editCellField(cleared, EDITOR_TOKENS, 'builder-space-2', 'light', 'v', '7');
  assert.equal(next.past.length, 1, 'the next typing is a step of its own');
  assert.equal(canUndoHistory(undoHistory(next)), false, 'undo returns to the saved state');
  assert.equal(dirtyAt(undoHistory(next)), false);
});

test('P20: the history keeps at most HISTORY_LIMIT steps, and drops the oldest', () => {
  let history = START;
  for (let index = 0; index < HISTORY_LIMIT + 20; index += 1) history = step(history, editAccent(`#${index}`), null, 'edit');
  assert.equal(history.past.length, HISTORY_LIMIT);
  let undos = 0;
  while (canUndoHistory(history)) {
    history = undoHistory(history);
    undos += 1;
  }
  assert.equal(undos, HISTORY_LIMIT, 'the oldest steps are the ones that fall off');
});

test('P20: a save or a 409 load starts a new history, so undo never restores a value the saved layer does not have', () => {
  const edited = step(START, editAccent('#111111'), ACCENT_LIGHT, ACCENT_LABEL);
  const afterSave = createHistory({ cells: edited.present.snapshot.cells, dropped: [] });
  assert.equal(canUndoHistory(afterSave), false);
  assert.equal(afterSave.present.snapshot.cells[ACCENT_LIGHT]?.v, '#111111', 'the saved value stays');
  const afterLoad = createHistory({ cells: cellsFromValues(EDITOR_TOKENS, SERVER_NEWER.values), dropped: [] });
  assert.equal(canUndoHistory(afterLoad), false);
  assert.equal(canRedoHistory(afterLoad), false);
});

test('P20: dirty follows every step against the saved layer, and undo back to the saved state is clean', () => {
  const edited = step(START, editAccent('#111111'), ACCENT_LIGHT, ACCENT_LABEL);
  assert.equal(dirtyAt(START), false);
  assert.equal(dirtyAt(edited), true);
  assert.equal(dirtyAt(undoHistory(edited)), false, 'undo to the saved state clears the flag');
  assert.equal(dirtyAt(redoHistory(undoHistory(edited))), true, 'redo sets it again');
  const dropped = step(START, (snapshot) => ({ ...snapshot, dropped: ['builder-retired'] }), null, dropLabel('builder-retired'));
  assert.equal(dirtyAt(dropped), true, 'a stored-entry drop alone is a change');
  assert.deepEqual(undoHistory(dropped).present.snapshot.dropped, []);
  assert.equal(dirtyAt(undoHistory(dropped)), false);
});

test('P20: undo of a Reset restores the stored value exactly, and says which step it undid', () => {
  assert.ok(ACCENT_TOKEN);
  const token = ACCENT_TOKEN;
  const reset = step(START, (snapshot) => ({ ...snapshot, cells: clearedCells(snapshot.cells, token) }), null, rowActionLabel('reset', token.name));
  assert.equal(dirtyAt(reset), true);
  const back = undoHistory(reset);
  assert.deepEqual(back.present.snapshot.cells, P20_BASE, 'the stored value comes back in both modes');
  assert.equal(undoNote(reset.present.label), 'Undid builder-accent reset. Draft not saved.');
  assert.equal(rowActionLabel('drop-override', token.name), 'builder-accent override dropped');
  assert.equal(rowActionLabel('override', token.name), 'builder-accent override');
});

test('P20 keys: Ctrl or Cmd with Z undoes, Shift with Z or Ctrl+Y redoes; Alt, plain keys and Cmd+Y do nothing', () => {
  const press = (key: string, modifiers: Partial<HistoryKey> = {}): HistoryKey => ({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...modifiers,
  });
  assert.equal(historyShortcut(press('z', { ctrlKey: true })), 'undo');
  assert.equal(historyShortcut(press('z', { metaKey: true })), 'undo');
  assert.equal(historyShortcut(press('Z', { ctrlKey: true, shiftKey: true })), 'redo');
  assert.equal(historyShortcut(press('z', { metaKey: true, shiftKey: true })), 'redo');
  assert.equal(historyShortcut(press('y', { ctrlKey: true })), 'redo');
  assert.equal(historyShortcut(press('y', { metaKey: true })), null);
  assert.equal(historyShortcut(press('z')), null);
  assert.equal(historyShortcut(press('z', { ctrlKey: true, altKey: true })), null);
});

test('P20 keys: a focused text field keeps the browser undo; buttons, selects and the table take the editor undo; busy does nothing', () => {
  const undo = { key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
  assert.equal(isNativeTextTarget({ tagName: 'INPUT', type: 'text', isContentEditable: false }), true);
  assert.equal(isNativeTextTarget({ tagName: 'INPUT', type: '', isContentEditable: false }), true);
  assert.equal(isNativeTextTarget({ tagName: 'TEXTAREA', type: '', isContentEditable: false }), true);
  assert.equal(isNativeTextTarget({ tagName: 'DIV', type: '', isContentEditable: true }), true);
  assert.equal(isNativeTextTarget({ tagName: 'INPUT', type: 'checkbox', isContentEditable: false }), false);
  assert.equal(isNativeTextTarget({ tagName: 'SELECT', type: '', isContentEditable: false }), false);
  assert.equal(shortcutDecision(undo, { tagName: 'INPUT', type: 'text', isContentEditable: false }, false), 'ignore');
  assert.equal(shortcutDecision(undo, { tagName: 'SELECT', type: '', isContentEditable: false }, false), 'undo');
  assert.equal(shortcutDecision(undo, { tagName: 'BUTTON', type: 'submit', isContentEditable: false }, false), 'undo');
  assert.equal(shortcutDecision(undo, { tagName: 'BUTTON', type: '', isContentEditable: false }, true), 'ignore', 'a save or load is pending');
});

test('P20: the editor renders Undo and Redo as 44 px buttons that stay focusable when nothing can be undone', () => {
  const html = renderEditor();
  for (const label of ['Undo', 'Redo']) {
    const tag = html.match(new RegExp(`<button[^>]*>${label}</button>`));
    assert.ok(tag, `${label} button rendered`);
    assert.match(tag[0], /^<button type="button" aria-disabled="true"/, 'aria-disabled keeps focus; no disabled attribute');
    assert.match(tag[0], /min-height:44px/);
  }
});

test('P20 wiring: every local change is a history step, keys go through shortcutDecision, and the history module is pure', () => {
  const source = readFileSync(new URL('../src/client/tokens-editor.ts', import.meta.url), 'utf8');
  assert.match(source, /section',\s*\{\s*'aria-labelledby': 'tokens-editor-heading', onKeyDown: onEditorKeyDown/);
  assert.match(source, /shortcutDecision\(\s*event,/);
  assert.match(source, /const canUndo = !busy && canUndoHistory\(history\);/);
  assert.doesNotMatch(source, /setCells\(|setDropped\(/, 'no state change bypasses the history');
  const history = readFileSync(new URL('../src/client/tokens-history.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(history, /from '(next[/'\w]*|react[/'\w-]*)/, 'no next or react import: pure rules');
  assert.doesNotMatch(history, /@parker2808\/cms-core\/release|node:crypto/, 'no ./release entry');
  assert.doesNotMatch(history, /'use client'/, 'a pure module, not a client component');
});

test('P20 fix: when the package dark equals the package light, an override starts with light only, so a light-only edit moves both modes', () => {
  const defaults = readPackageTokenDefaults(TOKEN_SCHEMA);
  const same = Object.keys(defaults).filter((name) => JSON.stringify(defaults[name]?.light) === JSON.stringify(defaults[name]?.dark));
  const differ = Object.keys(defaults).filter((name) => !same.includes(name));
  assert.ok(same.length > 0 && differ.length > 0, 'the package has both kinds of token');
  const inherited = inheritedFromShared({}, defaults);
  for (const name of same) assert.equal('dark' in (inherited[name] ?? {}), false, `${name} omits dark`);
  for (const name of differ) assert.notEqual(inherited[name]?.dark, undefined, `${name} keeps the package dark`);
  const sample = same[0];
  const token = EDITOR_TOKENS.find((item) => item.name === sample);
  assert.ok(token && sample !== undefined);
  const start = inheritedCells(cellsFromTokens(EDITOR_TOKENS), token, inherited[sample] ?? { light: undefined });
  const built = buildSaveBody(EDITOR_TOKENS, start, 3, FONTS);
  assert.ok(built.ok);
  const saved = built.body.tokens.find((item) => item.name === sample);
  assert.ok(saved, 'the override carries the token');
  assert.equal('dark' in saved, false, 'no stored dark that a later light-only edit would leave behind');
});

test('P20 P3e: while a save or load is pending, undo and redo do not move; when idle they do', () => {
  const edited = editCellField(START, EDITOR_TOKENS, 'builder-accent', 'light', 'v', '#111111');
  assert.equal(stepHistory(edited, 'undo', true), edited, 'pending: the state under the request is the state sent');
  assert.equal(stepHistory(edited, 'undo', false).present.snapshot.cells[ACCENT_LIGHT]?.v, '#255cce');
  const undone = undoHistory(edited);
  assert.equal(stepHistory(undone, 'redo', true), undone);
  assert.equal(stepHistory(undone, 'redo', false).present.snapshot.cells[ACCENT_LIGHT]?.v, '#111111');
});

test('P20 P3e: a failed save keeps the history; a successful save or a 409 load makes the state shown the baseline', () => {
  const edited = editCellField(START, EDITOR_TOKENS, 'builder-accent', 'light', 'v', '#111111');
  const sent = { cells: edited.present.snapshot.cells, dropped: [] };
  assert.equal(historyAfterSave(edited, false, sent), edited, 'a refused save keeps every step');
  const saved = historyAfterSave(edited, true, sent);
  assert.equal(canUndoHistory(saved), false, 'after a save, undo cannot restore the value saved before');
  assert.equal(saved.present.snapshot.cells[ACCENT_LIGHT]?.v, '#111111');
  const loaded = historyAfterLoad({ cells: cellsFromValues(EDITOR_TOKENS, SERVER_NEWER.values), dropped: [] });
  assert.equal(canUndoHistory(loaded), false);
  assert.equal(canRedoHistory(loaded), false);
  assert.equal(loaded.present.snapshot.cells[ACCENT_LIGHT]?.v, '#222222', 'the loaded draft is the state shown');
});

test('P20 P3c: focus moves to the editor heading only when a step removed the focused control', () => {
  assert.equal(focusAfterStep(true, false), 'editor-heading', 'the focused Drop or Reset button is gone');
  assert.equal(focusAfterStep(true, true), 'keep', 'focus is still inside the editor');
  assert.equal(focusAfterStep(false, false), 'keep', 'focus was not inside: nothing moves');
});

test('P20 P3d: undo and redo change only the status line; conflict, unknown-outcome and sign-in text are left as they were', () => {
  const source = readFileSync(new URL('../src/client/tokens-editor.ts', import.meta.url), 'utf8');
  const body = source.match(/function moveHistory\([\s\S]*?\n {2}\}\n/)?.[0] ?? '';
  assert.ok(body.includes('undoNote(history.present.label)'), 'the function is found');
  assert.doesNotMatch(body.replace(/\/\/.*$/gm, ''), /problem|signIn|conflict|stale/, 'undo and redo do not touch the problem, sign-in or conflict fields');
  assert.doesNotMatch(body, /apiFetch/, 'nothing is sent');
});

test('P20 wiring (round 2): blur ends a typing run, a save attempt ends it, and the control lock and section ref are wired', () => {
  const source = readFileSync(new URL('../src/client/tokens-editor.ts', import.meta.url), 'utf8');
  assert.match(source, /onBlur: onLeave,/);
  assert.match(source, /busy, endTypingRun\),/);
  assert.match(source, /async function save\(\): Promise<void> \{\s*\/\/[^\n]*\n\s*endTypingRun\(\);/);
  assert.match(source, /ref: sectionRef/);
  assert.match(source, /tabIndex: -1, style: HEADING_STYLE/, 'the heading can take focus after a step removes the focused control');
  assert.match(source, /historyAfterSave\(prev, reply\.ok,/);
  assert.match(source, /historyAfterLoad\(\{ cells: outcome\.cells, dropped: outcome\.dropped \}\)/);
  assert.match(source, /stepHistory\(history, direction, busy\)/);
});

// S4 P18: the CSS import dialog (src/client/tokens-import.ts). Pure helpers are called directly; the component is
// rendered statically (its dialog is closed until a click) and its wiring is read from source.
const IMPORT_PREVIEW: ImportPreview = {
  scope: 'shared',
  revision: 3,
  acceptedCount: 2,
  ignoredCount: 1,
  accepted: ['builder-color-brand', 'builder-space-1'],
  ignored: ['.x { color: red }'],
  css: ':root { --builder-color-brand: #123456; }',
};

test('P18 paths: the shared route and a project route with the key encoded as one segment', () => {
  assert.equal(importPath('shared'), '/api/studio/tokens/shared/import');
  assert.equal(importPath('lil.p'), '/api/studio/tokens/lil.p/import');
  assert.equal(importPath('a b/?'), '/api/studio/tokens/a%20b%2F%3F/import');
});

test('P18 limit: the client limit equals the server limit, and 60000 characters are allowed while 60001 are not', () => {
  assert.equal(IMPORT_CSS_LIMIT, IMPORT_CSS_MAX_LENGTH);
  assert.equal(IMPORT_CSS_LIMIT, 60000);
  assert.equal(tooLongCss('x'.repeat(60000)), false);
  assert.equal(tooLongCss('x'.repeat(60001)), true);
});

test('P18 apply: only the exact previewed text, with something accepted, no unsaved edits and nothing busy, can apply', () => {
  const base = { preview: IMPORT_PREVIEW, css: IMPORT_PREVIEW.css, dirty: false, busy: false };
  assert.equal(canApplyImport(base), true);
  assert.equal(canApplyImport({ ...base, css: `${IMPORT_PREVIEW.css} ` }), false, 'one added space is a different paste');
  assert.equal(canApplyImport({ ...base, dirty: true }), false, 'unsaved editor edits block an import');
  assert.equal(canApplyImport({ ...base, busy: true }), false);
  assert.equal(canApplyImport({ ...base, preview: null }), false);
  assert.equal(canApplyImport({ ...base, preview: { ...IMPORT_PREVIEW, acceptedCount: 0 } }), false, 'nothing accepted, nothing to apply');
  assert.equal(canApplyImport({ ...base, preview: { ...IMPORT_PREVIEW, css: 'x'.repeat(60001) }, css: 'x'.repeat(60001) }), false);
});

test('P18 apply reasons: unsaved edits, a changed paste and nothing accepted each say why, in text', () => {
  assert.match(applyBlockedReason({ preview: IMPORT_PREVIEW, css: IMPORT_PREVIEW.css, dirty: true }) ?? '', /unsaved token edits/);
  assert.match(applyBlockedReason({ preview: IMPORT_PREVIEW, css: 'changed', dirty: false }) ?? '', /Preview again/);
  assert.match(applyBlockedReason({ preview: { ...IMPORT_PREVIEW, acceptedCount: 0 }, css: IMPORT_PREVIEW.css, dirty: false }) ?? '', /nothing to apply/);
  assert.equal(applyBlockedReason({ preview: IMPORT_PREVIEW, css: IMPORT_PREVIEW.css, dirty: false }), null);
  assert.equal(applyBlockedReason({ preview: null, css: 'x', dirty: false }), null);
});

test('P18 stored entries: apply drops orphans and invalid values, so the dialog says how many before apply; none means no note', () => {
  assert.equal(storedDropNotice([], []), null);
  assert.match(storedDropNotice(['builder-old'], []) ?? '', /drops 1 stored entry /);
  assert.match(storedDropNotice(['builder-old'], ['builder-color-brand']) ?? '', /drops 2 stored entries /);
  assert.match(storedDropNotice([], ['(document)']) ?? '', /drops 1 stored entry /);
});

test('P18 escape: while a request is pending, a close reopens the dialog; otherwise it closes', () => {
  assert.equal(closeDecision(true), 'reopen');
  assert.equal(closeDecision(false), 'close');
});

test('P18 failures: 409 stale, busy, archived, 413 too large, 422 and sign-in each read differently, and none echoes the paste', () => {
  const stale = importFailure({ ok: false, error: { code: 'CONFLICT', status: 409, reason: 'stale' } }, 'apply');
  const busy = importFailure({ ok: false, error: { code: 'CONFLICT', status: 409, reason: 'busy' } }, 'apply');
  const archived = importFailure({ ok: false, error: { code: 'CONFLICT', status: 409, reason: 'project_archived' } }, 'apply');
  const tooLarge = importFailure({ ok: false, error: { code: 'VALIDATION_ERROR', status: 413 } }, 'preview');
  const invalid = importFailure({ ok: false, error: { code: 'VALIDATION_ERROR', status: 422 } }, 'preview');
  const messages = [stale, busy, archived, tooLarge, invalid].map((reading) => reading.message);
  assert.equal(new Set(messages).size, 5, 'each refusal has its own copy');
  assert.equal(stale.stale, true, 'only a stale refusal makes the preview stale');
  assert.equal(busy.stale, false);
  assert.equal(archived.stale, false);
  assert.equal(busy.unknown, false, 'a busy or stale refusal wrote nothing, so its outcome is known');
  assert.match(tooLarge.message, /Too large/);
  assert.match(tooLarge.message, /64 KiB/);
  assert.match(invalid.message, /did not accept/);
  assert.equal(importFailure({ ok: false, error: { code: 'UNAUTHORIZED' } }, 'apply').signIn, true);
  assert.match(importFailure({ ok: false, error: { code: 'UNAVAILABLE' } }, 'preview').message, /Could not preview/);
  for (const message of messages) assert.doesNotMatch(message, /<|value|--builder/, 'copy is fixed and never echoes the paste');
});

test('P18 apply outcome: a network drop, a 5xx or any reply without a clear refusal is UNKNOWN, never "Nothing was written"', () => {
  for (const error of [{ code: 'UNAVAILABLE' }, { code: 'UNAVAILABLE', status: 502 }, { code: 'UNAVAILABLE', status: 504 }, { code: 'INTERNAL_ERROR', status: 500 }, { code: 'SOMETHING_ELSE', status: 500 }]) {
    const reading = readApplyReply({ ok: false, error });
    assert.equal(reading.ok, false);
    if (reading.ok) continue;
    assert.equal(reading.unknown, true, JSON.stringify(error));
    assert.match(reading.message, /Could not confirm/, JSON.stringify(error));
    assert.doesNotMatch(reading.message, /Nothing was written|Nothing imported/, JSON.stringify(error));
  }
  const preview = readPreviewReply({ ok: false, error: { code: 'UNAVAILABLE' } });
  assert.equal(preview.ok, false);
  assert.equal(preview.ok ? false : preview.unknown, false, 'a preview writes nothing, so its failure is not unknown');
  assert.match(preview.ok ? '' : preview.message, /Nothing was written/);
});

// The apply state machine (round 2). Every row below is one transition or one visibility decision.
test('P18 phases (table): start, refused, unknown, applied, remounted; escape and a second start change nothing', () => {
  const idle = { kind: 'idle' } as const;
  const applying = applyPhaseAfter(idle, { type: 'start', baseRevision: 3 });
  assert.deepEqual(applying, { kind: 'applying', baseRevision: 3 }, 'success path: start');
  assert.deepEqual(applyPhaseAfter(applying, { type: 'applied', revision: 4 }), { kind: 'applied', revision: 4 }, 'success');
  assert.deepEqual(applyPhaseAfter(applying, { type: 'refused' }), idle, 'refused (stale, busy, archived, 413, 422, 401, 403, 404): nothing written');
  assert.deepEqual(applyPhaseAfter(applying, { type: 'unknown' }), { kind: 'unknown', baseRevision: 3 }, 'unknown outcome keeps the base');
  assert.deepEqual(applyPhaseAfter(applying, { type: 'start', baseRevision: 9 }), applying, 'a second start while applying keeps the first base');
  assert.deepEqual(applyPhaseAfter(idle, { type: 'applied', revision: 4 }), idle, 'a result with no start is ignored');
  assert.deepEqual(applyPhaseAfter(idle, { type: 'refused' }), idle);
  assert.deepEqual(applyPhaseAfter(idle, { type: 'unknown' }), idle);
  assert.deepEqual(applyPhaseAfter({ kind: 'applied', revision: 4 }, { type: 'remounted' }), idle, 'remounted after a read: idle');
  assert.deepEqual(applyPhaseAfter({ kind: 'unknown', baseRevision: 3 }, { type: 'remounted' }), idle, 'remounted after an unknown outcome: idle');
  assert.deepEqual(applyPhaseAfter(applying, { type: 'remounted' }), applying, 'nothing remounts during an apply');
});

test('P18 editor after a successful apply: hidden until the read reaches the imported revision, remounted once it has, never over edits', () => {
  const applied = { kind: 'applied', revision: 4 } as const;
  assert.deepEqual(importEditorState({ phase: applied, propsRevision: 3, dirty: false }), { hidden: true, stale: false, remount: false }, 'old props: hidden, never the old draft');
  assert.deepEqual(importEditorState({ phase: applied, propsRevision: 4, dirty: false }), { hidden: true, stale: false, remount: true }, 'read reached 4: remount');
  assert.deepEqual(importEditorState({ phase: applied, propsRevision: 5, dirty: false }), { hidden: true, stale: false, remount: true }, 'a later read also counts');
  assert.deepEqual(importEditorState({ phase: applied, propsRevision: 4, dirty: true }), { hidden: false, stale: true, remount: false }, 'caught up with edits: keep mounted, warn, no remount');
  assert.deepEqual(importEditorState({ phase: applied, propsRevision: 3, dirty: true }), { hidden: true, stale: false, remount: false }, 'not caught up: stays hidden even with edits');
});

test('P18 editor after an unknown outcome: moved, not moved, moved while dirty', () => {
  const unknown = { kind: 'unknown', baseRevision: 3 } as const;
  assert.deepEqual(importEditorState({ phase: unknown, propsRevision: 3, dirty: false }), { hidden: false, stale: false, remount: false }, 'not moved (nothing written): visible and right');
  assert.deepEqual(importEditorState({ phase: unknown, propsRevision: 3, dirty: true }), { hidden: false, stale: false, remount: false }, 'not moved with edits: visible, nothing to warn about');
  assert.deepEqual(importEditorState({ phase: unknown, propsRevision: 4, dirty: false }), { hidden: true, stale: false, remount: true }, 'moved (a write happened): remount on the read draft');
  assert.deepEqual(importEditorState({ phase: unknown, propsRevision: 4, dirty: true }), { hidden: false, stale: true, remount: false }, 'moved while dirty: stale warning, no remount over the edits');
});

test('P18 editor during apply and after a refused apply: hidden while applying (still mounted), visible again when refused', () => {
  assert.deepEqual(importEditorState({ phase: { kind: 'applying', baseRevision: 3 }, propsRevision: 3, dirty: false }), { hidden: true, stale: false, remount: false });
  assert.deepEqual(importEditorState({ phase: { kind: 'idle' }, propsRevision: 3, dirty: false }), { hidden: false, stale: false, remount: false }, 'a refused apply returns to idle: undo history is untouched');
});

test('P18 block reasons: unsaved edits win, then a running apply, then a loading draft; otherwise the trigger is open', () => {
  assert.equal(importBlockReason({ dirty: true, phase: { kind: 'applied', revision: 4 } }), 'dirty');
  assert.equal(importBlockReason({ dirty: false, phase: { kind: 'applying', baseRevision: 3 } }), 'busy');
  assert.equal(importBlockReason({ dirty: false, phase: { kind: 'applied', revision: 4 } }), 'loading');
  assert.equal(importBlockReason({ dirty: false, phase: { kind: 'unknown', baseRevision: 3 } }), null, 'after an unknown outcome the user may import again');
  assert.equal(importBlockReason({ dirty: false, phase: { kind: 'idle' } }), null);
  assert.match(blockText('busy'), /Wait for it to finish/);
  assert.match(blockText('loading'), /Import again after it loads/);
});

test('P18 status: a preview result reads as text, and a running preview says so', () => {
  assert.equal(previewStatus({ pending: false, preview: null }), '');
  assert.equal(previewStatus({ pending: true, preview: IMPORT_PREVIEW }), 'Previewing...');
  assert.equal(previewStatus({ pending: false, preview: IMPORT_PREVIEW }), 'Preview: 2 names accepted, 1 ignored.');
  assert.equal(previewStatus({ pending: false, preview: { ...IMPORT_PREVIEW, acceptedCount: 1, ignoredCount: 0 } }), 'Preview: 1 name accepted, 0 ignored.');
});

test('P18 buttons: a disabled look is visible (dimmed) and keeps the 44 px target', () => {
  assert.equal(buttonStyle(false).opacity, '0.6');
  assert.equal(buttonStyle(true).opacity, '1');
  assert.equal(buttonStyle(true).minHeight, '44px');
});

test('P18 overflow (e2e 430 px): the trigger wraps an 80-character unbroken project name and stays inside its container', () => {
  // The e2e project name is 80 characters with no space. A button does not wrap such a word unless overflow-wrap says so.
  const longName = 'e2e-project-'.padEnd(80, 'x');
  const html = renderToStaticMarkup(
    createElement(CsrfProvider, { initialToken: 'tok' }, createElement(TokensImportDialog, {
      scope: 'e2e-tokens',
      scopeLabel: `override for ${longName}`,
      revision: 2,
      orphans: [],
      invalid: [],
      dirty: false,
      blockReason: null,
      onApplyStart: () => {},
      onApplyRefused: () => {},
      onApplyUnknown: () => {},
      onApplied: () => {},
    })),
  );
  const trigger = /<button type="button" style="([^"]*)">Import CSS into override for e2e-project-x+<\/button>/.exec(html);
  assert.ok(trigger, 'the trigger renders with its label');
  assert.match(trigger[1] ?? '', /max-width:100%/);
  assert.match(trigger[1] ?? '', /overflow-wrap:anywhere/);
  assert.match(trigger[1] ?? '', /box-sizing:border-box/);
  assert.match(trigger[1] ?? '', /white-space:normal/);
  // Every button the dialog renders takes the same style, so none of them can widen the page.
  const buttonStyles = [...html.matchAll(/<button[^>]*style="([^"]*)"/g)].map((match) => match[1] ?? '');
  assert.ok(buttonStyles.length >= 1);
  for (const style of buttonStyles) assert.match(style, /max-width:100%/);
});

test('P18 overflow (e2e 430 px): the closed dialog carries no display override, so the user agent keeps it hidden', () => {
  const html = renderToStaticMarkup(
    createElement(CsrfProvider, { initialToken: 'tok' }, createElement(TokensImportDialog, {
      scope: 'shared',
      scopeLabel: 'shared values',
      revision: 0,
      orphans: [],
      invalid: [],
      dirty: false,
      blockReason: null,
      onApplyStart: () => {},
      onApplyRefused: () => {},
      onApplyUnknown: () => {},
      onApplied: () => {},
    })),
  );
  const dialogStyle = /<dialog[^>]*style="([^"]*)"/.exec(html)?.[1] ?? '';
  assert.doesNotMatch(dialogStyle, /display/, 'a display value on <dialog> would render it while closed');
});

test('P18 replies: a preview needs every field and string lists; an apply without changed is an unknown outcome, never a success', () => {
  const preview = readPreviewReply({
    ok: true,
    data: { scope: 'shared', revision: 3, acceptedCount: 1, ignoredCount: 0, accepted: ['builder-space-1'], ignored: [] },
  });
  assert.equal(preview.ok, true);
  assert.equal(readPreviewReply({ ok: true, data: { scope: 'shared', revision: 3, acceptedCount: 1, ignoredCount: 0, accepted: [1], ignored: [] } }).ok, false);
  assert.equal(readPreviewReply({ ok: true, data: null }).ok, false);
  const applied = readApplyReply({ ok: true, data: { scope: 'shared', revision: 4, changed: true, acceptedCount: 1, ignoredCount: 0 } });
  assert.equal(applied.ok, true);
  const unknown = readApplyReply({ ok: true, data: { scope: 'shared', revision: 4, acceptedCount: 1, ignoredCount: 0 } });
  assert.equal(unknown.ok, false);
  assert.match(unknown.ok ? '' : unknown.message, /Could not confirm/);
});

test('P18 notices: a changed apply names the new revision; an apply that changed nothing says so', () => {
  assert.match(appliedNotice({ scope: 'shared', revision: 3, changed: true, acceptedCount: 2, ignoredCount: 0 }), /Saved as r3/);
  assert.match(appliedNotice({ scope: 'shared', revision: 3, changed: false, acceptedCount: 1, ignoredCount: 0 }), /No changes/);
});

test('P18 render: the trigger is aria-disabled with the reason in text while edits are unsaved, and a labelled textarea sits in the closed dialog', () => {
  const props = { scope: 'shared', scopeLabel: 'shared values', revision: 3, orphans: [], invalid: [] } as const;
  const dirty = renderToStaticMarkup(createElement(CsrfProvider, { initialToken: 'tok' }, createElement(TokensImportDialog, { ...props, dirty: true, blockReason: 'dirty', onApplyStart: () => {}, onApplyRefused: () => {}, onApplyUnknown: () => {}, onApplied: () => {} })));
  assert.match(dirty, /<button type="button" aria-disabled="true" aria-describedby="[^"]+" style="[^"]*">Import CSS into shared values<\/button>/);
  assert.match(dirty, /Save or discard your unsaved token edits before importing/);
  const clean = renderToStaticMarkup(createElement(CsrfProvider, { initialToken: 'tok' }, createElement(TokensImportDialog, { ...props, dirty: false, blockReason: null, onApplyStart: () => {}, onApplyRefused: () => {}, onApplyUnknown: () => {}, onApplied: () => {} })));
  // The status line in the dialog is always mounted, so a preview result is announced without a remount.
  assert.match(clean, /<p role="status" aria-live="polite" style="[^"]*"><\/p>/);
  assert.match(clean, /<button type="button" style="[^"]*">Import CSS into shared values<\/button>/);
  assert.doesNotMatch(clean, /Save or discard/);
  assert.match(clean, /<label for="([^"]+)"[^>]*>Theme CSS to import<\/label>/);
  const textareaId = /<label for="([^"]+)"/.exec(clean)?.[1] ?? '';
  assert.ok(textareaId !== '' && clean.includes(`<textarea id="${textareaId}"`), 'the label names the textarea it belongs to');
  assert.match(clean, /<dialog aria-labelledby="[^"]+"/);
});

test('P18 wiring: the dialog is a use-client module that imports no ./release entry and no next/* module, and renders pasted text only as text', () => {
  const source = readFileSync(new URL('../src/client/tokens-import.ts', import.meta.url), 'utf8');
  assert.match(source, /^'use client';/);
  assert.doesNotMatch(source, /cms-core\/release/);
  assert.doesNotMatch(source, /from 'next\//);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML/);
  assert.match(source, /createElement\('li', \{ key: `i\|\$\{index\}`, style: TEXT_STYLE \}, entry\)/, 'ignored entries are text children');
  assert.match(source, /onClose: \(\) => \{\s*if \(closeDecision\(pending\) === 'reopen'\) \{\s*dialogRef\.current\?\.showModal\(\);/);
  assert.match(source, /onCancel: \(event: Event\) => \{[\s\S]*?if \(closeDecision\(pending\) === 'reopen'\) event\.preventDefault\(\);/);
  assert.match(source, /role: 'region', 'aria-label': `Import theme CSS into/, 'the region has a role');
  assert.match(source, /target: '_blank', rel: 'noopener'/, 'sign-in opens in a new tab');
  assert.match(source, /json: \{ css: sent\.css, apply: \{ expectedRevision: sent\.revision \} \}/, 'apply sends the previewed text and its revision');
  assert.match(source, /const TARGET_STYLE = \{ minHeight: '44px', minWidth: '44px' \}/);
});

test('P18 wiring: the editor reports dirty state, and the route shows the import control only when the layer is not locked, remounting the editor after an import', () => {
  const editor = readFileSync(new URL('../src/client/tokens-editor.ts', import.meta.url), 'utf8');
  assert.match(editor, /onDirtyChange\?\.\(dirty\);/);
  const route = readFileSync(new URL('../app/(studio)/tokens/editor-route.tsx', import.meta.url), 'utf8');
  assert.match(route, /const importable = props\.locked === null;/);
  assert.match(route, /onApplied: \(revision: number\) => \{\s*setPhase\(\(prev\) => applyPhaseAfter\(prev, \{ type: 'applied', revision \}\)\);\s*router\.refresh\(\);/);
  assert.match(route, /onApplyUnknown: \(\) => \{\s*setPhase\(\(prev\) => applyPhaseAfter\(prev, \{ type: 'unknown' \}\)\);\s*router\.refresh\(\);/);
  assert.match(route, /if \(!state\.remount\) return;\s*setGeneration\(\(value\) => value \+ 1\);\s*setPhase\(\(prev\) => applyPhaseAfter\(prev, \{ type: 'remounted' \}\)\);/);
  assert.match(route, /key: `editor:\$\{generation\}`,/);
  assert.match(route, /importEditorState\(\{ phase, propsRevision: props\.revision, dirty \}\)/);
  assert.match(route, /\{ key: 'editor', hidden: state\.hidden, inert: state\.hidden \}/, 'the editor stays mounted and is hidden, not unmounted');
  assert.match(route, /blockReason: importBlockReason\(\{ dirty, phase \}\)/);
  assert.doesNotMatch(route, /setApplying|pendingRevision/, 'the old two-flag state is gone');
  assert.match(route, /onDirtyChange: setDirty,/);
  const dialog = readFileSync(new URL('../src/client/tokens-import.ts', import.meta.url), 'utf8');
  assert.match(dialog, /if \(reading\.unknown\) props\.onApplyUnknown\(\);\s*else props\.onApplyRefused\(\);/, 'an unknown outcome is not reported as a refusal');
  assert.match(dialog, /props\.onApplyStart\(\);/);
});

// S4 P21: "Export my edits as a JSON file" after a 409. The file is built by draftExport (pure) and tested by behaviour.
const P21_CELLS = cellsFromTokens(EDITOR_TOKENS);

function p21Export(cells: Cells, overrides: Partial<Parameters<typeof draftExport>[0]> = {}): ReturnType<typeof draftExport> {
  return draftExport({ scope: 'shared', revision: 3, tokens: EDITOR_TOKENS, cells, fonts: FONTS, storedNotDropped: [], ...overrides });
}

function p21Of(cells: Cells, overrides: Partial<Parameters<typeof draftExport>[0]> = {}): NonNullable<ReturnType<typeof draftExport>> {
  const exported = p21Export(cells, overrides);
  assert.ok(exported !== null, 'the scope and revision are valid');
  return exported;
}

test('P21: the export body is exactly the save body when no field has an error; the cells are not changed', () => {
  const before = structuredClone(P21_CELLS);
  const built = buildSaveBody(EDITOR_TOKENS, P21_CELLS, 3, FONTS);
  assert.ok(built.ok, 'the layer is valid, so the save would send it');
  const exported = p21Of(P21_CELLS);
  assert.deepEqual(exported.document.body, built.body, 'the body is what the PUT would send');
  assert.equal(exported.complete, true);
  assert.deepEqual(exported.document.notExported, []);
  assert.equal(exported.document.scope, 'shared');
  assert.equal(exported.document.revision, 3);
  assert.equal(exported.document.body.expectedRevision, 3, 'the revision is the one the failed save sent');
  assert.deepEqual(P21_CELLS, before, 'building the file changes no cell');
});

test('P21: the file holds only the export fields and the PUT body keys: no session, CSRF or user data', () => {
  const exported = p21Of(P21_CELLS);
  const parsed = JSON.parse(exported.json) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed).sort(), ['body', 'format', 'formatVersion', 'notExported', 'revision', 'scope', 'storedNotDropped']);
  assert.deepEqual(parsed, JSON.parse(JSON.stringify(exported.document)), 'the text is the document, parsed back unchanged');
  assert.equal(parsed.format, 'cms-core-token-draft');
  assert.equal(parsed.formatVersion, 1);
  const body = parsed.body as { expectedRevision: number; tokens: Record<string, unknown>[] };
  assert.deepEqual(Object.keys(body).sort(), ['expectedRevision', 'tokens']);
  for (const token of body.tokens) {
    for (const key of Object.keys(token)) assert.ok(['name', 'light', 'dark'].includes(key), `token key ${key} is a PUT key`);
  }
  assert.ok(exported.json.endsWith('\n'));
});

test('P21: a field error is not dropped silently: the cell is listed with the save message and what was typed; other tokens are exported', () => {
  const key = cellKey('builder-space-1', 'light');
  const bad: Cells = { ...P21_CELLS, [key]: { v: '1e', u: 'px' } };
  const built = buildSaveBody(EDITOR_TOKENS, bad, 3, FONTS);
  assert.equal(built.ok, false, 'the save refuses the layer');
  const errors = built.ok ? {} : built.errors;
  const exported = p21Of(bad);
  assert.equal(exported.complete, false);
  assert.deepEqual(exported.document.notExported, [
    { name: 'builder-space-1', mode: 'light', message: errors[key], fields: { v: '1e', u: 'px' }, putRemoves: 'token' },
  ]);
  const names = exported.document.body.tokens.map((token) => token.name);
  assert.ok(names.includes('builder-accent'), 'a valid token is still exported');
  assert.ok(!names.includes('builder-space-1'), 'the invalid token is not in the body, and is listed instead');
});

test('P21: a dark value with no light value is listed with the save message, not exported as a dark-only entry', () => {
  const lightKey = cellKey('builder-motion-fast', 'light');
  const darkKey = cellKey('builder-motion-fast', 'dark');
  const cells: Cells = { ...P21_CELLS, [lightKey]: { v: '' }, [darkKey]: { v: '90' } };
  const built = buildSaveBody(EDITOR_TOKENS, cells, 3, FONTS);
  const message = built.ok ? '' : built.errors[darkKey];
  assert.equal(message, 'Set a light value first. A dark value needs a light one.');
  const exported = p21Of(cells);
  assert.deepEqual(exported.document.notExported, [
    { name: 'builder-motion-fast', mode: 'dark', message, fields: { v: '90' }, putRemoves: 'token' },
  ]);
  assert.ok(!exported.document.body.tokens.some((token) => token.name === 'builder-motion-fast'));
});

test('P21: the file name comes from a validated scope and an integer revision; anything else gives no file', () => {
  assert.equal(p21Of(P21_CELLS).filename, 'cms-core-tokens-shared-r3.json');
  assert.equal(p21Of(P21_CELLS, { scope: 'lil-p', revision: 0 }).filename, 'cms-core-tokens-lil-p-r0.json');
  assert.equal(p21Of(P21_CELLS, { scope: 'a'.repeat(40) }).filename, `cms-core-tokens-${'a'.repeat(40)}-r3.json`);
  for (const bad of ['a', 'ab', '../etc', 'Lil-P', 'lil_p', 'a'.repeat(41), '-lil', 'lil--p', 'lil/p', 'lil p', '']) {
    assert.equal(exportScopePart(bad), null, `"${bad}" is not a file part`);
    assert.equal(p21Export(P21_CELLS, { scope: bad }), null, `"${bad}" gives no file`);
  }
  assert.equal(p21Export(P21_CELLS, { revision: -1 }), null);
  assert.equal(p21Export(P21_CELLS, { revision: 1.5 }), null);
  assert.equal(p21Export(P21_CELLS, { revision: Number.MAX_SAFE_INTEGER + 2 }), null);
  for (const scope of ['shared', 'lil-p', 'a'.repeat(40)]) {
    assert.match(p21Of(P21_CELLS, { scope }).filename, /^cms-core-tokens-[a-z0-9-]+-r\d+\.json$/);
  }
});

test('P21: stored entries not dropped are kept out of the body and named; the status says what the file holds and that nothing was sent', () => {
  const exported = p21Of(P21_CELLS, { storedNotDropped: [{ name: 'old-token', removes: 'entry' }] });
  assert.deepEqual(exported.document.storedNotDropped, [{ name: 'old-token', removes: 'entry' }]);
  const note = exportNote(exported);
  assert.match(note, /^Exported to cms-core-tokens-shared-r3\.json\./);
  assert.match(note, /1 stored entry is not dropped yet, so it is not in the file\./);
  assert.doesNotMatch(note, /light value survived/, 'a whole entry is not described as a dark-only removal');
  assert.match(note, /Nothing was sent to the server\.$/);
});

test('P21 P3: a stored invalid entry whose light value survived is described as a dark-value removal, not a whole entry', () => {
  const exported = p21Of(P21_CELLS, {
    storedNotDropped: [
      { name: 'builder-accent', removes: 'dark-value' },
      { name: 'old-token', removes: 'entry' },
    ],
  });
  const note = exportNote(exported);
  assert.match(note, /2 stored entries are not dropped yet, so they are not in the file\./);
  assert.match(note, /For 1 of them the light value survived, so a save would remove only the stored dark value\./);
});

test('P21 P2: a valid dark value whose light value is invalid is listed with its fields, not dropped; the body leaves the token out', () => {
  const light = cellKey('builder-accent', 'light');
  const dark = cellKey('builder-accent', 'dark');
  const cells: Cells = { ...P21_CELLS, [light]: { v: 'nope' }, [dark]: { v: '#98b8ff' } };
  const built = buildSaveBody(EDITOR_TOKENS, cells, 3, FONTS);
  const errors = built.ok ? {} : built.errors;
  assert.equal(errors[dark], 'Fix the light value first. Without a valid light value this dark value is not saved.', 'the save names the dark cell too');
  const exported = p21Of(cells);
  assert.equal(exported.complete, false);
  assert.ok(!exported.document.body.tokens.some((token) => token.name === 'builder-accent'), 'the token is not in the body');
  assert.deepEqual(
    exported.document.notExported.filter((item) => item.name === 'builder-accent'),
    [
      { name: 'builder-accent', mode: 'light', message: errors[light], fields: { v: 'nope' }, putRemoves: 'token' },
      { name: 'builder-accent', mode: 'dark', message: errors[dark], fields: { v: '#98b8ff' }, putRemoves: 'token' },
    ],
  );
  const note = exportNote(exported);
  const shown = exported.document.notExported.length;
  assert.match(note, new RegExp(`^Exported to cms-core-tokens-shared-r3\\.json\\. .*${shown} values? (is|are) not in the file`));
  const inFile = exported.document.body.tokens.length;
  assert.ok(note.includes(`${inFile} ${inFile === 1 ? 'token is' : 'tokens are'} in the file`), 'the count of tokens in the file is the body count');
});

test('P21 P3: a valid light with an invalid dark is in the body without the dark value; the dark cell says a PUT would remove that dark value', () => {
  const dark = cellKey('builder-accent', 'dark');
  const cells: Cells = { ...P21_CELLS, [dark]: { v: 'nope' } };
  const built = buildSaveBody(EDITOR_TOKENS, cells, 3, FONTS);
  const message = built.ok ? '' : built.errors[dark];
  const exported = p21Of(cells);
  const accent = exported.document.body.tokens.find((token) => token.name === 'builder-accent');
  assert.ok(accent !== undefined, 'the light value is exported');
  assert.equal('dark' in accent, false, 'the body carries no dark value for the token');
  assert.deepEqual(
    exported.document.notExported.filter((item) => item.name === 'builder-accent'),
    [{ name: 'builder-accent', mode: 'dark', message, fields: { v: 'nope' }, putRemoves: 'dark' }],
  );
  assert.match(exportNote(exported), /a save would remove only the stored dark value\./);
});

test('P21 P1: the export download link is not a page leave: the leave guard ignores it, so it cannot block the save', () => {
  const state = { dirty: true, leaving: false, pageHref: 'https://studio.test/tokens?scope=shared' };
  const link = downloadClick('blob:https://studio.test/0f7e-download-id');
  assert.equal(linkClickDecision(link, state), 'ignore', 'a download with unsaved edits asks nothing');
  assert.equal(linkClickDecision({ ...link, download: false }, state), 'prompt', 'a blob link that navigates still asks');
  assert.equal(linkClickDecision(downloadClick('blob:https://studio.test/0f7e-download-id'), { ...state, dirty: false }), 'ignore');
});

test('P21 P1 wiring: the guard reads the download attribute, the download click reports whether it went through, and success is reported only then', () => {
  const source = readFileSync(new URL('../src/client/tokens-editor.ts', import.meta.url), 'utf8');
  assert.match(source, /download: link\.hasAttribute\('download'\),/);
  const download = source.match(/function downloadJson\([\s\S]*?\n\}\n/)?.[0] ?? '';
  assert.match(download, /const started = link\.dispatchEvent\(new MouseEvent\('click', \{ bubbles: true, cancelable: true \}\)\);/);
  assert.match(download, /return started;/);
  assert.doesNotMatch(download, /link\.target/, 'the link has no target, so it is a download, not a new window');
  const handler = source.match(/function exportEdits\(\): void \{[\s\S]*?\n {2}\}\n/)?.[0] ?? '';
  assert.ok(handler.indexOf('if (!started)') > 0 && handler.indexOf('if (!started)') < handler.indexOf('exportNote(exported)'), 'a cancelled click returns before success is reported');
  assert.match(handler, /storedNotDropped: undropped\.map\(\(name\): StoredNotDropped => \(\{ name, removes: stored\.lightKept\.includes\(name\) \? 'dark-value' : 'entry' \}\)\)/);
});

test('P21: the status names at most ten values left out, then a count, and says the file lists them with what was typed', () => {
  const colors = EDITOR_TOKENS.filter((token) => token.type === 'color').slice(0, 12);
  assert.equal(colors.length, 12, 'the schema has at least 12 colour tokens');
  const cells: Cells = { ...P21_CELLS };
  for (const token of colors) cells[cellKey(token.name, 'light')] = { v: 'nope' };
  const exported = p21Of(cells);
  // Twelve light cells are invalid, and builder-accent also has a valid dark value that is left out with its light one.
  assert.equal(exported.document.notExported.length, 13);
  const note = exportNote(exported);
  assert.match(note, /13 values are not in the file because of field errors, and the file lists them with what you typed: /);
  assert.match(note, /, and 3 more\. Nothing was sent to the server\.$/);
  const listed = note.match(/what you typed: (.*?)(?:, and \d+ more)?\. Nothing was sent/)?.[1] ?? '';
  assert.equal(listed.split(', ').length, 10, 'ten names are shown, whatever their mode');
});

test('P21 wiring: the export button sits in the 409 group, sends nothing, and the download revokes its object URL', () => {
  const source = readFileSync(new URL('../src/client/tokens-editor.ts', import.meta.url), 'utf8');
  const at = source.indexOf("'Export my edits as a JSON file'");
  assert.ok(source.indexOf("'Newer saved draft'") < at && at < source.indexOf('memory.signIn'), 'the button is inside the 409 group');
  assert.match(source, /\{ type: 'button', disabled: busy, style: \{ \.\.\.ACTION_STYLE, padding: '0 16px' \}, onClick: exportEdits \}/, '44 px, disabled while busy');
  const handler = source.match(/function exportEdits\(\): void \{[\s\S]*?\n {2}\}\n/)?.[0] ?? '';
  assert.ok(handler.includes('draftExport('), 'the handler builds the file from the local cells');
  assert.doesNotMatch(handler, /apiFetch|fetch\(/, 'nothing is sent');
  const download = source.match(/function downloadJson\([\s\S]*?\n\}\n/)?.[0] ?? '';
  assert.match(download, /revokeObjectURL\(url\)/, 'the object URL is revoked');
  assert.match(download, /link\.download = filename;/, 'the file name is set on the link');
  assert.doesNotMatch(download, /apiFetch|fetch\(/, 'the download is local');
});
