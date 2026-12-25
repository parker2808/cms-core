import { createElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useApiFetch } from './csrf-provider.ts';
import {
  addressPath,
  channelBody,
  copyNotice,
  createAfter,
  createCloseDecision,
  type CreatePhase,
  readCreateReply,
  readRevokeReply,
  REVOKE_DELAY_TEXT,
  revokeAfter,
  revokeCloseDecision,
  revokePath,
  type RevokePhase,
  TOKEN_ENV_NAME,
  TOKEN_LABEL_MAX_LENGTH,
  tokensPath,
  unloadWarningActive,
  validateLabel,
} from './delivery-tokens-model.ts';
import type { DeliveryScreenView, DeliveryTokenRow } from './delivery-view.ts';

// S6 U1 (WF-9.1): the delivery token screen. Pure markup and state, no next/*. The one-time token lives only in the
// create phase of the project screen (never in the URL, storage or a log); it leaves the state on Saved or on close.
// Outcomes that must outlive a dialog or a refresh are held in the screen's notice, not in the dialog.

type ProjectView = Extract<DeliveryScreenView, { kind: 'project' }>;
type Notice = { tone: 'status' | 'alert'; text: string };

const TARGET_STYLE = { minHeight: '44px', minWidth: '44px' } as const;
const BUTTON_STYLE = { ...TARGET_STYLE, padding: '0 16px', maxWidth: '100%' } as const;
// Long values (labels, channel names, package versions, paths, a token) wrap; short values (dates, prefixes) do not, and
// the table keeps a minimum width so it scrolls inside its own region instead of squeezing its columns at 430 px.
// minWidth 0 lets a flex or grid child shrink below its content, so one long word cannot widen the page at 430 px.
const WRAP_STYLE = { overflowWrap: 'anywhere', minWidth: 0 } as const;
const NOWRAP_STYLE = { whiteSpace: 'nowrap' } as const;
const TABLE_STYLE = { minWidth: '44rem', borderCollapse: 'collapse' } as const;
const CODE_STYLE = { overflowWrap: 'anywhere', userSelect: 'all' } as const;
const CARD_STYLE = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '12px', marginBlock: '16px', minWidth: 0 } as const;
const DIALOG_STYLE = { width: 'min(42rem, calc(100vw - 32px))', maxWidth: '100%' } as const;
const LABEL_ROW_STYLE = { ...TARGET_STYLE, display: 'inline-flex', alignItems: 'center', gap: '8px' } as const;

/** Focus goes back to the element when it is still on the page; otherwise to the tokens heading, which stays put. */
function returnFocus(element: HTMLElement | null, fallback: HTMLElement | null): void {
  if (element?.isConnected === true) element.focus();
  else fallback?.focus();
}

function ProjectScreen({ view, onChanged }: { view: ProjectView; onChanged: () => void }): ReactNode {
  const apiFetch = useApiFetch();
  const createTitleId = useId();
  const revokeTitleId = useId();
  const labelId = useId();
  const hintId = useId();
  const channelGroup = useId();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const createTriggerRef = useRef<HTMLButtonElement | null>(null);
  const createDialogRef = useRef<HTMLDialogElement | null>(null);
  const createTitleRef = useRef<HTMLHeadingElement | null>(null);
  const labelInputRef = useRef<HTMLInputElement | null>(null);
  const revokeDialogRef = useRef<HTMLDialogElement | null>(null);
  const revokeCancelRef = useRef<HTMLButtonElement | null>(null);
  const revokeReturnRef = useRef<HTMLElement | null>(null);
  const createWasOpen = useRef(false);
  const revokeWasOpen = useRef(false);
  const createBusy = useRef(false);
  const revokeBusy = useRef(false);
  const [create, setCreate] = useState<CreatePhase>({ kind: 'closed' });
  const [label, setLabel] = useState('');
  const [channel, setChannel] = useState('');
  const [copyText, setCopyText] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<DeliveryTokenRow | null>(null);
  const [revoke, setRevoke] = useState<RevokePhase>({ kind: 'closed' });
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    const dialog = createDialogRef.current;
    if (dialog === null) return;
    if (create.kind === 'closed') {
      if (dialog.open) dialog.close();
      if (createWasOpen.current) {
        createWasOpen.current = false;
        createTriggerRef.current?.focus();
      }
      return;
    }
    createWasOpen.current = true;
    if (!dialog.open) dialog.showModal();
    if (create.kind === 'form') labelInputRef.current?.focus();
    else if (create.kind === 'shown' || create.kind === 'unknown') createTitleRef.current?.focus();
  }, [create.kind]);

  useEffect(() => {
    const dialog = revokeDialogRef.current;
    if (dialog === null) return;
    if (revoke.kind === 'closed') {
      if (dialog.open) dialog.close();
      if (revokeWasOpen.current) {
        revokeWasOpen.current = false;
        returnFocus(revokeReturnRef.current, headingRef.current);
      }
      return;
    }
    revokeWasOpen.current = true;
    if (!dialog.open) dialog.showModal();
    // Focus starts on Cancel: the destructive action is one deliberate Tab away, never the default Enter.
    revokeCancelRef.current?.focus();
  }, [revoke.kind]);

  // A reload or tab close is held while the one-time token is on screen (the tokens editor does the same for edits).
  useEffect(() => {
    if (!unloadWarningActive(create)) return;
    function onBeforeUnload(event: BeforeUnloadEvent): void {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [create.kind]);

  function dispatchCreate(event: Parameters<typeof createAfter>[1]): void {
    setCreate((prev) => createAfter(prev, event));
  }

  function openCreate(): void {
    setLabel('');
    setChannel('');
    setCopyText(null);
    dispatchCreate({ type: 'open' });
  }

  async function submitCreate(): Promise<void> {
    if (createBusy.current) return;
    const checked = validateLabel(label);
    if (!checked.ok) {
      dispatchCreate({ type: 'invalid', message: checked.message });
      return;
    }
    createBusy.current = true;
    dispatchCreate({ type: 'submit' });
    let result;
    try {
      result = await apiFetch<unknown>(tokensPath(view.key), { method: 'POST', json: { label: checked.label, ...channelBody(channel) } });
    } catch {
      result = { ok: false as const, error: { code: 'UNAVAILABLE' } };
    }
    createBusy.current = false;
    const reply = readCreateReply(result);
    dispatchCreate({ type: 'reply', reply, label: checked.label });
    if (reply.kind === 'created') {
      // No refresh while the token is on screen: the list reads again on "Saved, close" (savedClose).
      setNotice({ tone: 'status', text: `Token created for ${checked.label}. Copy it from the dialog now: it is shown once.` });
    } else if (reply.kind === 'unknown') {
      setNotice({ tone: 'alert', text: reply.message });
      // No token is on screen for an unknown answer, so the page reads the list now to show any token that was made.
      onChanged();
    }
  }

  async function copyToken(token: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(token);
      setCopyText(copyNotice(true));
    } catch {
      setCopyText(copyNotice(false));
    }
  }

  function savedClose(): void {
    if (create.kind === 'shown') {
      setNotice({
        tone: 'status',
        text: `Saved ${create.label}. Store the token as ${TOKEN_ENV_NAME} in the project, then check Last used.`,
      });
    }
    setCopyText(null);
    dispatchCreate({ type: 'saved' });
    // The token has left the page, so the list may read again: the new token appears in it.
    onChanged();
  }

  function openRevoke(row: DeliveryTokenRow, trigger: HTMLElement): void {
    revokeReturnRef.current = trigger;
    setRevokeTarget(row);
    setRevoke(revokeAfter({ kind: 'closed' }, { type: 'open' }));
  }

  async function submitRevoke(): Promise<void> {
    if (revokeBusy.current || revokeTarget === null) return;
    revokeBusy.current = true;
    setRevoke((prev) => revokeAfter(prev, { type: 'submit' }));
    let result;
    try {
      result = await apiFetch<unknown>(revokePath(view.key, revokeTarget.id), { method: 'POST' });
    } catch {
      result = { ok: false as const, error: { code: 'UNAVAILABLE' } };
    }
    revokeBusy.current = false;
    const reply = readRevokeReply(result);
    if (reply.kind === 'revoked') {
      revokeReturnRef.current = null;
      setNotice({
        tone: 'status',
        text: `Revoked ${revokeTarget.label}. ${REVOKE_DELAY_TEXT} The project using it gets 401 after that and keeps its last good copy until a new token arrives.`,
      });
      setRevokeTarget(null);
    } else if (reply.kind === 'gone') {
      revokeReturnRef.current = null;
      setNotice({ tone: 'status', text: reply.message });
      setRevokeTarget(null);
    } else if (reply.kind === 'unknown') {
      setNotice({ tone: 'alert', text: reply.message });
    }
    setRevoke((prev) => revokeAfter(prev, { type: 'reply', reply }));
    if (reply.kind !== 'rejected') onChanged();
  }

  const active = view.tokens.filter((row) => row.active);
  const sending = create.kind === 'sending';
  const createProblem = create.kind === 'form' ? create.problem : null;

  const createBody: ReactNode[] = [];
  if (create.kind === 'form' || create.kind === 'sending') {
    createBody.push(
      createElement('h2', { id: createTitleId, ref: createTitleRef, tabIndex: -1, key: 'title' },
        create.kind === 'sending' ? 'Creating token' : 'Create read token'),
      createElement(
        'form',
        {
          key: 'form',
          onSubmit: (event: { preventDefault: () => void }) => {
            event.preventDefault();
            void submitCreate();
          },
        },
        createElement('label', { htmlFor: labelId, style: WRAP_STYLE }, 'Label'),
        createElement('input', {
          id: labelId,
          ref: labelInputRef,
          type: 'text',
          value: label,
          disabled: sending,
          placeholder: 'lil.p production',
          'aria-describedby': hintId,
          'aria-invalid': createProblem !== null,
          onChange: (event: { target: { value: string } }) => setLabel(event.target.value),
          style: { ...TARGET_STYLE, width: '100%', boxSizing: 'border-box', maxWidth: '100%' },
        }),
        createElement('p', { id: hintId, style: WRAP_STYLE },
          `For your reference, 1 to ${TOKEN_LABEL_MAX_LENGTH} characters. The label is not a secret.`),
        createElement('fieldset', { style: { border: 0, padding: 0, margin: '12px 0' } },
          createElement('legend', null, 'Channel limit'),
          ...['', ...view.channels].map((name) =>
            createElement('label', { key: name || 'all', style: LABEL_ROW_STYLE },
              createElement('input', {
                type: 'radio',
                name: channelGroup,
                value: name,
                checked: channel === name,
                disabled: sending,
                onChange: () => setChannel(name),
              }),
              name === '' ? 'All channels' : name,
            ),
          ),
        ),
        createProblem === null ? null : createElement('p', { role: 'alert', style: WRAP_STYLE }, createProblem),
        createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
          createElement('button', { type: 'submit', disabled: sending, style: BUTTON_STYLE }, sending ? 'Creating...' : 'Create token'),
          createElement('button', { type: 'button', disabled: sending, onClick: () => dispatchCreate({ type: 'close' }), style: BUTTON_STYLE }, 'Cancel'),
        ),
        sending ? createElement('p', { role: 'status' }, 'Creating the token. Do not close this dialog.') : null,
      ),
    );
  } else if (create.kind === 'shown') {
    createBody.push(
      createElement('h2', { id: createTitleId, ref: createTitleRef, tabIndex: -1, key: 'title' }, 'Token created'),
      createElement('p', { key: 'warn', role: 'alert', style: WRAP_STYLE },
        `This is the only time the token is shown. Copy it now and store it in the project as ${TOKEN_ENV_NAME}. It cannot be shown again.`),
      createElement('p', { key: 'value', style: WRAP_STYLE }, createElement('code', { style: CODE_STYLE }, create.token)),
      createElement('div', { key: 'actions', style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
        createElement('button', { type: 'button', onClick: () => void copyToken(create.token), style: BUTTON_STYLE }, 'Copy token'),
        createElement('button', { type: 'button', onClick: savedClose, style: BUTTON_STYLE }, 'Saved, close'),
      ),
      copyText === null ? null : createElement('p', { key: 'copy', role: 'status' }, copyText),
    );
  } else if (create.kind === 'unknown') {
    createBody.push(
      createElement('h2', { id: createTitleId, ref: createTitleRef, tabIndex: -1, key: 'title' }, 'Check the token list'),
      createElement('p', { key: 'msg', role: 'alert', style: WRAP_STYLE }, create.message),
      createElement('button', { key: 'close', type: 'button', onClick: () => dispatchCreate({ type: 'close' }), style: BUTTON_STYLE }, 'Close'),
    );
  }

  const revokeBody: ReactNode[] = [];
  if (revoke.kind !== 'closed' && revokeTarget !== null) {
    const name = revokeTarget.label;
    const revoking = revoke.kind === 'sending';
    revokeBody.push(
      createElement('h2', { id: revokeTitleId, key: 'title', style: WRAP_STYLE }, `Revoke ${name}?`),
      createElement('p', { key: 'effect', style: WRAP_STYLE },
        'The project using this token gets 401 and keeps its last good copy until a new token arrives.'),
      createElement('p', { key: 'delay', style: WRAP_STYLE }, REVOKE_DELAY_TEXT),
      createElement('p', { key: 'status', role: 'status' }, revoking ? 'Revoking...' : ''),
      revoke.kind === 'confirm' && revoke.problem !== null
        ? createElement('p', { key: 'problem', role: 'alert', style: WRAP_STYLE }, revoke.problem)
        : null,
      revoke.kind === 'unknown'
        ? createElement('p', { key: 'unknown', role: 'alert', style: WRAP_STYLE }, revoke.message)
        : null,
      createElement('div', { key: 'actions', style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
        createElement('button', {
          key: 'cancel',
          type: 'button',
          ref: revokeCancelRef,
          disabled: revoking,
          onClick: () => setRevoke((prev) => revokeAfter(prev, { type: 'close' })),
          style: BUTTON_STYLE,
        }, 'Cancel'),
        createElement('button', {
          key: 'confirm',
          type: 'button',
          disabled: revoking,
          onClick: () => void submitRevoke(),
          style: BUTTON_STYLE,
        }, revoke.kind === 'unknown' ? 'Revoke again' : 'Revoke'),
      ),
    );
  }

  const rows = view.tokens.map((row) =>
    createElement('tr', { key: row.id },
      createElement('td', { style: WRAP_STYLE },
        row.label,
        row.rotateHint ? createElement('div', null, 'Older than 180 days: rotate') : null,
      ),
      createElement('td', { style: NOWRAP_STYLE }, createElement('code', null, `${row.prefix}…`)),
      createElement('td', { style: WRAP_STYLE }, row.channel),
      createElement('td', { style: NOWRAP_STYLE }, row.created),
      createElement('td', { style: NOWRAP_STYLE }, row.lastUsed),
      createElement('td', { style: WRAP_STYLE }, row.packageVersion),
      createElement('td', { style: NOWRAP_STYLE },
        row.active
          ? createElement('button', {
              type: 'button',
              'aria-label': `Revoke ${row.label}`,
              disabled: revoke.kind === 'sending',
              onClick: (event: { currentTarget: HTMLElement }) => openRevoke(row, event.currentTarget),
              style: BUTTON_STYLE,
            }, 'Revoke')
          : `Revoked ${row.revoked ?? ''}`,
      ),
    ),
  );

  return createElement('div', null,
    createElement('h1', { ref: headingRef, tabIndex: -1, style: WRAP_STYLE }, `Delivery · ${view.name}`),
    view.archived
      ? createElement('p', { role: 'status' }, 'This project is archived. Its tokens still work, and you can create and revoke them.')
      : null,
    notice === null ? null : createElement('p', { role: notice.tone === 'alert' ? 'alert' : 'status', style: WRAP_STYLE }, notice.text),
    createElement('section', { style: CARD_STYLE, 'aria-labelledby': 'delivery-address-heading' },
      createElement('h2', { id: 'delivery-address-heading' }, 'Read address'),
      createElement('p', { style: WRAP_STYLE },
        'Call these from the project\u2019s server with the header ',
        createElement('code', null, 'Authorization: Bearer <token>'),
        '. Browsers cannot call them (no CORS), so a token never goes in a browser.'),
      view.addresses.length === 0
        ? createElement('p', null, 'This project has no channels yet.')
        : createElement('ul', null, ...view.addresses.map((address) =>
            createElement('li', { key: address.channel, style: WRAP_STYLE },
              createElement('code', { style: WRAP_STYLE }, `GET ${addressPath(view.key, address.channel)}`),
              ` (${address.channel})`,
            ),
          )),
    ),
    createElement('section', { style: CARD_STYLE, 'aria-labelledby': 'delivery-tokens-heading' },
      createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', justifyContent: 'space-between', minWidth: 0 } },
        createElement('h2', { id: 'delivery-tokens-heading', style: WRAP_STYLE }, `Tokens (${active.length} active of ${view.limit})`),
        createElement('button', { type: 'button', ref: createTriggerRef, onClick: openCreate, style: BUTTON_STYLE }, 'Create token'),
      ),
      createElement('p', { style: WRAP_STYLE },
        `To rotate: create a new token, set it as ${TOKEN_ENV_NAME} in the project, watch Last used change, then revoke the old token.`),
      view.tokens.length === 0
        ? createElement('p', null, 'No tokens yet. This project cannot read releases until you create the first token.')
        : createElement('div', { className: 'studio-table-frame', role: 'region', tabIndex: 0, 'aria-label': `Read tokens, ${view.name}` },
            createElement('table', { style: TABLE_STYLE },
              createElement('thead', null, createElement('tr', null,
                ...['Label', 'Prefix', 'Channel', 'Created', 'Last used', 'Package reported', 'Revoke'].map((name) =>
                  createElement('th', { key: name, scope: 'col', style: NOWRAP_STYLE }, name),
                ),
              )),
              createElement('tbody', null, ...rows),
            ),
          ),
    ),
    // Escape, Android back and a browser force-close all arrive as cancel or close. While a request is in flight or the
    // one-time token is on screen, cancel is prevented and a close is undone (showModal again), so only the buttons leave.
    createElement('dialog', {
      ref: createDialogRef,
      'aria-labelledby': createTitleId,
      onClose: () => {
        if (createCloseDecision(create) === 'reopen') {
          createDialogRef.current?.showModal();
          return;
        }
        dispatchCreate({ type: 'close' });
      },
      onCancel: (event: Event) => {
        if (createCloseDecision(create) === 'reopen') event.preventDefault();
      },
      style: DIALOG_STYLE,
    }, ...createBody),
    createElement('dialog', {
      ref: revokeDialogRef,
      'aria-labelledby': revokeTitleId,
      onClose: () => {
        if (revokeCloseDecision(revoke) === 'reopen') {
          revokeDialogRef.current?.showModal();
          return;
        }
        setRevoke((prev) => revokeAfter(prev, { type: 'close' }));
      },
      onCancel: (event: Event) => {
        if (revokeCloseDecision(revoke) === 'reopen') event.preventDefault();
      },
      style: DIALOG_STYLE,
    }, ...revokeBody),
  );
}

/** The delivery screen (WF-9.1): a message, the project chooser, or one project's addresses and tokens. */
export function DeliveryScreen({ view, onChanged }: { view: DeliveryScreenView; onChanged: () => void }): ReactNode {
  if (view.kind === 'message') {
    return createElement('div', null,
      createElement('h1', null, 'Delivery'),
      createElement('p', { role: 'status' }, view.message),
      createElement('a', { href: view.backHref, style: { ...TARGET_STYLE, display: 'inline-flex', alignItems: 'center' } }, view.backLabel),
    );
  }
  if (view.kind === 'chooser') {
    return createElement('div', null,
      createElement('h1', null, 'Delivery'),
      createElement('p', null, 'Choose a project to manage its read tokens.'),
      view.projects.length === 0
        ? createElement('p', null, 'No projects yet.')
        : createElement('ul', null, ...view.projects.map((project) =>
            createElement('li', { key: project.key },
              createElement('a', { href: project.href, style: { ...TARGET_STYLE, display: 'inline-flex', alignItems: 'center', overflowWrap: 'anywhere' } },
                project.name,
                project.archived ? ' (archived)' : '',
              ),
            ),
          )),
      view.next === null
        ? null
        : createElement('p', null, createElement('a', { href: view.next.href, style: { ...TARGET_STYLE, display: 'inline-flex', alignItems: 'center', overflowWrap: 'anywhere' } }, view.next.label)),
      view.firstPageHref === null
        ? null
        : createElement('p', null, createElement('a', { href: view.firstPageHref, style: { ...TARGET_STYLE, display: 'inline-flex', alignItems: 'center' } }, 'Back to the first projects')),
    );
  }
  return createElement(ProjectScreen, { view, onChanged });
}
